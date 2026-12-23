import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGitHubClient, type ExecRunner } from '../src/github.ts';

describe('R4: GitHub CLI client (src/github.ts)', () => {
  it('lists, views, creates issues via stdin, manages PRs and auto-merge', async () => {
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
                body: 'spec body',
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
        return {
          stdout: JSON.stringify({
            number: 7,
            title: 'Add auth',
            body: 'spec body',
            state: 'OPEN',
            url: 'https://github.com/o/r/issues/7',
            labels: [{ name: 'forge' }],
          }),
          stderr: '',
        };
      }
      if (args[0] === 'issue' && args[1] === 'create') {
        return { stdout: 'https://github.com/o/r/issues/42\n', stderr: '' };
      }
      if (args[0] === 'pr' && args[1] === 'list') {
        return { stdout: '[]', stderr: '' };
      }
      if (args[0] === 'pr' && args[1] === 'create') {
        return { stdout: 'https://github.com/o/r/pull/99\n', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };

    const gh = createGitHubClient('/repo', fakeRun);

    const listed = await gh.listIssues({ label: 'forge', state: 'open' });
    assert.equal(listed.length, 2);
    assert.equal(listed[0]!.number, 7);
    assert.equal(listed[1]!.number, 9);
    assert.equal(listed[1]!.state, 'CLOSED');

    const viewed = await gh.getIssue(7);
    assert.equal(viewed.title, 'Add auth');

    const created = await gh.createIssue({ title: 'New slice', body: '## Spec\n...', label: 'forge' });
    assert.equal(created.number, 42);
    assert.equal(calls.find((c) => c.args[1] === 'create' && c.args[0] === 'issue')?.stdin, '## Spec\n...');

    assert.equal(await gh.findOpenPr('forge/issue-42'), null);

    const pr = await gh.createPr({
      branch: 'forge/issue-42',
      baseBranch: 'main',
      title: 'New slice (#42)',
      body: 'Closes #42',
    });
    assert.equal(pr.number, 99);

    await gh.enableAutoMerge(99);
    assert.ok(calls.some((c) => c.args.join(' ') === 'pr merge 99 --auto --squash'));
  });
});
