import { execFile } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { ForgeConfig } from './config.ts';

export interface WorktreeInfo {
  readonly issueNumber: number;
  readonly branch: string;
  readonly path: string;
}

export interface LeaseHandle {
  readonly path: string;
  readonly release: () => void;
}

const LEASES_REL = '.forge/leases';
const LEASE_FILE_RE = /^issue-(\d+)\.json$/;
const BRANCH_PREFIX = 'forge/issue-';

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      [...args],
      { cwd, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`git ${args.slice(0, 3).join(' ')} failed: ${stderr.trim() || err.message}`));
          return;
        }
        resolvePromise(stdout);
      },
    );
  });
}

async function gitOk(cwd: string, args: readonly string[]): Promise<boolean> {
  try {
    await git(cwd, args);
    return true;
  } catch {
    return false;
  }
}

export function issueBranch(issueNumber: number): string {
  return `${BRANCH_PREFIX}${issueNumber}`;
}

async function resolveStartPoint(cwd: string, baseBranch: string): Promise<string> {
  const remoteRef = `refs/remotes/origin/${baseBranch}`;
  if (await gitOk(cwd, ['show-ref', '--verify', '--quiet', remoteRef])) {
    return `origin/${baseBranch}`;
  }
  return baseBranch;
}

export async function ensureWorktree(
  cwd: string,
  config: ForgeConfig,
  issueNumber: number,
): Promise<WorktreeInfo> {
  const branch = issueBranch(issueNumber);
  const rootDir = resolve(cwd, config.worktreeDir);
  const wtPath = join(rootDir, `issue-${issueNumber}`);
  mkdirSync(rootDir, { recursive: true });

  if (existsSync(join(wtPath, '.git'))) {
    return { issueNumber, branch, path: wtPath };
  }

  // Refresh remote base best-effort (offline / local-only repos still work).
  if (await gitOk(cwd, ['remote', 'get-url', 'origin'])) {
    await gitOk(cwd, ['fetch', 'origin', config.baseBranch]);
  }

  const branchExists = await gitOk(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (branchExists) {
    await git(cwd, ['worktree', 'add', wtPath, branch]);
  } else {
    const startPoint = await resolveStartPoint(cwd, config.baseBranch);
    await git(cwd, ['worktree', 'add', '-b', branch, wtPath, startPoint]);
  }
  return { issueNumber, branch, path: wtPath };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readLeasePid(filePath: string): number | null {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { pid?: unknown };
    return typeof parsed.pid === 'number' ? parsed.pid : null;
  } catch {
    return null;
  }
}

export function acquireLease(cwd: string, issueNumber: number): LeaseHandle {
  const dir = resolve(cwd, LEASES_REL);
  mkdirSync(dir, { recursive: true });
  const leasePath = join(dir, `issue-${issueNumber}.json`);
  const payload = JSON.stringify({
    issueNumber,
    pid: process.pid,
    acquiredAt: new Date().toISOString(),
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(leasePath, 'wx');
      try {
        writeSync(fd, payload);
      } finally {
        closeSync(fd);
      }
      return {
        path: leasePath,
        release: () => {
          try {
            unlinkSync(leasePath);
          } catch {
            // Already removed.
          }
        },
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const pid = readLeasePid(leasePath);
      if (pid !== null && isPidAlive(pid)) {
        throw new Error(`Issue #${issueNumber} is already leased by active process PID ${pid}.`);
      }
      // Reclaim stale lease from a terminated process and retry once.
      try {
        unlinkSync(leasePath);
      } catch {
        // Race with another reclaimer; retry handles it.
      }
    }
  }
  throw new Error(`Failed to acquire lease for issue #${issueNumber}.`);
}

export function listActiveLeases(cwd: string): Set<number> {
  const dir = resolve(cwd, LEASES_REL);
  const active = new Set<number>();
  if (!existsSync(dir)) return active;
  for (const name of readdirSync(dir)) {
    const match = LEASE_FILE_RE.exec(name);
    if (!match) continue;
    const filePath = join(dir, name);
    const pid = readLeasePid(filePath);
    if (pid !== null && isPidAlive(pid)) {
      active.add(Number.parseInt(match[1]!, 10));
    } else {
      try {
        unlinkSync(filePath);
      } catch {
        // Ignore race.
      }
    }
  }
  return active;
}

export async function commitAllIfDirty(
  worktreePath: string,
  baseBranch: string,
  message: string,
): Promise<boolean> {
  const status = (await git(worktreePath, ['status', '--porcelain'])).trim();
  if (status.length > 0) {
    await git(worktreePath, ['add', '-A']);
    await git(worktreePath, ['commit', '-m', message]);
  }
  const baseRef = await resolveStartPoint(worktreePath, baseBranch);
  const ahead = Number.parseInt(
    (await git(worktreePath, ['rev-list', '--count', `${baseRef}..HEAD`])).trim(),
    10,
  );
  return Number.isInteger(ahead) && ahead > 0;
}

export async function pushBranch(worktreePath: string, branch: string): Promise<void> {
  await git(worktreePath, ['push', '-u', 'origin', branch]);
}

export async function cleanWorktrees(
  cwd: string,
  config: ForgeConfig,
  target: ReadonlySet<number> | 'all',
): Promise<string[]> {
  const removed: string[] = [];
  const rootDir = resolve(cwd, config.worktreeDir);

  if (existsSync(rootDir)) {
    for (const entry of readdirSync(rootDir)) {
      const m = /^issue-(\d+)$/.exec(entry);
      if (!m) continue;
      const issueNum = Number.parseInt(m[1]!, 10);
      if (target !== 'all' && !target.has(issueNum)) continue;
      const wtPath = join(rootDir, entry);
      await git(cwd, ['worktree', 'remove', '--force', wtPath]);
      removed.push(wtPath);
      const branch = issueBranch(issueNum);
      await gitOk(cwd, ['branch', '-D', branch]);
    }
  }
  await gitOk(cwd, ['worktree', 'prune']);
  listActiveLeases(cwd);
  return removed;
}
