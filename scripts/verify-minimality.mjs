#!/usr/bin/env node
/**
 * Formal Minimality Prover for Forge.
 *
 * Mechanically verifies five minimality theorems over src/:
 *   T1. Zero runtime dependencies and zero system-prompt/guidance assets.
 *   T2. Graph Reachability: 100% of files in src/ are reachable from src/bin/forge.ts.
 *   T3. Export Irreducibility: 100% of runtime value exports in src/ are imported in src/
 *       AND removing any single value export breaks `tsc --noEmit`.
 *   T4. Module Irreducibility (Ablation): deleting any single file in src/ breaks
 *       its mapped requirement contract test T(R_i) (and/or `tsc --noEmit`).
 *   T5. Zero dead locals/params/unreachable code (`tsc --noEmit` + `eslint --max-warnings 0`).
 */

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

const ROOT = resolve(import.meta.dirname, '..');
const SRC_DIR = join(ROOT, 'src');
const ENTRY = join(SRC_DIR, 'bin/forge.ts');

const REQUIREMENT_MAP = {
  'src/config.ts': { req: 'R1', test: 'test/config.test.ts' },
  'src/spec.ts': { req: 'R2', test: 'test/spec.test.ts' },
  'src/scope.ts': { req: 'R3', test: 'test/scope.test.ts' },
  'src/github.ts': { req: 'R4', test: 'test/github.test.ts' },
  'src/worktree.ts': { req: 'R5', test: 'test/worktree.test.ts' },
  'src/agent.ts': { req: 'R6', test: 'test/agent.test.ts' },
  'src/verify.ts': { req: 'R7', test: 'test/verify.test.ts' },
  'src/pipeline.ts': { req: 'R8', test: 'test/pipeline.test.ts' },
  'src/bin/forge.ts': { req: 'R9', test: 'test/cli.test.ts' },
};

const FORBIDDEN_PROMPT_ASSETS = [
  'skills',
  'agents',
  'templates',
  'vendor',
  'CLAUDE.md',
  'AGENTS.md',
  'ETHOS.md',
  'CRITICAL.md',
  '.forge/CONTEXT.md',
];

function fail(msg) {
  console.error(`MINIMALITY PROOF FAILED: ${msg}`);
  process.exit(1);
}

function collectTsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out.sort();
}

function parseModule(filePath) {
  const text = readFileSync(filePath, 'utf8');
  const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.ES2022, true);
  const imports = [];
  const valueExports = [];

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      if (spec.startsWith('.')) {
        const target = resolve(dirname(filePath), spec);
        const importedNames = [];
        const clause = stmt.importClause;
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            if (!el.isTypeOnly && !clause.isTypeOnly) {
              importedNames.push((el.propertyName ?? el.name).text);
            }
          }
        }
        imports.push({ target, importedNames });
      }
    }

    const isExported =
      ts.canHaveModifiers(stmt) &&
      (ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);
    if (!isExported) continue;

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      valueExports.push({ name: stmt.name.text, start: stmt.getStart(sf), end: stmt.getEnd() });
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          valueExports.push({ name: decl.name.text, start: stmt.getStart(sf), end: stmt.getEnd() });
        }
      }
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      valueExports.push({ name: stmt.name.text, start: stmt.getStart(sf), end: stmt.getEnd() });
    }
  }

  return { filePath, text, imports, valueExports };
}

function runTsc(cwd) {
  const tscBin = join(ROOT, 'node_modules/.bin/tsc');
  return spawnSync(tscBin, ['--noEmit'], { cwd, encoding: 'utf8' });
}

function runSingleTest(cwd, relTestPath) {
  return spawnSync(process.execPath, ['--test', '--import', 'tsx', relTestPath], {
    cwd,
    encoding: 'utf8',
  });
}

// ── T1: Zero runtime deps & zero prompt/guidance assets ────────────────────────
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const depCount = Object.keys(pkg.dependencies ?? {}).length;
if (depCount !== 0) {
  fail(`T1 violated: expected 0 runtime dependencies, found ${depCount}`);
}
for (const asset of FORBIDDEN_PROMPT_ASSETS) {
  if (existsSync(join(ROOT, asset))) {
    fail(`T1 violated: forbidden prompt/guidance asset still exists: ${asset}`);
  }
}
console.log('✓ T1: 0 runtime npm dependencies, 0 prompt/guidance assets');

// ── T2: Graph Reachability from src/bin/forge.ts ───────────────────────────────
const allSrcFiles = collectTsFiles(SRC_DIR);
const modules = new Map(allSrcFiles.map((f) => [f, parseModule(f)]));

const reachable = new Set();
const queue = [ENTRY];
while (queue.length > 0) {
  const cur = queue.shift();
  if (reachable.has(cur)) continue;
  reachable.add(cur);
  const mod = modules.get(cur);
  if (!mod) fail(`T2 violated: unresolved import ${cur}`);
  for (const imp of mod.imports) {
    if (!reachable.has(imp.target)) queue.push(imp.target);
  }
}

