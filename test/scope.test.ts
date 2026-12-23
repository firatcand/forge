import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findScopeConflicts, scheduleIssues, type ScheduledIssueInput } from '../src/scope.ts';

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

describe('R3: scope overlap & parallel scheduler (src/scope.ts)', () => {
  it('detects overlapping scopes and allows explicit dependencies', () => {
    const open: ScheduledIssueInput[] = [
      {
        number: 10,
        title: 'Auth subsystem',
        body: makeBody({ scope: ['src/auth/**'] }),
        state: 'OPEN',
      },
      {
        number: 11,
        title: 'Billing',
        body: makeBody({ scope: ['src/billing'] }),
        state: 'OPEN',
      },
    ];

    const conflicts = findScopeConflicts(['src/auth/login.ts'], [], open, LIMITS);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]!.issueNumber, 10);

    // Explicit dependency exempts conflict with #10
    const chained = findScopeConflicts(['src/auth/login.ts'], [10], open, LIMITS);
    assert.equal(chained.length, 0);

    // Directory prefix overlap
    const dirConflict = findScopeConflicts(['src/billing/invoice.ts'], [], open, LIMITS);
    assert.equal(dirConflict.length, 1);
    assert.equal(dirConflict[0]!.issueNumber, 11);

    // Directory with dots and trailing slash overlaps files beneath it
    const dotDirOpen: ScheduledIssueInput[] = [
      { number: 20, title: 'Config.d', body: makeBody({ scope: ['src/config.d/'] }), state: 'OPEN' },
    ];
    const dotDirConflict = findScopeConflicts(['src/config.d/a.ts'], [], dotDirOpen, LIMITS);
    assert.equal(dotDirConflict.length, 1);
    assert.equal(dotDirConflict[0]!.issueNumber, 20);

    // Completely disjoint scope
    const clean = findScopeConflicts(['src/notifications/*.ts'], [], open, LIMITS);
    assert.equal(clean.length, 0);
  });

  it('schedules maximal conflict-free ready wave respecting dependencies, external closed deps, and active leases', () => {
    const issues: ScheduledIssueInput[] = [
      { number: 1, title: 'Closed base', body: makeBody({ scope: ['src/core/**'] }), state: 'CLOSED' },
      { number: 2, title: 'Auth', body: makeBody({ scope: ['src/auth/**'], dependsOn: [1, 99] }), state: 'OPEN' },
      { number: 3, title: 'Auth overlap', body: makeBody({ scope: ['src/auth/jwt.ts'] }), state: 'OPEN' },
      { number: 4, title: 'Billing', body: makeBody({ scope: ['src/billing/**'] }), state: 'OPEN' },
      { number: 5, title: 'Blocked on #2', body: makeBody({ scope: ['src/ui/**'], dependsOn: [2] }), state: 'OPEN' },
      { number: 6, title: 'Active leased', body: makeBody({ scope: ['src/search/**'] }), state: 'OPEN' },
      { number: 7, title: 'Invalid stub', body: 'just a short note', state: 'OPEN' },
    ];

    const plan = scheduleIssues(issues, {
      limits: LIMITS,
      concurrency: 3,
      activeIssues: new Set([6]),
      resolvedDependencies: new Map([[99, 'CLOSED']]),
    });

    // Ready issues: #2, #3, #4 (all deps closed, valid specs, not leased)
    assert.deepEqual(plan.ready.map((i) => i.number), [2, 3, 4]);
    // Parallel batch excludes #3 because it overlaps #2's scope
    assert.deepEqual(plan.batch.map((i) => i.number), [2, 4]);
    assert.deepEqual(
      plan.blocked.map((b) => b.number),
      [5, 6, 7],
    );
  });
});
