import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { buildTaskPayload, runAgent } from '../src/agent.ts';
import type { ForgeConfig } from '../src/config.ts';

function baseConfig(overrides: Partial<ForgeConfig> = {}): ForgeConfig {
  return {
    baseBranch: 'main',
    issueLabel: 'forge',
    agent: 'claude',
    concurrency: 2,
    verify: ['npm test'],
    autoMerge: false,
    worktreeDir: '.forge/worktrees',
    timeoutMs: 5_000,
    minSpecChars: 50,
    minAcceptanceCriteria: 2,
    ...overrides,
  };
}

function fakeSpawnRecorder(exitCode = 0) {
  const seen: { bin: string; args: readonly string[] }[] = [];
  const spawnFn = ((bin: string, args: readonly string[]) => {
    seen.push({ bin, args });
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      kill: () => void;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      child.stdout.end('done');
      child.stderr.end();
      child.emit('close', exitCode);
    });
    return child;
  }) as unknown as Parameters<typeof runAgent>[0]['spawnFn'];
  return { seen, spawnFn };
}

describe('R6: agent runner & minimal factual payload (src/agent.ts)', () => {
  it('builds factual task payload with optional SPEC.md and zero methodology prose', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forge-agent-'));
    try {
      writeFileSync(join(dir, 'SPEC.md'), 'Shared architecture notes.');
      const payload = buildTaskPayload({
        issue: { number: 3, title: 'Cache layer', body: '## Spec\nBuild LRU cache.' },
        repoRoot: dir,
        verifyCommands: ['npm test'],
      });
      assert.match(payload, /# Issue #3: Cache layer/);
      assert.match(payload, /Shared architecture notes\./);
      assert.match(payload, /`npm test`/);
      assert.doesNotMatch(payload, /Boil the Lake|Iron Law|CLAUDE\.md/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('spawns claude, codex, gemini, and custom agentCommand deterministically', async () => {
    for (const [agent, expectedBin, expectedFlag] of [
      ['claude', 'claude', '--dangerously-skip-permissions'],
      ['codex', 'codex', '--full-auto'],
      ['gemini', 'gemini', '--approval-mode=yolo'],
    ] as const) {
      const { seen, spawnFn } = fakeSpawnRecorder(0);
      const res = await runAgent({
        config: baseConfig({ agent }),
        worktreePath: '/tmp',
        prompt: 'task-body',
        spawnFn,
      });
      assert.equal(res.ok, true);
      assert.equal(seen[0]!.bin, expectedBin);
      assert.ok(seen[0]!.args.includes(expectedFlag));
      assert.ok(seen[0]!.args.includes('task-body'));
    }

    const { seen, spawnFn } = fakeSpawnRecorder(0);
    await runAgent({
      config: baseConfig({ agentCommand: ['my-agent', '--run', '{prompt}'] }),
      worktreePath: '/tmp',
      prompt: 'hello',
      spawnFn,
    });
    assert.deepEqual(seen[0], { bin: 'my-agent', args: ['--run', 'hello'] });
  });
});
