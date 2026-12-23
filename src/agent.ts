import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ForgeConfig } from './config.ts';

export interface AgentRunResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly output: string;
}

const MAX_OUTPUT_CHARS = 64 * 1024;

export function buildTaskPayload(opts: {
  readonly issue: { readonly number: number; readonly title: string; readonly body: string };
  readonly repoRoot: string;
  readonly verifyCommands: readonly string[];
}): string {
  const parts: string[] = [
    `# Issue #${opts.issue.number}: ${opts.issue.title}`,
    '',
    opts.issue.body.trim(),
  ];

  const specPath = join(opts.repoRoot, 'SPEC.md');
  if (existsSync(specPath)) {
    const specContent = readFileSync(specPath, 'utf8').trim();
    if (specContent.length > 0) {
      parts.push('', '---', '## Repository SPEC.md', '', specContent);
    }
  }

  if (opts.verifyCommands.length > 0) {
    parts.push(
      '',
      '---',
      '## Required Verification Commands',
      ...opts.verifyCommands.map((cmd) => `- \`${cmd}\``),
    );
  }

  return `${parts.join('\n')}\n`;
}

function resolveAgentCommand(
  config: ForgeConfig,
  prompt: string,
): { readonly bin: string; readonly args: readonly string[] } {
  if (config.agentCommand && config.agentCommand.length > 0) {
    const [bin, ...rawArgs] = config.agentCommand;
    let replaced = false;
    const args = rawArgs.map((arg) => {
      if (arg.includes('{prompt}')) {
        replaced = true;
        return arg.replaceAll('{prompt}', prompt);
      }
      return arg;
    });
    if (!replaced) args.push(prompt);
    return { bin: bin!, args };
  }

  switch (config.agent) {
    case 'claude':
      return {
        bin: 'claude',
        args: ['-p', '--dangerously-skip-permissions', '--no-session-persistence', prompt],
      };
    case 'codex':
      return {
        bin: 'codex',
        args: ['exec', '--full-auto', '--color', 'never', prompt],
      };
    case 'gemini':
      return {
        bin: 'gemini',
        args: ['-p', prompt, '--approval-mode=yolo'],
      };
  }
}

export function runAgent(opts: {
  readonly config: ForgeConfig;
  readonly worktreePath: string;
  readonly prompt: string;
  readonly spawnFn?: typeof spawn;
}): Promise<AgentRunResult> {
  const { bin, args } = resolveAgentCommand(opts.config, opts.prompt);
  const spawner = opts.spawnFn ?? spawn;
  const startedAt = Date.now();

  return new Promise((resolvePromise) => {
    const child = spawner(bin, [...args], {
      cwd: opts.worktreePath,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';
    let timedOut = false;
    let settled = false;

    const append = (chunk: Buffer | string) => {
      output += chunk.toString();
      if (output.length > MAX_OUTPUT_CHARS) {
        output = output.slice(output.length - MAX_OUTPUT_CHARS);
      }
    };

    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5_000).unref();
    }, opts.config.timeoutMs);
    timer.unref();

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        ok: !timedOut && exitCode === 0,
        exitCode,
        timedOut,
        durationMs: Date.now() - startedAt,
        output,
      });
    };

    child.on('error', (err) => {
      append(`\nspawn error (${bin}): ${err.message}\n`);
      finish(-1);
    });
    child.on('close', (code) => {
      finish(code ?? -1);
    });
  });
}
