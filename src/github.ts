import { execFile } from 'node:child_process';
import { parseAndValidateSpec, type SpecLimits } from './spec.ts';

export interface GitHubIssue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: 'OPEN' | 'CLOSED';
  readonly url: string;
  readonly labels: readonly string[];
}

export type ExecRunner = (
  bin: string,
  args: readonly string[],
  opts: { cwd: string; stdin?: string },
) => Promise<{ stdout: string; stderr: string }>;

export interface GitHubClient {
  listIssues(opts: { label: string; state: 'open' | 'closed' | 'all' }): Promise<GitHubIssue[]>;
  getIssue(issueNumber: number): Promise<GitHubIssue>;
  createIssue(opts: { title: string; body: string; label: string }): Promise<GitHubIssue>;
}

const defaultExec: ExecRunner = (bin, args, opts) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      bin,
      [...args],
      { cwd: opts.cwd, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr.trim() || err.message;
          reject(new Error(`${bin} ${args.slice(0, 3).join(' ')} failed: ${detail}`));
          return;
        }
        resolve({ stdout, stderr });
      },
    );
    if (opts.stdin !== undefined && child.stdin) {
      child.stdin.end(opts.stdin);
    }
  });

interface RawIssue {
  number: number;
  title: string;
  body?: string | null;
  state: string;
  url?: string;
  html_url?: string;
  labels?: { name: string }[];
  pull_request?: unknown;
}

function normalizeIssue(raw: RawIssue): GitHubIssue {
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body ?? '',
    state: raw.state.toUpperCase() === 'CLOSED' ? 'CLOSED' : 'OPEN',
    url: raw.url ?? raw.html_url ?? '',
    labels: (raw.labels ?? []).map((l) => l.name),
  };
}

export function createGitHubClient(cwd: string, run: ExecRunner = defaultExec): GitHubClient {
  const gh = (args: readonly string[], stdin?: string) =>
    run('gh', args, { cwd, ...(stdin !== undefined ? { stdin } : {}) });

  async function ensureLabel(label: string): Promise<void> {
    try {
      await gh(['label', 'create', label, '--force', '--description', 'Managed by Forge']);
    } catch {
      // Best-effort: user may lack label-create permission when label already exists.
    }
  }

  return {
    async listIssues({ label, state }) {
      const params = new URLSearchParams({
        labels: label,
        state,
        per_page: '100',
      });
      const { stdout } = await gh([
        'api',
        '--paginate',
        '--slurp',
        `repos/{owner}/{repo}/issues?${params.toString()}`,
      ]);
      const pages = JSON.parse(stdout || '[]') as RawIssue[][];
      const flat = pages.flat().filter((item) => item.pull_request === undefined);
      return flat.map(normalizeIssue);
    },

    async getIssue(issueNumber) {
      const { stdout } = await gh([
        'issue',
        'view',
        String(issueNumber),
        '--json',
        'number,title,body,state,url,labels',
      ]);
      return normalizeIssue(JSON.parse(stdout) as RawIssue);
    },

    async createIssue({ title, body, label }) {
      await ensureLabel(label);
      const { stdout } = await gh(
        ['issue', 'create', '--title', title, '--body-file', '-', '--label', label],
        body,
      );
      const url = stdout.trim().split('\n').pop()?.trim() ?? '';
      const numMatch = /\/issues\/(\d+)$/.exec(url);
      if (!numMatch) {
        throw new Error(`Could not parse created issue number from gh output: "${stdout.trim()}"`);
      }
      return {
        number: Number.parseInt(numMatch[1]!, 10),
        title,
        body,
        state: 'OPEN',
        url,
        labels: [label],
      };
    },
  };
}

export async function resolveExternalDependencies(
  issues: readonly GitHubIssue[],
  gh: GitHubClient,
  limits: SpecLimits,
): Promise<Map<number, 'OPEN' | 'CLOSED'>> {
  const known = new Set(issues.map((i) => i.number));
  const external = new Set<number>();
  for (const issue of issues) {
    if (issue.state !== 'OPEN') continue;
    const parsed = parseAndValidateSpec(issue.body, limits);
    if (!parsed.ok) continue;
    for (const dep of parsed.parsed.dependsOn) {
      if (!known.has(dep)) external.add(dep);
    }
  }

  const resolved = new Map<number, 'OPEN' | 'CLOSED'>();
  await Promise.all(
    [...external].map(async (depNum) => {
      try {
        const dep = await gh.getIssue(depNum);
        resolved.set(depNum, dep.state);
      } catch {
        // Leave unresolved (treated as not closed).
      }
    }),
  );
  return resolved;
}
