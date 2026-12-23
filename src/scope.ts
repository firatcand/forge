import { parseAndValidateSpec, type ParsedSpec, type SpecLimits } from './spec.ts';

export interface ScheduledIssueInput {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: 'OPEN' | 'CLOSED';
}

export interface ScopeConflict {
  readonly issueNumber: number;
  readonly issueTitle: string;
  readonly overlappingScopes: readonly string[];
}

export interface ReadyIssue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly parsed: ParsedSpec;
}

export interface IssuePlan {
  readonly ready: readonly ReadyIssue[];
  readonly batch: readonly ReadyIssue[];
  readonly blocked: readonly { readonly number: number; readonly title: string; readonly reason: string }[];
}

export interface WaveEntry {
  readonly number: number;
  readonly title: string;
  readonly scope: readonly string[];
  readonly dependsOn: readonly number[];
}

export interface WaveGraph {
  readonly waves: readonly (readonly WaveEntry[])[];
  readonly blocked: readonly { readonly number: number; readonly title: string; readonly reason: string }[];
}

// Single-segment glob intersection (supports `*` and `?`).
function segmentsOverlap(a: string, b: string): boolean {
  const m = a.length;
  const n = b.length;
  const dp: boolean[][] = Array.from({ length: m + 1 }, () => new Array<boolean>(n + 1).fill(false));
  dp[m]![n] = true;

  for (let i = m; i >= 0; i--) {
    for (let j = n; j >= 0; j--) {
      if (i === m && j === n) continue;
      let res = false;
      if (i < m && a[i] === '*') {
        res = dp[i + 1]![j]! || (j < n && dp[i]![j + 1]!);
      }
      if (!res && j < n && b[j] === '*') {
        res = dp[i]![j + 1]! || (i < m && dp[i + 1]![j]!);
      }
      if (!res && i < m && j < n) {
        if (a[i] === '?' || b[j] === '?' || a[i] === b[j]) {
          res = dp[i + 1]![j + 1]!;
        }
      }
      dp[i]![j] = res;
    }
  }
  return dp[0]![0]!;
}

function toSegments(pattern: string): string[] {
  const clean = pattern.replace(/\/+$/, '');
  if (clean === '' || clean === '.') return ['**'];
  const segs = clean.split('/').filter(Boolean);
  const last = segs[segs.length - 1]!;
  if (!/[*?]/.test(last) && !last.includes('.')) {
    return [...segs, '**'];
  }
  return segs;
}

function patternsOverlap(a: string, b: string): boolean {
  const sa = toSegments(a);
  const sb = toSegments(b);
  const m = sa.length;
  const n = sb.length;
  const dp: boolean[][] = Array.from({ length: m + 1 }, () => new Array<boolean>(n + 1).fill(false));
  dp[m]![n] = true;

  for (let i = m; i >= 0; i--) {
    for (let j = n; j >= 0; j--) {
      if (i === m && j === n) continue;
      let res = false;
      if (i < m && sa[i] === '**') {
        res = dp[i + 1]![j]! || (j < n && dp[i]![j + 1]!);
      }
      if (!res && j < n && sb[j] === '**') {
        res = dp[i]![j + 1]! || (i < m && dp[i + 1]![j]!);
      }
      if (!res && i < m && j < n && segmentsOverlap(sa[i]!, sb[j]!)) {
        res = dp[i + 1]![j + 1]!;
      }
      dp[i]![j] = res;
    }
  }
  return dp[0]![0]!;
}

function overlappingPairs(a: readonly string[], b: readonly string[]): string[] {
  const hits: string[] = [];
  for (const pa of a) {
    for (const pb of b) {
      if (patternsOverlap(pa, pb)) {
        hits.push(pa === pb ? pa : `${pa} <-> ${pb}`);
      }
    }
  }
  return hits;
}

export function findScopeConflicts(
  candidateScope: readonly string[],
  candidateDependsOn: readonly number[],
  openIssues: readonly ScheduledIssueInput[],
  limits: SpecLimits,
  ignoreIssueNumber?: number,
): readonly ScopeConflict[] {
  const deps = new Set(candidateDependsOn);
  const conflicts: ScopeConflict[] = [];
  for (const issue of openIssues) {
    if (issue.state !== 'OPEN') continue;
    if (ignoreIssueNumber !== undefined && issue.number === ignoreIssueNumber) continue;
    if (deps.has(issue.number)) continue;
    const parsed = parseAndValidateSpec(issue.body, limits);
    if (!parsed.ok) continue;
    const hits = overlappingPairs(candidateScope, parsed.parsed.scope);
    if (hits.length > 0) {
      conflicts.push({
        issueNumber: issue.number,
        issueTitle: issue.title,
        overlappingScopes: hits,
      });
    }
  }
  return conflicts;
}

