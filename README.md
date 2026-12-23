# Forge

A minimal, deterministic CLI for GitHub Issue spec validation, multi-wave parallel DAG planning, and local verification — designed to pair with native worktrees (such as T3 Code).

- **Zero system prompts / zero `CLAUDE.md` / `AGENTS.md` generation**
- **GitHub Issues as the single source of truth** (with optional root `SPEC.md` for shared architecture)
- **Deterministic anti-fragmentation gates:** strict vertical-slice spec validation + scope-overlap rejection
- **Multi-wave parallel DAG (`forge issue graph`):** schedules dependency- and scope-disjoint waves so native worktree orchestrators know exactly what can run in parallel
- **Zero runtime npm dependencies** (~27 kB single-file CLI bundle)

## Prerequisites

- Node.js `>= 22.18`
- Authenticated GitHub CLI (`gh auth login`)

## Quick Start

```bash
# 1. Initialize forge.json (auto-detects package.json verify scripts)
forge init

# 2. Create a detailed vertical-slice GitHub issue (validates spec + scope overlap)
forge issue create --title "JWT authentication" --file auth-spec.md

# 3. Inspect ready batch or full multi-wave parallel execution graph
forge issue list --ready --json
forge issue graph

# 4. Inside any native worktree, run configured verification commands
forge verify
```

## Required GitHub Issue Spec Format

Every Forge issue must contain these Markdown sections (`forge issue create` and `forge issue validate` enforce this deterministically):

```markdown
## Spec
Implement stateless JWT authentication middleware covering RS256 token signing, public-key rotation,
signature and expiry verification, and route-level guards across all protected API endpoints with
structured 401 error responses and unit tests.

## Scope
- `src/auth/**`
- `test/auth/**`

## Acceptance Criteria
- [ ] Tokens are signed and verified with RS256
- [ ] Invalid or expired tokens return HTTP 401

## Depends On
#12
```

- **Minimum Spec Structure:** Rejects brief stubs, missing sections, unsafe/absolute scope paths, and issues with fewer than `minAcceptanceCriteria` checklist items.
- **Scope-Overlap Gate:** `forge issue create` compares `## Scope` against open Forge issues. If scopes overlap without an explicit `## Depends On` link, creation is rejected so work is consolidated into larger vertical slices instead of fragmented micro-issues.

## CLI Reference

| Command | Purpose |
|---|---|
| `forge init [--force]` | Create `forge.json` |
| `forge issue create --title <t> [--file <p> \| --body <b>] [--allow-overlap]` | Validate spec & scope overlap, create GitHub issue |
| `forge issue validate <file \| #N>` | Validate a spec file or existing issue against schema & open scopes |
| `forge issue list [--ready] [--json]` | Show ready issues, Wave 1 parallel batch (`*`), and blocked reasons |
| `forge issue graph [--json]` | Show full multi-wave dependency + scope-disjoint execution DAG |
| `forge verify` | Run configured `verify` commands in the current directory / worktree |

## Configuration (`forge.json`)

```json
{
  "issueLabel": "forge",
  "concurrency": 3,
  "verify": ["npm run typecheck", "npm run test"],
  "timeoutMs": 600000,
  "minSpecChars": 120,
  "minAcceptanceCriteria": 2
}
```

## Development & Minimality Proof

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run test:pack
npm run prove:minimal
```

See [MINIMALITY.md](MINIMALITY.md) for the formal irreducibility proof of the codebase.
