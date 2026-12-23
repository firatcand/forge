import { buildTaskPayload, runAgent } from './agent.ts';
import type { ForgeConfig } from './config.ts';
import type { GitHubClient, GitHubIssue } from './github.ts';
import { scheduleIssues, type ReadyIssue } from './scope.ts';
import { parseAndValidateSpec } from './spec.ts';
import { runVerify } from './verify.ts';
import {
  acquireLease,
  commitAllIfDirty,
  ensureWorktree,
  issueBranch,
  listActiveLeases,
  pushBranch,
} from './worktree.ts';

export interface ShipResult {
  readonly issueNumber: number;
  readonly branch: string;
  readonly prUrl: string;
  readonly prNumber: number;
  readonly autoMergeEnabled: boolean;
}

export interface RunIssueOutcome {
  readonly issueNumber: number;
  readonly status: 'shipped' | 'failed';
  readonly prUrl?: string;
  readonly error?: string;
  readonly durationMs: number;
}

export async function shipIssue(opts: {
  readonly cwd: string;
  readonly config: ForgeConfig;
  readonly gh: GitHubClient;
  readonly issueNumber: number;
  readonly worktreePath?: string;
  readonly issue?: GitHubIssue;
}): Promise<ShipResult> {
  const issue = opts.issue ?? (await opts.gh.getIssue(opts.issueNumber));
  const wt = opts.worktreePath
    ? { issueNumber: opts.issueNumber, branch: issueBranch(opts.issueNumber), path: opts.worktreePath }
    : await ensureWorktree(opts.cwd, opts.config, opts.issueNumber);

  const verify = await runVerify(wt.path, opts.config.verify, {
    timeoutMs: opts.config.timeoutMs,
  });
  if (!verify.ok) {
    const failed = verify.steps[verify.steps.length - 1]!;
    throw new Error(
      `Verification failed for #${opts.issueNumber} on "${failed.command}" (exit ${failed.exitCode}):\n${failed.output.trim()}`,
    );
  }

  const hasCommits = await commitAllIfDirty(
    wt.path,
    opts.config.baseBranch,
    `feat: resolve #${issue.number} ${issue.title}`,
  );
  if (!hasCommits) {
    throw new Error(`No changes produced for #${opts.issueNumber}; refusing to open empty PR.`);
  }

  await pushBranch(wt.path, wt.branch);

  const existing = await opts.gh.findOpenPr(wt.branch);
  const pr =
    existing ??
    (await opts.gh.createPr({
      branch: wt.branch,
      baseBranch: opts.config.baseBranch,
      title: `${issue.title} (#${issue.number})`,
      body: `Closes #${issue.number}\n\nVerified with:\n${
        opts.config.verify.length > 0
          ? opts.config.verify.map((c) => `- \`${c}\``).join('\n')
          : '- (no verify commands configured)'
      }\n`,
    }));

  let autoMergeEnabled = false;
  if (opts.config.autoMerge) {
    await opts.gh.enableAutoMerge(pr.number);
    autoMergeEnabled = true;
  }

  return {
    issueNumber: issue.number,
    branch: wt.branch,
    prUrl: pr.url,
    prNumber: pr.number,
    autoMergeEnabled,
  };
}

async function executeOne(opts: {
  readonly cwd: string;
  readonly config: ForgeConfig;
  readonly gh: GitHubClient;
  readonly issue: ReadyIssue;
  readonly runAgentFn: typeof runAgent;
  readonly log: (line: string) => void;
}): Promise<RunIssueOutcome> {
  const startedAt = Date.now();
  const lease = acquireLease(opts.cwd, opts.issue.number);
  try {
    opts.log(`[#${opts.issue.number}] preparing worktree (${issueBranch(opts.issue.number)})`);
    const wt = await ensureWorktree(opts.cwd, opts.config, opts.issue.number);
    const prompt = buildTaskPayload({
      issue: opts.issue,
      repoRoot: opts.cwd,
      verifyCommands: opts.config.verify,
    });
    opts.log(`[#${opts.issue.number}] running ${opts.config.agent} in ${wt.path}`);
    const agentRes = await opts.runAgentFn({
      config: opts.config,
      worktreePath: wt.path,
      prompt,
    });
    if (!agentRes.ok) {
      return {
        issueNumber: opts.issue.number,
        status: 'failed',
        error: agentRes.timedOut
          ? `agent timed out after ${opts.config.timeoutMs}ms`
          : `agent exited with code ${agentRes.exitCode}`,
        durationMs: Date.now() - startedAt,
      };
    }

    opts.log(`[#${opts.issue.number}] verifying & shipping`);
    const shipped = await shipIssue({
      cwd: opts.cwd,
      config: opts.config,
      gh: opts.gh,
      issueNumber: opts.issue.number,
      worktreePath: wt.path,
      issue: {
        number: opts.issue.number,
        title: opts.issue.title,
        body: opts.issue.body,
        state: 'OPEN',
        url: '',
        labels: [opts.config.issueLabel],
      },
    });
    opts.log(`[#${opts.issue.number}] PR ready: ${shipped.prUrl}`);
    return {
      issueNumber: opts.issue.number,
      status: 'shipped',
      prUrl: shipped.prUrl,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      issueNumber: opts.issue.number,
      status: 'failed',
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - startedAt,
    };
  } finally {
    lease.release();
  }
}

export async function runIssues(opts: {
  readonly cwd: string;
  readonly config: ForgeConfig;
  readonly gh: GitHubClient;
  readonly issueNumber?: number;
  readonly dryRun?: boolean;
  readonly once?: boolean;
  readonly runAgentFn?: typeof runAgent;
  readonly log?: (line: string) => void;
}): Promise<RunIssueOutcome[]> {
  const runAgentFn = opts.runAgentFn ?? runAgent;
  const log = opts.log ?? (() => {});
  const limits = {
    minSpecChars: opts.config.minSpecChars,
    minAcceptanceCriteria: opts.config.minAcceptanceCriteria,
  };

  if (opts.issueNumber !== undefined) {
    const issue = await opts.gh.getIssue(opts.issueNumber);
    const parsed = parseAndValidateSpec(issue.body, limits);
    if (!parsed.ok) {
      throw new Error(`Issue #${issue.number} failed spec validation:\n- ${parsed.errors.join('\n- ')}`);
    }
    if (opts.dryRun) {
      log(`[dry-run] would run #${issue.number}: ${issue.title}`);
      return [];
    }
    return [
      await executeOne({
        cwd: opts.cwd,
        config: opts.config,
        gh: opts.gh,
        issue: {
          number: issue.number,
          title: issue.title,
          body: issue.body,
          parsed: parsed.parsed,
        },
        runAgentFn,
        log,
      }),
    ];
  }

  const allOutcomes: RunIssueOutcome[] = [];
  const attempted = new Set<number>();

  while (true) {
    const issues = await opts.gh.listIssues({ label: opts.config.issueLabel, state: 'all' });
    const active = listActiveLeases(opts.cwd);
    for (const num of attempted) active.add(num);

    const plan = scheduleIssues(issues, {
      limits,
      concurrency: opts.config.concurrency,
      activeIssues: active,
    });

    if (plan.batch.length === 0) break;

    if (opts.dryRun) {
      for (const item of plan.batch) {
        log(`[dry-run] would run #${item.number}: ${item.title} [${item.parsed.scope.join(', ')}]`);
      }
      break;
    }

    // Filter out issues that already have an open PR on their branch.
    const toRun: ReadyIssue[] = [];
    for (const item of plan.batch) {
      const existingPr = await opts.gh.findOpenPr(issueBranch(item.number));
      if (existingPr) {
        attempted.add(item.number);
        log(`[#${item.number}] skipping — open PR already exists: ${existingPr.url}`);
      } else {
        toRun.push(item);
      }
    }
    if (toRun.length === 0) {
      if (opts.once) break;
      continue;
    }

    log(`Starting parallel wave of ${toRun.length} issue(s): ${toRun.map((i) => `#${i.number}`).join(', ')}`);
    const waveResults = await Promise.all(
      toRun.map((issue) =>
        executeOne({
          cwd: opts.cwd,
          config: opts.config,
          gh: opts.gh,
          issue,
          runAgentFn,
          log,
        }),
      ),
    );

    for (const outcome of waveResults) {
      attempted.add(outcome.issueNumber);
      allOutcomes.push(outcome);
    }

    if (opts.once) break;
  }

  return allOutcomes;
}
