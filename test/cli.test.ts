import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

const CLI_ENTRY = resolve(import.meta.dirname, '../src/bin/forge.ts');
const TSX_IMPORT = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

function runCli(args: readonly string[], cwd: string) {
  return spawnSync(process.execPath, ['--import', TSX_IMPORT, CLI_ENTRY, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

describe('R9: CLI entrypoint (src/bin/forge.ts)', () => {
  it('supports --version, --help, init, worktree, verify, and rejects invalid specs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forge-cli-'));
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
      execFileSync('git', ['config', 'user.email', 'test@forge.dev'], { cwd: dir });
      execFileSync('git', ['config', 'user.name', 'Forge Test'], { cwd: dir });
      writeFileSync(join(dir, 'README.md'), 'hi\n');
      execFileSync('git', ['add', '.'], { cwd: dir });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });

      const ver = runCli(['--version'], dir);
      assert.equal(ver.status, 0);
      assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+/);

      const help = runCli(['--help'], dir);
      assert.equal(help.status, 0);
      assert.match(help.stdout, /forge issue create/);
      assert.match(help.stdout, /forge run/);

      const init = runCli(['init'], dir);
      assert.equal(init.status, 0);
      assert.equal(existsSync(join(dir, 'forge.json')), true);

      // Update verify to a simple deterministic command and run worktree + verify
      writeFileSync(
        join(dir, 'forge.json'),
        JSON.stringify({ baseBranch: 'main', verify: ['test -f README.md'] }),
      );
      const wt = runCli(['worktree', '9'], dir);
      assert.equal(wt.status, 0);
      assert.match(wt.stdout, /forge\/issue-9/);

      const verCmd = runCli(['verify', '9'], dir);
      assert.equal(verCmd.status, 0);
      assert.match(verCmd.stdout, /PASS/);

      // Weak spec fails validation deterministically without needing GitHub
      const badSpec = join(dir, 'bad.md');
      writeFileSync(badSpec, '## Spec\ntoo short\n');
      const val = runCli(['issue', 'validate', badSpec], dir);
      assert.equal(val.status, 1);
      assert.match(val.stderr, /Spec validation failed/);

      const unknown = runCli(['does-not-exist'], dir);
      assert.equal(unknown.status, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
