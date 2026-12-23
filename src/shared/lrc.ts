import type { LyricLine } from './types'

// Parses LRC synced lyrics ("[01:23.45] words") into timed lines, in seconds.
export function parseLrc(lrc: string): LyricLine[] {
  const out: LyricLine[] = []
  for (const line of lrc.split(/\r?\n/)) {
    const stamps = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)]
    if (!stamps.length) continue
    const text = line.replace(/\[[^\]]*\]/g, '').trim()
    for (const s of stamps) out.push({ time: parseInt(s[1], 10) * 60 + parseFloat(s[2]), text })
  }
  return out.sort((a, b) => a.time - b.time)
}

export function lineAt(lines: LyricLine[], seconds: number): string {
  let text = ''
  for (const l of lines) {
    if (l.time > seconds) break
    text = l.text
  }
  return text
}
