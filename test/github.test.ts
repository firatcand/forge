import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createGitHubClient,
  resolveExternalDependencies,
  type ExecRunner,
} from '../src/github.ts';

describe('R4: GitHub CLI client & dependency resolution (src/github.ts)', () => {
  it('lists paginated issues (filtering PRs), views/creates issues, and resolves external deps', async () => {
    const calls: { bin: string; args: readonly string[]; stdin?: string }[] = [];
    const fakeRun: ExecRunner = async (bin, args, opts) => {
      calls.push({ bin, args, ...(opts.stdin !== undefined ? { stdin: opts.stdin } : {}) });
      if (args[0] === 'api' && args[1] === '--paginate') {
        return {
          stdout: JSON.stringify([
            [
              {
                number: 7,
                title: 'Add auth',
                body: [
                  '## Spec',
                  'Deliver full vertical slice authentication middleware with complete unit tests.',
                  '## Scope',
                  '- src/auth/**',
                  '## Acceptance Criteria',
                  '- [ ] Token verification works',
                  '- [ ] Invalid tokens return 401',
                  '## Depends On',
                  '#99',
                ].join('\n'),
                state: 'open',
                html_url: 'https://github.com/o/r/issues/7',
                labels: [{ name: 'forge' }],
              },
              {
                number: 8,
                title: 'PR filtered out',
                body: '',
                state: 'open',
                html_url: 'https://github.com/o/r/pull/8',
                pull_request: { url: 'https://api.github.com/repos/o/r/pulls/8' },
              },
            ],
            [
              {
                number: 9,
                title: 'Page 2 issue',
                body: 'page 2',
                state: 'closed',
                html_url: 'https://github.com/o/r/issues/9',
                labels: [{ name: 'forge' }],
              },
            ],
          ]),
          stderr: '',
        };
      }
      if (args[0] === 'issue' && args[1] === 'view') {
        const num = Number(args[2]);
        return {
          stdout: JSON.stringify({
            number: num,
            title: `Issue #${num}`,
            body: 'body',
            state: num === 99 ? 'CLOSED' : 'OPEN',
            url: `https://github.com/o/r/issues/${num}`,
            labels: [],
          }),
          stderr: '',
        };
      }
      if (args[0] === 'issue' && args[1] === 'create') {
        return { stdout: 'https://github.com/o/r/issues/42\n', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };

    const gh = createGitHubClient('/repo', fakeRun);

    const listed = await gh.listIssues({ label: 'forge', state: 'all' });
    assert.equal(listed.length, 2);
    assert.equal(listed[0]!.number, 7);
    assert.equal(listed[1]!.number, 9);

    const external = await resolveExternalDependencies(listed, gh, {
      minSpecChars: 40,
      minAcceptanceCriteria: 2,
    });
    assert.equal(external.get(99), 'CLOSED');

    const created = await gh.createIssue({ title: 'New slice', body: '## Spec\n...', label: 'forge' });
    assert.equal(created.number, 42);
    assert.equal(calls.find((c) => c.args[1] === 'create' && c.args[0] === 'issue')?.stdin, '## Spec\n...');
  });
});
