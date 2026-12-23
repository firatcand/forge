import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/bin/forge.ts'],
  format: ['cjs'],
  outDir: 'dist',
  target: 'es2022',
  clean: true,
  dts: false,
  shims: true,
});
