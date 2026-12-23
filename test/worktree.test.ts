import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { ForgeConfig } from '../src/config.ts';
import {
  acquireLease,
  cleanWorktrees,
  commitAllIfDirty,
  ensureWorktree,
  issueBranch,
  listActiveLeases,
} from '../src/worktree.ts';

function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@forge.dev'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Forge Test'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), 'init\n');
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
}

const TEST_CONFIG: ForgeConfig = {
  baseBranch: 'main',
  issueLabel: 'forge',
  agent: 'claude',
  concurrency: 2,
  verify: [],
  autoMerge: false,
  worktreeDir: '.forge/worktrees',
  timeoutMs: 10_000,
  minSpecChars: 50,
  minAcceptanceCriteria: 2,
};

describe('R5: git worktrees & atomic leases (src/worktree.ts)', () => {
  it('creates isolated worktrees idempotently, commits changes, manages leases, and cleans up', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'forge-wt-'));
    try {
      initGitRepo(dir);

      const wt = await ensureWorktree(dir, TEST_CONFIG, 15);
      assert.equal(wt.branch, issueBranch(15));
      assert.equal(existsSync(join(wt.path, '.git')), true);

      // Idempotent second call
      const wt2 = await ensureWorktree(dir, TEST_CONFIG, 15);
      assert.equal(wt2.path, wt.path);

      // Lease exclusion + release + stale lease reclamation
      const lease = acquireLease(dir, 15);
      assert.equal(listActiveLeases(dir).has(15), true);
      assert.throws(() => acquireLease(dir, 15), /already leased/);
      lease.release();
      assert.equal(listActiveLeases(dir).has(15), false);

      mkdirSync(join(dir, '.forge/leases'), { recursive: true });
      writeFileSync(
        join(dir, '.forge/leases/issue-15.json'),
        JSON.stringify({
          issueNumber: 15,
          pid: 99999999,
          token: 'stale-token',
          acquiredAt: '2026-01-01T00:00:00Z',
        }),
      );
      const reclaimed = acquireLease(dir, 15);
      reclaimed.release();

      // Clean refuses dirty worktree unless --force is set
      writeFileSync(join(wt.path, 'feature.txt'), 'hello\n');
      const skippedDirty = await cleanWorktrees(dir, TEST_CONFIG, new Set([15]));
      assert.equal(skippedDirty.removed.length, 0);
      assert.equal(skippedDirty.skipped.length, 1);

      // Commit dirty worktree
      const committed = await commitAllIfDirty(wt.path, 'main', 'feat: resolve #15');
      assert.equal(committed, true);

      // Clean refuses actively leased worktree
      const activeLease = acquireLease(dir, 15);
      const skippedLeased = await cleanWorktrees(dir, TEST_CONFIG, new Set([15]), { force: true });
      assert.equal(skippedLeased.removed.length, 0);
      assert.equal(skippedLeased.skipped.length, 1);
      activeLease.release();

      // Clean worktree succeeds once clean & unleased
      const { removed, skipped } = await cleanWorktrees(dir, TEST_CONFIG, new Set([15]));
      assert.equal(removed.length, 1);
      assert.equal(skipped.length, 0);
      assert.equal(existsSync(wt.path), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
