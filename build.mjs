import { build } from 'esbuild'
import { cpSync, mkdirSync, readdirSync } from 'node:fs'

const tests = process.argv.includes('--tests')

if (tests) {
  await build({
    entryPoints: readdirSync('test').filter((f) => f.endsWith('.test.ts')).map((f) => `test/${f}`),
    outdir: 'dist-test',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'warning',
  })
} else {
  const common = { bundle: true, logLevel: 'warning', sourcemap: false }
  await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js', platform: 'node', format: 'cjs', external: ['electron'] })
  await build({ ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload.js', platform: 'node', format: 'cjs', external: ['electron'] })
  await build({
    ...common,
    entryPoints: ['bar', 'launcher', 'switcher', 'settings', 'mock'].map((n) => `src/renderer/${n}.ts`),
    outdir: 'dist/renderer',
    platform: 'browser',
    format: 'iife',
  })
  mkdirSync('dist/renderer', { recursive: true })
  for (const f of readdirSync('src/renderer')) {
    if (f.endsWith('.html') || f.endsWith('.css')) cpSync(`src/renderer/${f}`, `dist/renderer/${f}`)
  }
  cpSync('assets', 'dist/assets', { recursive: true })
}
