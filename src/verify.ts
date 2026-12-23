import { spawn } from 'node:child_process';

export interface VerifyStepResult {
  readonly command: string;
  readonly ok: boolean;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly output: string;
}

export interface VerifyResult {
  readonly ok: boolean;
  readonly steps: readonly VerifyStepResult[];
}

const MAX_STEP_OUTPUT_CHARS = 32 * 1024;
const DEFAULT_STEP_TIMEOUT_MS = 10 * 60 * 1000;

function runStep(
  cwd: string,
  command: string,
  timeoutMs: number,
): Promise<VerifyStepResult> {
  const startedAt = Date.now();
  return new Promise((resolvePromise) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';
    let timedOut = false;
    let settled = false;

    const append = (chunk: Buffer | string) => {
      output += chunk.toString();
      if (output.length > MAX_STEP_OUTPUT_CHARS) {
        output = output.slice(output.length - MAX_STEP_OUTPUT_CHARS);
      }
    };

    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5_000).unref();
    }, timeoutMs);
    timer.unref();

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        command,
        ok: !timedOut && exitCode === 0,
        exitCode,
        durationMs: Date.now() - startedAt,
        output: timedOut ? `${output}\n[timed out after ${timeoutMs}ms]` : output,
      });
    };

    child.on('error', (err) => {
      append(`\nverify error: ${err.message}\n`);
      finish(-1);
    });
    child.on('close', (code) => {
      finish(code ?? -1);
    });
  });
}

export async function runVerify(
  worktreePath: string,
  commands: readonly string[],
  opts: { readonly timeoutMs?: number } = {},
): Promise<VerifyResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
  const steps: VerifyStepResult[] = [];
  for (const command of commands) {
    const step = await runStep(worktreePath, command, timeoutMs);
    steps.push(step);
    if (!step.ok) {
      return { ok: false, steps };
    }
  }
  return { ok: true, steps };
}
