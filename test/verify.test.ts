import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runVerify } from '../src/verify.ts';

describe('R7: deterministic verification gate (src/verify.ts)', () => {
  it('runs verify commands sequentially and stops on first failure', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'forge-verify-'));
    try {
      const okRes = await runVerify(dir, ['echo step1', 'echo step2']);
      assert.equal(okRes.ok, true);
      assert.equal(okRes.steps.length, 2);

      const failRes = await runVerify(dir, ['echo ok', 'exit 2', 'echo never-runs']);
      assert.equal(failRes.ok, false);
      assert.equal(failRes.steps.length, 2);
      assert.equal(failRes.steps[1]!.exitCode, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
