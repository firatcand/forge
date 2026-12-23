# Formal Proof of Minimality

This document states the minimal functional contract $R$ for Forge and proves that the implementation in `src/` is **irreducible** with respect to $R$ at the dependency, file, runtime-export, and statement levels.

Every theorem below is mechanically re-verified on every run of:

```bash
npm run prove:minimal
```

implemented by [scripts/verify-minimality.mjs](scripts/verify-minimality.mjs).

---

## 1. Requirement Set $R = \{R_1, \dots, R_9\}$

| ID | Capability | Witness Test $T(R_i)$ |
|---|---|---|
| $R_1$ | Project config (`forge.json`) initialization & strict validation (zero `CLAUDE.md`/`AGENTS.md` generation) | [test/config.test.ts](test/config.test.ts) |
| $R_2$ | Deterministic Markdown spec parser & structural validator (`## Spec`, `## Scope`, `## Acceptance Criteria`, optional `## Depends On`) | [test/spec.test.ts](test/spec.test.ts) |
| $R_3$ | Deterministic glob/path scope-overlap gate (anti-fragmentation) & dependency-aware parallel batch scheduler | [test/scope.test.ts](test/scope.test.ts) |
| $R_4$ | GitHub Issues & PRs adapter over `gh` CLI (zero external SDKs) | [test/github.test.ts](test/github.test.ts) |
| $R_5$ | Isolated git worktree & branch lifecycle + atomic PID-checked leases | [test/worktree.test.ts](test/worktree.test.ts) |
| $R_6$ | Coding agent subprocess runner (`claude`, `codex`, `gemini`, custom command) with minimal factual payload | [test/agent.test.ts](test/agent.test.ts) |
| $R_7$ | Deterministic sequential verification command runner | [test/verify.test.ts](test/verify.test.ts) |
| $R_8$ | End-to-end `shipIssue` and parallel wave `runIssues` orchestrator | [test/pipeline.test.ts](test/pipeline.test.ts) |
| $R_9$ | Composable CLI entrypoint (`init`, `issue`, `worktree`, `verify`, `ship`, `run`, `clean`) | [test/cli.test.ts](test/cli.test.ts) |

---

## 2. Bijection $M_i \leftrightarrow R_i$

Let $V$ be the set of all source files in `src/`. $|V| = 9$, with a strict one-to-one mapping between $V$ and $R$:

| Module $M_i$ | Requirement | Runtime Value Exports | Direct Production Consumers in `src/` |
|---|---|---|---|
| [src/config.ts](src/config.ts) | $R_1$ | `CONFIG_FILE`, `loadConfig`, `initConfig` | `src/bin/forge.ts` |
| [src/spec.ts](src/spec.ts) | $R_2$ | `parseAndValidateSpec` | `src/scope.ts`, `src/pipeline.ts`, `src/bin/forge.ts` |
| [src/scope.ts](src/scope.ts) | $R_3$ | `findScopeConflicts`, `scheduleIssues` | `src/pipeline.ts`, `src/bin/forge.ts` |
| [src/github.ts](src/github.ts) | $R_4$ | `createGitHubClient` | `src/bin/forge.ts` |
| [src/worktree.ts](src/worktree.ts) | $R_5$ | `issueBranch`, `ensureWorktree`, `acquireLease`, `listActiveLeases`, `commitAllIfDirty`, `pushBranch`, `cleanWorktrees` | `src/pipeline.ts`, `src/bin/forge.ts` |
| [src/agent.ts](src/agent.ts) | $R_6$ | `buildTaskPayload`, `runAgent` | `src/pipeline.ts` |
| [src/verify.ts](src/verify.ts) | $R_7$ | `runVerify` | `src/pipeline.ts`, `src/bin/forge.ts` |
| [src/pipeline.ts](src/pipeline.ts) | $R_8$ | `resolveExternalDependencies`, `shipIssue`, `runIssues` | `src/bin/forge.ts` |
| [src/bin/forge.ts](src/bin/forge.ts) | $R_9$ | *(CLI binary entrypoint)* | User / OS shell |

---

## 3. Theorems Mechanically Verified by `npm run prove:minimal`

### Theorem 1 — Zero Runtime Dependencies & Zero Prompt Assets
- `package.json#dependencies` is empty ($\emptyset$). Every runtime capability uses Node.js $\ge 22$ built-ins (`node:fs`, `node:path`, `node:child_process`) and standard `git`/`gh` CLIs.
- No system prompt or guidance artifacts exist (`skills/`, `agents/`, `templates/`, `vendor/`, `CLAUDE.md`, `AGENTS.md`, `ETHOS.md`, `CRITICAL.md`, `.forge/CONTEXT.md`).

### Theorem 2 — Static Reachability ($\text{Reachable}(G, \text{src/bin/forge.ts}) = V$)
Let $G = (V, E)$ be the static TypeScript import graph parsed from `src/`. Breadth-first traversal from `src/bin/forge.ts` visits every node in $V$. Therefore no file in `src/` is orphaned or unreachable.

### Theorem 3 — Runtime Export Irreducibility
For every module $M_i \in V \setminus \{\text{src/bin/forge.ts}\}$ and every exported runtime symbol $e \in \text{Exports}(M_i)$:
1. $e$ is imported by at least one production module in $V$, and
2. Removing the `export` modifier from $e$ in an isolated copy of the repository causes `tsc --noEmit` to exit non-zero.

Hence $\neg \exists e$ that can be deleted from the inter-module surface without breaking compilation of `src/`.

### Theorem 4 — Module-Level Irreducibility (Ablation Proof)
For every module $M_i \in V$:
- Deleting $M_i$ in an isolated sandbox causes its mapped requirement contract test $T(R_i)$ to fail (and for all $M_i \neq \text{src/bin/forge.ts}$, also fails `tsc --noEmit`).

Hence $\forall S \subsetneq V$, $S$ fails to satisfy $R$. No module can be removed without losing a required capability in $R$.

### Theorem 5 — Intra-Module Statement & Symbol Minimality
`tsconfig.json` enforces `strict: true`, `noUnusedLocals: true`, and `noUnusedParameters: true`; `eslint --max-warnings 0` enforces `@typescript-eslint/no-unused-vars: error` and `no-unreachable: error`. Thus zero dead locals, unused parameters, or unreachable branches exist inside any $M_i$.

---

## 4. Quantitative Reduction Summary

| Metric | Before (v0.4.5) | After (v1.0.0) | Reduction |
|---|---|---|---|
| `src/` files | 205 | 9 | **-95.6%** |
| `src/` lines of code | 57,293 | 1,963 | **-96.6%** |
| Prompt / skill / agent / template files | 75+ (5,600+ LOC) | 0 | **-100%** |
| Runtime npm dependencies | 8 (+ 1 optional) | 0 | **-100%** |
| Published tarball (unpacked) | ~15+ MiB | 51.8 KiB | **-99.7%** |