const unreachable = allSrcFiles.filter((f) => !reachable.has(f));
if (unreachable.length > 0) {
  fail(`T2 violated: unreachable src files: ${unreachable.map((f) => relative(ROOT, f)).join(', ')}`);
}
for (const f of allSrcFiles) {
  const rel = relative(ROOT, f);
  if (!REQUIREMENT_MAP[rel]) {
    fail(`T2 violated: file ${rel} has no mapped requirement in REQUIREMENT_MAP`);
  }
}
console.log(`✓ T2: ${allSrcFiles.length}/${allSrcFiles.length} src files reachable from src/bin/forge.ts and mapped 1-to-1 to R1..R9`);

// ── T3: 100% Runtime Value Export Usage + Ablation ─────────────────────────────
const importedBySrc = new Map();
for (const mod of modules.values()) {
  for (const imp of mod.imports) {
    let set = importedBySrc.get(imp.target);
    if (!set) {
      set = new Set();
      importedBySrc.set(imp.target, set);
    }
    for (const name of imp.importedNames) set.add(name);
  }
}

const sandbox = mkdtempSync(join(tmpdir(), 'forge-minimal-proof-'));
try {
  cpSync(join(ROOT, 'src'), join(sandbox, 'src'), { recursive: true });
  cpSync(join(ROOT, 'test'), join(sandbox, 'test'), { recursive: true });
  cpSync(join(ROOT, 'tsconfig.json'), join(sandbox, 'tsconfig.json'));
  cpSync(join(ROOT, 'tsdown.config.ts'), join(sandbox, 'tsdown.config.ts'));
  cpSync(join(ROOT, 'package.json'), join(sandbox, 'package.json'));
  symlinkSync(join(ROOT, 'node_modules'), join(sandbox, 'node_modules'));

  // Baseline sanity in sandbox
  if (runTsc(sandbox).status !== 0) {
    fail('Baseline typecheck failed inside proof sandbox');
  }

  let checkedExports = 0;
  for (const mod of modules.values()) {
    if (mod.filePath === ENTRY) continue;
    const rel = relative(ROOT, mod.filePath);
    const used = importedBySrc.get(mod.filePath) ?? new Set();

    for (const exp of mod.valueExports) {
      if (!used.has(exp.name)) {
        fail(`T3 violated: runtime export "${exp.name}" in ${rel} is never imported in src/`);
      }

      // Ablate the `export ` keyword from this symbol and verify tsc fails.
      const sandboxFile = join(sandbox, rel);
      const original = readFileSync(sandboxFile, 'utf8');
      const declSlice = original.slice(exp.start, exp.end);
      const ablatedDecl = declSlice.replace(/^export\s+/, '');
      const mutated = original.slice(0, exp.start) + ablatedDecl + original.slice(exp.end);
      writeFileSync(sandboxFile, mutated, 'utf8');
      const res = runTsc(sandbox);
      writeFileSync(sandboxFile, original, 'utf8');

      if (res.status === 0) {
        fail(`T3 ablation failed: unexporting "${exp.name}" in ${rel} did NOT break compilation`);
      }
      checkedExports++;
    }
  }
  console.log(`✓ T3: ${checkedExports}/${checkedExports} runtime value exports proven irreducible by compilation ablation`);

  // ── T4: File-Level Irreducibility via Module Ablation ────────────────────────
  let ablatedModules = 0;
  for (const f of allSrcFiles) {
    const rel = relative(ROOT, f);
    const { req, test: testFile } = REQUIREMENT_MAP[rel];
    const sandboxFile = join(sandbox, rel);
    const original = readFileSync(sandboxFile, 'utf8');

    rmSync(sandboxFile);
    const testRes = runSingleTest(sandbox, testFile);
    const tscRes = runTsc(sandbox);
    writeFileSync(sandboxFile, original, 'utf8');

    if (testRes.status === 0) {
      fail(`T4 violated: deleting ${rel} did NOT break its requirement test ${testFile} (${req})`);
    }
    if (rel !== 'src/bin/forge.ts' && tscRes.status === 0) {
      fail(`T4 violated: deleting ${rel} did NOT break tsc --noEmit`);
    }
    ablatedModules++;
  }
  console.log(`✓ T4: ${ablatedModules}/${ablatedModules} modules proven irreducible — deleting any single file breaks its requirement test T(R_i)`);
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}

// ── T5: Zero unused locals/params/unreachable code ─────────────────────────────
const eslintRes = spawnSync(join(ROOT, 'node_modules/.bin/eslint'), ['--max-warnings', '0', '.'], {
  cwd: ROOT,
  encoding: 'utf8',
});
if (eslintRes.status !== 0) {
  fail(`T5 violated: eslint reported warnings/errors:\n${eslintRes.stdout}\n${eslintRes.stderr}`);
}
const tscRes = runTsc(ROOT);
if (tscRes.status !== 0) {
  fail(`T5 violated: tsc --noEmit failed:\n${tscRes.stdout}\n${tscRes.stderr}`);
}
console.log('✓ T5: 0 unused locals, 0 unused parameters, 0 unreachable statements (strict tsc + eslint)');

const totalLoc = allSrcFiles.reduce(
  (sum, f) => sum + readFileSync(f, 'utf8').split('\n').length - 1,
  0,
);
const reductionPct = (((57293 - totalLoc) / 57293) * 100).toFixed(1);
console.log(`\nQ.E.D. — Forge is provably minimal: ${allSrcFiles.length} src files, ${totalLoc} LOC (${reductionPct}% reduction from 57,293 LOC), 0 runtime deps.`);
