import { build } from 'esbuild'
import { cpSync, mkdirSync, readdirSync } from 'node:fs'

if (process.argv.includes('--tests')) {
  await build({
    entryPoints: readdirSync('test').filter((f) => f.endsWith('.test.ts')).map((f) => `test/${f}`),
    outdir: 'dist-test', bundle: true, platform: 'node', format: 'cjs', logLevel: 'warning',
  })
} else {
  await build({
    entryPoints: ['tauri', 'bar', 'launcher', 'switcher', 'settings', 'chat', 'mock'].map((n) => `src/renderer/${n}.ts`),
    outdir: 'dist/renderer', bundle: true, platform: 'browser', format: 'iife', logLevel: 'warning',
  })
  mkdirSync('dist/renderer', { recursive: true })
  for (const f of readdirSync('src/renderer')) {
    if (f.endsWith('.html') || f.endsWith('.css')) cpSync(`src/renderer/${f}`, `dist/renderer/${f}`)
  }
  cpSync('assets', 'dist/assets', { recursive: true })
}
