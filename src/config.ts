import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type AgentKind = 'claude' | 'codex' | 'gemini';

export interface ForgeConfig {
  readonly baseBranch: string;
  readonly issueLabel: string;
  readonly agent: AgentKind;
  readonly agentCommand?: readonly string[];
  readonly concurrency: number;
  readonly verify: readonly string[];
  readonly autoMerge: boolean;
  readonly worktreeDir: string;
  readonly timeoutMs: number;
  readonly minSpecChars: number;
  readonly minAcceptanceCriteria: number;
}

export const CONFIG_FILE = 'forge.json';

const VALID_AGENTS = new Set<string>(['claude', 'codex', 'gemini']);

const DEFAULTS: ForgeConfig = {
  baseBranch: 'main',
  issueLabel: 'forge',
  agent: 'claude',
  concurrency: 3,
  verify: [],
  autoMerge: false,
  worktreeDir: '.forge/worktrees',
  timeoutMs: 30 * 60 * 1000,
  minSpecChars: 120,
  minAcceptanceCriteria: 2,
};

function readString(obj: Record<string, unknown>, key: string, fallback: string): string {
  const val = obj[key];
  if (val === undefined) return fallback;
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new Error(`${CONFIG_FILE}: "${key}" must be a non-empty string`);
  }
  return val.trim();
}

function readPosInt(obj: Record<string, unknown>, key: string, fallback: number): number {
  const val = obj[key];
  if (val === undefined) return fallback;
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 1) {
    throw new Error(`${CONFIG_FILE}: "${key}" must be a positive integer`);
  }
  return val;
}

function readStringArray(
  obj: Record<string, unknown>,
  key: string,
  fallback: readonly string[],
): readonly string[] {
  const val = obj[key];
  if (val === undefined) return fallback;
  if (!Array.isArray(val) || !val.every((x) => typeof x === 'string' && x.trim().length > 0)) {
    throw new Error(`${CONFIG_FILE}: "${key}" must be an array of non-empty strings`);
  }
  return val.map((x) => x.trim());
}

export function loadConfig(cwd: string): ForgeConfig {
  const filePath = join(cwd, CONFIG_FILE);
  if (!existsSync(filePath)) {
    throw new Error(`Missing ${CONFIG_FILE} in ${cwd}. Run \`forge init\` first.`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new Error(`${CONFIG_FILE}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${CONFIG_FILE}: root value must be a JSON object`);
  }
  const obj = raw as Record<string, unknown>;
  const agentRaw = readString(obj, 'agent', DEFAULTS.agent);
  if (!VALID_AGENTS.has(agentRaw)) {
    throw new Error(`${CONFIG_FILE}: "agent" must be one of claude, codex, gemini`);
  }
  const autoMergeRaw = obj.autoMerge;
  if (autoMergeRaw !== undefined && typeof autoMergeRaw !== 'boolean') {
    throw new Error(`${CONFIG_FILE}: "autoMerge" must be a boolean`);
  }
  const agentCommand =
    obj.agentCommand !== undefined
      ? readStringArray(obj, 'agentCommand', [])
      : undefined;
  if (agentCommand !== undefined && agentCommand.length === 0) {
    throw new Error(`${CONFIG_FILE}: "agentCommand" must contain at least the binary name`);
  }

  return {
    baseBranch: readString(obj, 'baseBranch', DEFAULTS.baseBranch),
    issueLabel: readString(obj, 'issueLabel', DEFAULTS.issueLabel),
    agent: agentRaw as AgentKind,
    ...(agentCommand ? { agentCommand } : {}),
    concurrency: readPosInt(obj, 'concurrency', DEFAULTS.concurrency),
    verify: readStringArray(obj, 'verify', DEFAULTS.verify),
    autoMerge: autoMergeRaw ?? DEFAULTS.autoMerge,
    worktreeDir: readString(obj, 'worktreeDir', DEFAULTS.worktreeDir),
    timeoutMs: readPosInt(obj, 'timeoutMs', DEFAULTS.timeoutMs),
    minSpecChars: readPosInt(obj, 'minSpecChars', DEFAULTS.minSpecChars),
    minAcceptanceCriteria: readPosInt(obj, 'minAcceptanceCriteria', DEFAULTS.minAcceptanceCriteria),
  };
}

function detectBaseBranch(cwd: string): string {
  try {
    const ref = execFileSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const name = ref.replace(/^refs\/remotes\/origin\//, '');
    if (name && name !== ref) return name;
  } catch {
    // Fall back to current branch or 'main'.
  }
  try {
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (branch && branch !== 'HEAD') return branch;
  } catch {
    // Ignore — not yet a git repo.
  }
  return DEFAULTS.baseBranch;
}

function detectVerifyCommands(cwd: string): readonly string[] {
  const pkgPath = join(cwd, 'package.json');
  if (!existsSync(pkgPath)) return [];
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, unknown> };
    const scripts = pkg.scripts ?? {};
    const detected: string[] = [];
    for (const name of ['typecheck', 'test', 'build']) {
      if (typeof scripts[name] === 'string' && scripts[name].trim().length > 0) {
        detected.push(`npm run ${name}`);
      }
    }
    return detected;
  } catch {
    return [];
  }
}

export function initConfig(
  cwd: string,
  opts: { force?: boolean } = {},
): { path: string; config: ForgeConfig } {
  const filePath = join(cwd, CONFIG_FILE);
  if (existsSync(filePath) && !opts.force) {
    throw new Error(`${CONFIG_FILE} already exists. Pass --force to overwrite.`);
  }
  const config: ForgeConfig = {
    ...DEFAULTS,
    baseBranch: detectBaseBranch(cwd),
    verify: detectVerifyCommands(cwd),
  };
  writeFileSync(filePath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return { path: filePath, config };
}
