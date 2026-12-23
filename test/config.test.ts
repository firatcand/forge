import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { CONFIG_FILE, initConfig, loadConfig } from '../src/config.ts';

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'forge-config-'));
}

describe('R1: config (src/config.ts)', () => {
  it('initializes forge.json with detected verify scripts and creates no guidance files', () => {
    const dir = makeTempDir();
    try {
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ scripts: { typecheck: 'tsc --noEmit', test: 'node --test' } }),
      );
      const { path, config } = initConfig(dir);
      assert.equal(path, join(dir, CONFIG_FILE));
      assert.deepEqual(config.verify, ['npm run typecheck', 'npm run test']);
      assert.equal(config.agent, 'claude');
      assert.equal(existsSync(join(dir, 'CLAUDE.md')), false);
      assert.equal(existsSync(join(dir, 'AGENTS.md')), false);

      assert.throws(() => initConfig(dir), /already exists/);
      const forced = initConfig(dir, { force: true });
      assert.equal(forced.config.concurrency, 3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads valid config and rejects malformed fields', () => {
    const dir = makeTempDir();
    try {
      assert.throws(() => loadConfig(dir), /Missing forge\.json/);

      writeFileSync(
        join(dir, CONFIG_FILE),
        JSON.stringify({ agent: 'codex', concurrency: 4, autoMerge: true }),
      );
      const loaded = loadConfig(dir);
      assert.equal(loaded.agent, 'codex');
      assert.equal(loaded.concurrency, 4);
      assert.equal(loaded.autoMerge, true);
      assert.equal(loaded.issueLabel, 'forge');

      writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ agent: 'unknown' }));
      assert.throws(() => loadConfig(dir), /"agent" must be one of/);

      writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ concurrency: 0 }));
      assert.throws(() => loadConfig(dir), /"concurrency" must be a positive integer/);

      writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ agentCommand: [] }));
      assert.throws(() => loadConfig(dir), /"agentCommand" must contain at least/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