export function scheduleIssues(
  issues: readonly ScheduledIssueInput[],
  opts: {
    readonly limits: SpecLimits;
    readonly concurrency: number;
    readonly resolvedDependencies?: ReadonlyMap<number, 'OPEN' | 'CLOSED'>;
  },
): IssuePlan {
  const closedNumbers = new Set(
    issues.filter((i) => i.state === 'CLOSED').map((i) => i.number),
  );
  if (opts.resolvedDependencies) {
    for (const [num, state] of opts.resolvedDependencies) {
      if (state === 'CLOSED') closedNumbers.add(num);
    }
  }
  const openIssues = [...issues]
    .filter((i) => i.state === 'OPEN')
    .sort((a, b) => a.number - b.number);

  const ready: ReadyIssue[] = [];
  const blocked: { number: number; title: string; reason: string }[] = [];

  for (const issue of openIssues) {
    const res = parseAndValidateSpec(issue.body, opts.limits);
    if (!res.ok) {
      blocked.push({
        number: issue.number,
        title: issue.title,
        reason: `invalid spec: ${res.errors[0]}`,
      });
      continue;
    }
    const openDeps = res.parsed.dependsOn.filter((dep) => !closedNumbers.has(dep));
    if (openDeps.length > 0) {
      blocked.push({
        number: issue.number,
        title: issue.title,
        reason: `waiting on ${openDeps.map((d) => `#${d}`).join(', ')}`,
      });
      continue;
    }
    ready.push({
      number: issue.number,
      title: issue.title,
      body: issue.body,
      parsed: res.parsed,
    });
  }

  const batch: ReadyIssue[] = [];
  const claimedScopes: (readonly string[])[] = [];
  for (const issue of ready) {
    if (batch.length >= opts.concurrency) break;
    const collides = claimedScopes.some((s) => overlappingPairs(issue.parsed.scope, s).length > 0);
    if (!collides) {
      batch.push(issue);
      claimedScopes.push(issue.parsed.scope);
    }
  }

  return { ready, batch, blocked };
}

export function planWaves(
  issues: readonly ScheduledIssueInput[],
  opts: {
    readonly limits: SpecLimits;
    readonly concurrency: number;
    readonly resolvedDependencies?: ReadonlyMap<number, 'OPEN' | 'CLOSED'>;
  },
): WaveGraph {
  const done = new Set(issues.filter((i) => i.state === 'CLOSED').map((i) => i.number));
  if (opts.resolvedDependencies) {
    for (const [num, state] of opts.resolvedDependencies) {
      if (state === 'CLOSED') done.add(num);
    }
  }

  const openSorted = [...issues]
    .filter((i) => i.state === 'OPEN')
    .sort((a, b) => a.number - b.number);

  const remaining: ReadyIssue[] = [];
  const blocked: { number: number; title: string; reason: string }[] = [];

  for (const issue of openSorted) {
    const res = parseAndValidateSpec(issue.body, opts.limits);
    if (!res.ok) {
      blocked.push({
        number: issue.number,
        title: issue.title,
        reason: `invalid spec: ${res.errors[0]}`,
      });
      continue;
    }
    remaining.push({
      number: issue.number,
      title: issue.title,
      body: issue.body,
      parsed: res.parsed,
    });
  }

  const waves: WaveEntry[][] = [];
  const pool = [...remaining];

  while (pool.length > 0) {
    const wave: ReadyIssue[] = [];
    const claimedScopes: (readonly string[])[] = [];

    for (const item of pool) {
      if (wave.length >= opts.concurrency) break;
      const depsMet = item.parsed.dependsOn.every((dep) => done.has(dep));
      if (!depsMet) continue;
      const collides = claimedScopes.some((s) => overlappingPairs(item.parsed.scope, s).length > 0);
      if (collides) continue;
      wave.push(item);
      claimedScopes.push(item.parsed.scope);
    }

    if (wave.length === 0) {
      // Remaining open valid issues are blocked on external open/missing issues or form a cycle.
      const remainingNums = new Set(pool.map((p) => p.number));
      for (const item of pool) {
        const unmet = item.parsed.dependsOn.filter((dep) => !done.has(dep));
        const hasCycleDep = unmet.some((dep) => remainingNums.has(dep));
        blocked.push({
          number: item.number,
          title: item.title,
          reason: hasCycleDep
            ? `dependency cycle or blocked chain involving ${unmet.map((d) => `#${d}`).join(', ')}`
            : `waiting on external open/missing ${unmet.map((d) => `#${d}`).join(', ')}`,
        });
      }
      break;
    }

    const chosen = new Set(wave.map((w) => w.number));
    waves.push(
      wave.map((w) => ({
        number: w.number,
        title: w.title,
        scope: w.parsed.scope,
        dependsOn: w.parsed.dependsOn,
      })),
    );
    for (const num of chosen) done.add(num);
    for (let i = pool.length - 1; i >= 0; i--) {
      if (chosen.has(pool[i]!.number)) pool.splice(i, 1);
    }
  }

  return { waves, blocked };
}
