import type { Palette } from './types'

// Picks a dark base and a lively accent from wallpaper pixels (RGBA bytes).
// Buckets colours on a 4-bit grid, then weights each bucket by how common and how saturated it is.

function hsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, s, l]
}

function toHex(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))))
  return '#' + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('')
}

export const fallbackPalette: Palette = { base: '#16181d', accent: '#7aa2ff', text: '#f4f5f7' }

export function extractPalette(rgba: Uint8Array | Uint8ClampedArray): Palette {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>()
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue
    const key = ((rgba[i] >> 4) << 8) | ((rgba[i + 1] >> 4) << 4) | (rgba[i + 2] >> 4)
    const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
    e.n++; e.r += rgba[i]; e.g += rgba[i + 1]; e.b += rgba[i + 2]
    buckets.set(key, e)
  }
  if (buckets.size === 0) return fallbackPalette
  let dominant: [number, number, number] | null = null, domScore = -1
  let accent: [number, number, number] | null = null, accScore = -1
  for (const e of buckets.values()) {
    const [h, s, l] = hsl(e.r / e.n, e.g / e.n, e.b / e.n)
    const d = e.n * (0.35 + s)
    if (d > domScore) { domScore = d; dominant = [h, s, l] }
    const a = e.n * s * s * (1 - Math.abs(l - 0.55) * 1.6)
    if (s > 0.25 && l > 0.25 && l < 0.85 && a > accScore) { accScore = a; accent = [h, s, l] }
  }
  const [dh, ds] = dominant!
  const base = toHex(dh, Math.min(ds, 0.45) * 0.8, 0.09)
  const acc = accent ? toHex(accent[0], Math.max(accent[1], 0.55), Math.min(Math.max(accent[2], 0.58), 0.72)) : toHex(dh, Math.max(ds, 0.5), 0.65)
  return { base, accent: acc, text: '#f6f4f0' }
}
