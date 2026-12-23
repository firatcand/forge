import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseAndValidateSpec } from '../src/spec.ts';

const LIMITS = { minSpecChars: 80, minAcceptanceCriteria: 2 };

const VALID_BODY = `
## Spec
Implement stateless JWT authentication middleware covering token issuance, signing key rotation,
verification errors, and route guard integration across API endpoints without persisting sessions.

\`\`\`md
## Fake Heading Inside Code Fence
should not split sections
\`\`\`

## Scope
- \`src/auth/**\`
- ./test/auth/auth.test.ts
- src/config.d/

## Acceptance Criteria
- [ ] Tokens are signed and verified with RS256 keys
- [x] Expired or tampered tokens return HTTP 401

## Depends On
Requires #12 and #4 before landing (#12 mentioned twice).
`;

describe('R2: spec parser & validator (src/spec.ts)', () => {
  it('parses a valid vertical-slice spec deterministically', () => {
    const res = parseAndValidateSpec(VALID_BODY, LIMITS);
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.deepEqual(res.parsed.scope, ['src/auth/**', 'test/auth/auth.test.ts', 'src/config.d/**']);
    assert.equal(res.parsed.acceptanceCriteria.length, 2);
    assert.deepEqual(res.parsed.dependsOn, [4, 12]);
    assert.match(res.parsed.spec, /Fake Heading Inside Code Fence/);
  });

  it('rejects missing sections, brief stubs, and unsafe scope paths', () => {
    const weak = `
## Spec
Add a button.

## Scope
- ../outside.ts
- /etc/passwd

## Acceptance Criteria
- [ ] Button renders
`;
    const res = parseAndValidateSpec(weak, LIMITS);
    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.ok(res.errors.some((e) => e.includes('too brief')));
    assert.ok(res.errors.some((e) => e.includes('..')));
    assert.ok(res.errors.some((e) => e.includes('repo-relative')));
    assert.ok(res.errors.some((e) => e.includes('at least 2 checklist items')));
  });
});
