import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { ForgeConfig } from '../src/config.ts';
import type { GitHubClient, GitHubIssue, GitHubPr } from '../src/github.ts';
import { runIssues, shipIssue } from '../src/pipeline.ts';

function setupRepoWithBareRemote(): { root: string; repoDir: string; bareDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'forge-pipe-'));
  const bareDir = join(root, 'origin.git');
  const repoDir = join(root, 'repo');

  execFileSync('git', ['init', '--bare', '-b', 'main', bareDir]);
  execFileSync('git', ['clone', bareDir, repoDir]);
  execFileSync('git', ['config', 'user.email', 'test@forge.dev'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Forge Test'], { cwd: repoDir });
  writeFileSync(join(repoDir, 'README.md'), 'base\n');
  execFileSync('git', ['add', '.'], { cwd: repoDir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });
  execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: repoDir });

  return { root, repoDir, bareDir };
}

function validBody(scope: string, dependsOn?: number): string {
  return [
    '## Spec',
    'Implement the full vertical slice including edge-case validation and deterministic unit test coverage.',
    '',
    '## Scope',
    `- ${scope}`,
    '',
    '## Acceptance Criteria',
    '- [ ] Feature module created and verified',
    '- [ ] Automated checks pass cleanly',
    ...(dependsOn ? ['', '## Depends On', `#${dependsOn}`] : []),
  ].join('\n');
}

describe('R8: parallel execution & ship pipeline (src/pipeline.ts)', () => {
  it('runs conflict-free issues in parallel worktrees, verifies, pushes, and opens PRs', async () => {
    const { root, repoDir } = setupRepoWithBareRemote();
    try {
      const issues: GitHubIssue[] = [
        { number: 1, title: 'Auth slice', body: validBody('src/auth/**'), state: 'OPEN', url: '', labels: ['forge'] },
        { number: 2, title: 'Billing slice', body: validBody('src/billing/**'), state: 'OPEN', url: '', labels: ['forge'] },
        { number: 3, title: 'Auth follow-up', body: validBody('src/auth/extra.ts'), state: 'OPEN', url: '', labels: ['forge'] },
        { number: 4, title: 'UI after auth', body: validBody('src/ui/**', 1), state: 'OPEN', url: '', labels: ['forge'] },
      ];
      const openedPrs: GitHubPr[] = [];
      const autoMerged: number[] = [];

      const gh: GitHubClient = {
        listIssues: async () => issues,
        getIssue: async (n) => {
          const found = issues.find((i) => i.number === n);
          if (!found) throw new Error(`missing #${n}`);
          return found;
        },
        createIssue: async () => {
          throw new Error('unused');
        },
        findOpenPr: async (branch) => openedPrs.find((p) => p.headRefName === branch) ?? null,
        createPr: async ({ branch }) => {
          const pr: GitHubPr = {
            number: 100 + openedPrs.length,
            url: `https://github.com/o/r/pull/${100 + openedPrs.length}`,
            state: 'OPEN',
            headRefName: branch,
          };
          openedPrs.push(pr);
          return pr;
        },
        enableAutoMerge: async (prNumber) => {
          autoMerged.push(prNumber);
        },
      };

      const config: ForgeConfig = {
        baseBranch: 'main',
        issueLabel: 'forge',
        agent: 'claude',
        concurrency: 2,
        verify: ['test -f output.txt'],
        autoMerge: true,
        worktreeDir: '.forge/worktrees',
        timeoutMs: 10_000,
        minSpecChars: 50,
        minAcceptanceCriteria: 2,
      };

      const outcomes = await runIssues({
        cwd: repoDir,
        config,
        gh,
        once: true,
        runAgentFn: async ({ worktreePath }) => {
          writeFileSync(join(worktreePath, 'output.txt'), 'implemented\n');
          return { ok: true, exitCode: 0, timedOut: false, durationMs: 5, output: 'ok' };
        },
      });

      // Wave 1 runs #1 and #2 in parallel (#3 overlaps #1, #4 depends on #1)
      assert.deepEqual(
        outcomes.map((o) => [o.issueNumber, o.status]),
        [
          [1, 'shipped'],
          [2, 'shipped'],
        ],
      );
      assert.equal(openedPrs.length, 2);
      assert.equal(autoMerged.length, 2);

      // Direct shipIssue call fails cleanly when verify fails
      const failConfig: ForgeConfig = { ...config, verify: ['exit 1'] };
      await assert.rejects(
        () => shipIssue({ cwd: repoDir, config: failConfig, gh, issueNumber: 1 }),
        /Verification failed/,
      );

      // Selected --issue N enforces readiness checks (blocked on open #1)
      await assert.rejects(
        () => runIssues({ cwd: repoDir, config, gh, issueNumber: 4 }),
        /not ready: waiting on #1/,
      );

      // Failed agent preserves output tail in error message
      const failRun = await runIssues({
        cwd: repoDir,
        config,
        gh,
        issueNumber: 1,
        runAgentFn: async () => ({
          ok: false,
          exitCode: 1,
          timedOut: false,
          durationMs: 3,
          output: 'fatal: missing API key',
        }),
      });
      assert.equal(failRun[0]!.status, 'failed');
      assert.match(failRun[0]!.error ?? '', /missing API key/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
