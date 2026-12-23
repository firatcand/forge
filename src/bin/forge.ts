#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_FILE, initConfig, loadConfig, type AgentKind } from '../config.ts';
import { createGitHubClient } from '../github.ts';
import { resolveExternalDependencies, runIssues, shipIssue } from '../pipeline.ts';
import { findScopeConflicts, scheduleIssues } from '../scope.ts';
import { parseAndValidateSpec } from '../spec.ts';
import { runVerify } from '../verify.ts';
import { cleanWorktrees, ensureWorktree, listActiveLeases } from '../worktree.ts';

function readVersion(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const rel of ['../../package.json', '../package.json']) {
    const p = resolve(here, rel);
    if (!existsSync(p)) continue;
    const pkg = JSON.parse(readFileSync(p, 'utf8')) as { version?: string };
    if (pkg.version) return pkg.version;
  }
  return '0.0.0';
}

function readFlag(args: readonly string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const cur = args[i]!;
    if (cur === name) {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`Flag ${name} requires a value.`);
      }
      return next;
    }
    if (cur.startsWith(`${name}=`)) {
      const val = cur.slice(name.length + 1);
      if (val.length === 0) throw new Error(`Flag ${name} requires a value.`);
      return val;
    }
  }
  return undefined;
}

function parseIssueNumber(raw: string | undefined): number {
  if (!raw) throw new Error('Expected an issue number (e.g. 42 or #42).');
  const cleaned = raw.startsWith('#') ? raw.slice(1) : raw;
  const num = Number.parseInt(cleaned, 10);
  if (!Number.isInteger(num) || num <= 0 || String(num) !== cleaned) {
    throw new Error(`Invalid issue number "${raw}".`);
  }
  return num;
}

function printHelp(version: string): void {
  console.log(
    [
      `forge ${version} — deterministic GitHub issue & parallel worktree runner`,
      '',
      'Usage:',
      '  forge init [--force]                                   Create forge.json',
      '  forge issue create --title <t> [--file <p>|--body <b>] Validate spec & scope, create GitHub issue',
      '                     [--allow-overlap]',
      '  forge issue validate <file | #N>                       Validate spec structure & scope overlap',
      '  forge issue list [--ready] [--json]                    List open issues, deps, scope, ready state',
      '  forge worktree <N>                                     Prepare isolated git worktree for issue #N',
      '  forge verify <N>                                       Run configured verify commands in worktree',
      '  forge ship <N>                                         Verify, commit, push, open PR (Closes #N)',
      '  forge run [--issue <N>] [--concurrency <k>]            Run ready issues in parallel worktrees',
      '            [--agent claude|codex|gemini] [--dry-run] [--once] [--json]',
      '  forge clean [--all] [--force]                          Remove worktrees/branches for closed issues',
      '  forge --version | --help',
      '',
      'Required GitHub issue spec sections:',
      '  ## Spec                  Detailed design & behavior',
      '  ## Scope                 Repo-relative file paths / globs owned by this issue',
      '  ## Acceptance Criteria   Markdown checklist (- [ ] ...)',
      '  ## Depends On            Optional issue refs (#12, #15)',
    ].join('\n'),
  );
}

function readInputBody(args: readonly string[]): string {
  const file = readFlag(args, '--file');
  const body = readFlag(args, '--body');
  if (file && body) throw new Error('Pass either --file or --body, not both.');
  if (file) return readFileSync(file, 'utf8');
  if (body) return body;
  if (!process.stdin.isTTY) return readFileSync(0, 'utf8');
  throw new Error('Provide issue body via --file <path>, --body <markdown>, or stdin.');
}

