#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const result = spawnSync(
  'npm',
  ['pack', '--dry-run', '--json', '--cache', join(tmpdir(), 'forge-npm-cache')],
  { encoding: 'utf8' },
);
if (result.status !== 0) {
  console.error('npm pack failed:', result.stderr);
  process.exit(2);
}

const parsed = JSON.parse(result.stdout);
const meta = parsed[0] ?? {};
const files = (meta.files ?? []).map((f) => f.path);
const unpacked = meta.unpackedSize;

const MAX_UNPACKED_BYTES = 256 * 1024; // 256 KiB ceiling (was 20 MiB with tree-sitter!)
if (typeof unpacked !== 'number' || unpacked > MAX_UNPACKED_BYTES) {
  console.error(`npm-pack-gate FAIL — unpacked size ${unpacked} exceeds ${MAX_UNPACKED_BYTES} bytes.`);
  process.exit(1);
}

if (!files.includes('dist/forge.cjs')) {
  console.error('npm-pack-gate FAIL — dist/forge.cjs missing from tarball.');
  process.exit(1);
}

console.log(
  `npm-pack-gate OK — ${files.length} files, ${(unpacked / 1024).toFixed(1)} KiB unpacked (<= 256 KiB).`,
);
