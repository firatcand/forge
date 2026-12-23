import { execFile } from 'node:child_process';

export interface GitHubIssue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: 'OPEN' | 'CLOSED';
  readonly url: string;
  readonly labels: readonly string[];
}

export interface GitHubPr {
  readonly number: number;
  readonly url: string;
  readonly state: string;
  readonly headRefName: string;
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
  findOpenPr(branch: string): Promise<GitHubPr | null>;
  createPr(opts: {
    branch: string;
    baseBranch: string;
    title: string;
    body: string;
  }): Promise<GitHubPr>;
  enableAutoMerge(prNumber: number): Promise<void>;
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

    async findOpenPr(branch) {
      const { stdout } = await gh([
        'pr',
        'list',
        '--head',
        branch,
        '--state',
        'open',
        '--limit',
        '1',
        '--json',
        'number,url,state,headRefName',
      ]);
      const list = JSON.parse(stdout || '[]') as GitHubPr[];
      return list[0] ?? null;
    },

    async createPr({ branch, baseBranch, title, body }) {
      const { stdout } = await gh(
        [
          'pr',
          'create',
          '--head',
          branch,
          '--base',
          baseBranch,
          '--title',
          title,
          '--body-file',
          '-',
        ],
        body,
      );
      const url = stdout.trim().split('\n').pop()?.trim() ?? '';
      const numMatch = /\/pull\/(\d+)$/.exec(url);
      if (!numMatch) {
        throw new Error(`Could not parse created PR number from gh output: "${stdout.trim()}"`);
      }
      return {
        number: Number.parseInt(numMatch[1]!, 10),
        url,
        state: 'OPEN',
        headRefName: branch,
      };
    },

    async enableAutoMerge(prNumber) {
      await gh(['pr', 'merge', String(prNumber), '--auto', '--squash']);
    },
  };
}
