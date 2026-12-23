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

function killProcessTree(pid: number | undefined, signal: NodeJS.Signals, fallback: () => void): void {
  if (pid && process.platform !== 'win32') {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // Fall through to direct child kill.
    }
  }
  fallback();
}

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
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';
    let timedOut = false;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const append = (chunk: Buffer | string) => {
      output += chunk.toString();
      if (output.length > MAX_STEP_OUTPUT_CHARS) {
        output = output.slice(output.length - MAX_STEP_OUTPUT_CHARS);
      }
    };

    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolvePromise({
        command,
        ok: !timedOut && exitCode === 0,
        exitCode,
        durationMs: Date.now() - startedAt,
        output: timedOut ? `${output}\n[timed out after ${timeoutMs}ms]` : output,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid, 'SIGTERM', () => child.kill('SIGTERM'));
      killTimer = setTimeout(() => {
        killProcessTree(child.pid, 'SIGKILL', () => child.kill('SIGKILL'));
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(-1);
      }, 2_000);
      killTimer.unref();
    }, timeoutMs);
    timer.unref();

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
