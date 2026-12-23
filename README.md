# Forge

A minimal, deterministic CLI for delivering software from structured GitHub Issues in parallel git worktrees using coding agents (Claude Code, Codex, Gemini).

- **Zero system prompts / zero `CLAUDE.md` / `AGENTS.md` generation**
- **GitHub Issues as the single source of truth** (with optional root `SPEC.md` for shared architecture)
- **Deterministic anti-fragmentation gates:** strict vertical-slice spec validation + scope-overlap rejection
- **Parallel isolated execution:** dependency-aware, scope-disjoint waves across git worktrees with atomic leases
- **Zero runtime npm dependencies** (~41 kB single-file CLI bundle)

## Prerequisites

- Node.js `>= 22.18`
- `git` and authenticated GitHub CLI (`gh auth login`)
- One of `claude`, `codex`, `gemini` on `PATH` (or a custom `agentCommand` in `forge.json`)

## Quick Start

```bash
# 1. Initialize forge.json (auto-detects base branch and package.json verify scripts)
forge init

# 2. Write a detailed vertical-slice issue spec and create it on GitHub
forge issue create --title "JWT authentication" --file auth-spec.md

# 3. Inspect ready queue & parallel execution plan
forge issue list

# 4. Run conflict-free ready issues in parallel worktrees, verify, and open PRs
forge run
```

## Required GitHub Issue Spec Format

Every Forge issue must contain these Markdown sections (`forge issue create` and `forge run` enforce this deterministically):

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
- **Optional `SPEC.md`:** If a root `SPEC.md` exists in the repo, Forge passes its contents alongside the issue spec to workers automatically.

## CLI Reference

| Command | Purpose |
|---|---|
| `forge init [--force]` | Create `forge.json` |
| `forge issue create --title <t> [--file <p> \| --body <b>] [--allow-overlap]` | Validate spec & scope overlap, create GitHub issue |
| `forge issue validate <file \| #N>` | Validate a spec file or existing issue against schema & open scopes |
| `forge issue list [--ready] [--json]` | Show ready issues, planned parallel batch, and blocked reasons |
| `forge worktree <N>` | Idempotently create isolated worktree & branch `forge/issue-<N>` |
| `forge verify <N>` | Run configured `verify` commands inside issue `#N`'s worktree |
| `forge ship <N>` | Run verify, commit, push, open PR (`Closes #N`), optionally enable auto-merge |
| `forge run [--issue <N>] [--concurrency <k>] [--agent claude\|codex\|gemini] [--dry-run] [--once] [--json]` | Execute conflict-free ready issues in parallel end-to-end |
| `forge clean [--all] [--force]` | Remove clean worktrees & local branches for closed issues (`--force` discards dirty files) |

## Configuration (`forge.json`)

```json
{
  "baseBranch": "main",
  "issueLabel": "forge",
  "agent": "claude",
  "concurrency": 3,
  "verify": ["npm run typecheck", "npm run test"],
  "autoMerge": false,
  "worktreeDir": ".forge/worktrees",
  "timeoutMs": 1800000,
  "minSpecChars": 120,
  "minAcceptanceCriteria": 2
}
```

Optional: set `"agentCommand": ["my-cli", "--prompt", "{prompt}"]` to use a custom coding agent binary.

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