async function handleIssue(args: readonly string[], cwd: string): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const config = loadConfig(cwd);
  const gh = createGitHubClient(cwd);
  const limits = {
    minSpecChars: config.minSpecChars,
    minAcceptanceCriteria: config.minAcceptanceCriteria,
  };

  if (sub === 'create') {
    const title = readFlag(rest, '--title');
    if (!title) throw new Error('forge issue create requires --title <title>.');
    const body = readInputBody(rest);
    const parsed = parseAndValidateSpec(body, limits);
    if (!parsed.ok) {
      console.error('Spec validation failed:');
      for (const e of parsed.errors) console.error(`  - ${e}`);
      return 1;
    }

    if (!rest.includes('--allow-overlap')) {
      const openIssues = await gh.listIssues({ label: config.issueLabel, state: 'open' });
      const conflicts = findScopeConflicts(
        parsed.parsed.scope,
        parsed.parsed.dependsOn,
        openIssues,
        limits,
      );
      if (conflicts.length > 0) {
        console.error('Scope overlaps with existing open issue(s):');
        for (const c of conflicts) {
          console.error(
            `  - #${c.issueNumber} (${c.issueTitle}): ${c.overlappingScopes.join(', ')} — merge into #${c.issueNumber} or add "Depends on #${c.issueNumber}".`,
          );
        }
        return 1;
      }
    }

    const created = await gh.createIssue({ title, body, label: config.issueLabel });
    console.log(`Created #${created.number}: ${created.url}`);
    return 0;
  }

  if (sub === 'validate') {
    const target = rest[0];
    if (!target) throw new Error('Usage: forge issue validate <file | #N>');
    let body: string;
    let ignoreNumber: number | undefined;
    if (/^#?\d+$/.test(target) && !existsSync(target)) {
      const num = parseIssueNumber(target);
      const issue = await gh.getIssue(num);
      body = issue.body;
      ignoreNumber = num;
    } else {
      body = readFileSync(target, 'utf8');
    }

    const parsed = parseAndValidateSpec(body, limits);
    if (!parsed.ok) {
      console.error('Spec validation failed:');
      for (const e of parsed.errors) console.error(`  - ${e}`);
      return 1;
    }

    const openIssues = await gh.listIssues({ label: config.issueLabel, state: 'open' });
    const conflicts = findScopeConflicts(
      parsed.parsed.scope,
      parsed.parsed.dependsOn,
      openIssues,
      limits,
      ignoreNumber,
    );
    if (conflicts.length > 0) {
      console.error('Scope conflicts detected:');
      for (const c of conflicts) {
        console.error(`  - #${c.issueNumber} (${c.issueTitle}): ${c.overlappingScopes.join(', ')}`);
      }
      return 1;
    }

    console.log(
      `Valid spec (${parsed.parsed.scope.length} scope pattern(s), ${parsed.parsed.acceptanceCriteria.length} acceptance criteria, ${parsed.parsed.dependsOn.length} dependency ref(s)).`,
    );
    return 0;
  }

  if (sub === 'list') {
    const issues = await gh.listIssues({ label: config.issueLabel, state: 'all' });
    const resolvedDeps = await resolveExternalDependencies(issues, gh, limits);
    const active = listActiveLeases(cwd);
    const plan = scheduleIssues(issues, {
      limits,
      concurrency: config.concurrency,
      activeIssues: active,
      resolvedDependencies: resolvedDeps,
    });
    const onlyReady = rest.includes('--ready');
    const asJson = rest.includes('--json');

    if (asJson) {
      console.log(
        JSON.stringify(onlyReady ? { ready: plan.ready, batch: plan.batch } : plan, null, 2),
      );
      return 0;
    }

    console.log(`Ready (${plan.ready.length}, parallel batch ${plan.batch.length}):`);
    for (const r of plan.ready) {
      const inBatch = plan.batch.some((b) => b.number === r.number) ? '*' : ' ';
      console.log(`  ${inBatch} #${r.number} ${r.title} [${r.parsed.scope.join(', ')}]`);
    }
    if (!onlyReady && plan.blocked.length > 0) {
      console.log(`Blocked (${plan.blocked.length}):`);
      for (const b of plan.blocked) {
        console.log(`    #${b.number} ${b.title} — ${b.reason}`);
      }
    }
    return 0;
  }

  throw new Error(`Unknown issue subcommand "${sub ?? ''}". Expected: create, validate, list.`);
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const version = readVersion();

  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    printHelp(version);
    return 0;
  }
  if (args[0] === '--version' || args[0] === '-v') {
    console.log(version);
    return 0;
  }

  const cwd = process.cwd();
  const cmd = args[0]!;
  const rest = args.slice(1);

  if (cmd === 'init') {
    const res = initConfig(cwd, { force: rest.includes('--force') });
    console.log(`Wrote ${CONFIG_FILE} at ${res.path}`);
    return 0;
  }

  if (cmd === 'issue') {
    return handleIssue(rest, cwd);
  }

  const config = loadConfig(cwd);

  if (cmd === 'worktree') {
    const num = parseIssueNumber(rest[0]);
    const wt = await ensureWorktree(cwd, config, num);
    console.log(`${wt.path} (${wt.branch})`);
    return 0;
  }

  if (cmd === 'verify') {
    const num = parseIssueNumber(rest[0]);
    const wt = await ensureWorktree(cwd, config, num);
    const res = await runVerify(wt.path, config.verify, { timeoutMs: config.timeoutMs });
    for (const step of res.steps) {
      console.log(`${step.ok ? 'PASS' : 'FAIL'} [${step.durationMs}ms] ${step.command}`);
      if (!step.ok && step.output.trim()) console.error(step.output.trim());
    }
    return res.ok ? 0 : 1;
  }

  const gh = createGitHubClient(cwd);

  if (cmd === 'ship') {
    const num = parseIssueNumber(rest[0]);
    const res = await shipIssue({ cwd, config, gh, issueNumber: num });
    console.log(`Shipped #${res.issueNumber} -> ${res.prUrl}${res.autoMergeEnabled ? ' (auto-merge enabled)' : ''}`);
    return 0;
  }

  if (cmd === 'run') {
    const issueFlag = readFlag(rest, '--issue');
    const concFlag = readFlag(rest, '--concurrency');
    const agentFlag = readFlag(rest, '--agent');
    const dryRun = rest.includes('--dry-run');
    const once = rest.includes('--once');
    const asJson = rest.includes('--json');

    let effectiveConfig = config;
    if (concFlag !== undefined) {
      const c = Number.parseInt(concFlag, 10);
      if (!Number.isInteger(c) || c < 1) throw new Error('--concurrency must be a positive integer.');
      effectiveConfig = { ...effectiveConfig, concurrency: c };
    }
    if (agentFlag !== undefined) {
      if (agentFlag !== 'claude' && agentFlag !== 'codex' && agentFlag !== 'gemini') {
        throw new Error('--agent must be one of claude, codex, gemini.');
      }
      effectiveConfig = { ...effectiveConfig, agent: agentFlag as AgentKind };
    }

    const outcomes = await runIssues({
      cwd,
      config: effectiveConfig,
      gh,
      ...(issueFlag !== undefined ? { issueNumber: parseIssueNumber(issueFlag) } : {}),
      dryRun,
      once,
      log: (line) => {
        if (!asJson) console.log(line);
      },
    });

    if (asJson) {
      console.log(JSON.stringify(outcomes, null, 2));
    } else if (!dryRun && outcomes.length === 0) {
      console.log('No ready issues to run.');
    }

    return outcomes.some((o) => o.status === 'failed') ? 1 : 0;
  }

  if (cmd === 'clean') {
    const all = rest.includes('--all');
    const force = rest.includes('--force');
    let target: ReadonlySet<number> | 'all' = 'all';
    if (!all) {
      const closed = await gh.listIssues({ label: config.issueLabel, state: 'closed' });
      target = new Set(closed.map((i) => i.number));
    }
    const { removed, skipped } = await cleanWorktrees(cwd, config, target, { force });
    console.log(`Removed ${removed.length} worktree(s).`);
    for (const s of skipped) {
      console.error(`Skipped ${s.path}: ${s.reason}`);
    }
    return skipped.length > 0 ? 1 : 0;
  }

  throw new Error(`Unknown command "${cmd}". Run \`forge --help\` for usage.`);
}

void main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    console.error(`forge: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
