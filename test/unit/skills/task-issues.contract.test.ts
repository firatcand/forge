import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function read(file: string) {
  return readFileSync(resolve(import.meta.dirname, '../../..', file), 'utf8');
}

test('installed methodology keeps related work on one task', () => {
  const context = read('templates/CONTEXT.template.md');
  assert.match(context, /One issue per task/);
  assert.match(context, /release checklist/);
  assert.match(read('agents/tracker-syncer.md'), /skip creation/);
  const audit = read('skills/audit/SKILL.md');
  assert.match(audit, /Stop at the work-order by default/);
  assert.doesNotMatch(audit, /file one tracker issue per finding/i);
});

test('only task-completing PRs close issues and manual merges get checked', () => {
  for (const skill of ['ship', 'deliver']) {
    const instructions = read('skills/' + skill + '/SKILL.md');
    assert.match(instructions, /Closes #42/);
    assert.match(instructions, /default\s+branch/);
    assert.match(instructions, /partial/);
  }
  assert.match(read('skills/ship/SKILL.md'), /Refs #42/);
  assert.match(read('skills/drive/SKILL.md'), /including after a human merge/);
  const wrap = read('skills/wrap-up/SKILL.md');
  assert.match(wrap, /baseRefName/);
  assert.match(wrap, /verify closure/);
});
