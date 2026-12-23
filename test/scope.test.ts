import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  findScopeConflicts,
  planWaves,
  scheduleIssues,
  type ScheduledIssueInput,
} from '../src/scope.ts';

const LIMITS = { minSpecChars: 50, minAcceptanceCriteria: 2 };

function makeBody(opts: { scope: string[]; dependsOn?: number[] }): string {
  const deps = opts.dependsOn?.length
    ? `\n## Depends On\n${opts.dependsOn.map((d) => `#${d}`).join(', ')}\n`
    : '';
  return [
    '## Spec',
    'Deliver a complete, independently testable vertical slice with full error handling and unit tests.',
    '',
    '## Scope',
    ...opts.scope.map((s) => `- ${s}`),
    '',
    '## Acceptance Criteria',
    '- [ ] Core behavior works end-to-end',
    '- [ ] Automated tests cover happy and failure paths',
    deps,
  ].join('\n');
}

describe('R3: scope overlap, ready batch, and multi-wave DAG (src/scope.ts)', () => {
  it('detects overlapping scopes and allows explicit dependencies', () => {
    const open: ScheduledIssueInput[] = [
      { number: 10, title: 'Auth subsystem', body: makeBody({ scope: ['src/auth/**'] }), state: 'OPEN' },
      { number: 11, title: 'Billing', body: makeBody({ scope: ['src/billing'] }), state: 'OPEN' },
    ];

    const conflicts = findScopeConflicts(['src/auth/login.ts'], [], open, LIMITS);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]!.issueNumber, 10);

    // Explicit dependency exempts conflict with #10
    assert.equal(findScopeConflicts(['src/auth/login.ts'], [10], open, LIMITS).length, 0);

    // Directory prefix overlap
    const dirConflict = findScopeConflicts(['src/billing/invoice.ts'], [], open, LIMITS);
    assert.equal(dirConflict.length, 1);
    assert.equal(dirConflict[0]!.issueNumber, 11);

    // Directory with dots and trailing slash overlaps files beneath it
    const dotDirOpen: ScheduledIssueInput[] = [
      { number: 20, title: 'Config.d', body: makeBody({ scope: ['src/config.d/'] }), state: 'OPEN' },
    ];
    assert.equal(findScopeConflicts(['src/config.d/a.ts'], [], dotDirOpen, LIMITS).length, 1);

    // Disjoint scope
    assert.equal(findScopeConflicts(['src/notifications/*.ts'], [], open, LIMITS).length, 0);
  });

  it('schedules single-wave ready batch and plans full multi-wave DAG with cycle detection', () => {
    const issues: ScheduledIssueInput[] = [
      { number: 1, title: 'Closed base', body: makeBody({ scope: ['src/core/**'] }), state: 'CLOSED' },
      { number: 2, title: 'Auth', body: makeBody({ scope: ['src/auth/**'], dependsOn: [1, 99] }), state: 'OPEN' },
      { number: 3, title: 'Auth overlap', body: makeBody({ scope: ['src/auth/jwt.ts'] }), state: 'OPEN' },
      { number: 4, title: 'Billing', body: makeBody({ scope: ['src/billing/**'] }), state: 'OPEN' },
      { number: 5, title: 'UI after auth', body: makeBody({ scope: ['src/ui/**'], dependsOn: [2] }), state: 'OPEN' },
      { number: 6, title: 'Cycle A', body: makeBody({ scope: ['src/a/**'], dependsOn: [7] }), state: 'OPEN' },
      { number: 7, title: 'Cycle B', body: makeBody({ scope: ['src/b/**'], dependsOn: [6] }), state: 'OPEN' },
      { number: 8, title: 'Invalid stub', body: 'just a short note', state: 'OPEN' },
    ];

    const opts = {
      limits: LIMITS,
      concurrency: 3,
      resolvedDependencies: new Map<number, 'OPEN' | 'CLOSED'>([[99, 'CLOSED']]),
    };

    const plan = scheduleIssues(issues, opts);
    assert.deepEqual(plan.ready.map((i) => i.number), [2, 3, 4]);
    assert.deepEqual(plan.batch.map((i) => i.number), [2, 4]);
    assert.deepEqual(plan.blocked.map((b) => b.number), [5, 6, 7, 8]);

    const graph = planWaves(issues, opts);
    // Wave 1: #2 and #4 (disjoint scopes); Wave 2: #3 (unblocked scope) and #5 (unblocked dep #2)
    assert.deepEqual(
      graph.waves.map((w) => w.map((x) => x.number)),
      [
        [2, 4],
        [3, 5],
      ],
    );
    assert.deepEqual(graph.blocked.map((b) => b.number), [8, 6, 7]);
    assert.ok(graph.blocked.some((b) => b.number === 6 && b.reason.includes('cycle')));
  });
});
