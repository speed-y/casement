import type { AppState } from '../shared/types'

export type Channel = 'state' | 'switcher' | 'thumbs' | 'launcher' | 'pointer' | 'pointer-out' | 'filedrop' | 'wallpaper' | 'chat' | 'chat-open'

export interface Bridge {
  invoke<T = unknown>(cmd: string, args?: unknown): Promise<T>
  on(channel: Channel, cb: (data: any) => void): void
}

declare global {
  interface Window { casement: Bridge }
}

export const bridge = (): Bridge => window.casement

export function applyPalette(s: AppState) {
  const r = document.documentElement.style
  r.setProperty('--base', s.palette.base)
  r.setProperty('--accent', s.palette.accent)
  r.setProperty('--text', s.palette.text)
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...children: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v)
    else if (k === 'html') el.innerHTML = v
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
    else el.setAttribute(k, v === true ? '' : String(v))
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c)
  return el
}

export function fmtTime(t: number | Date, h24: boolean, timeZone?: string): string {
  return new Date(t).toLocaleTimeString(h24 ? 'en-GB' : 'en-US', { hour: h24 ? '2-digit' : 'numeric', minute: '2-digit', hour12: !h24, timeZone })
}

export function fmtClock(secs: number): string {
  secs = Math.max(0, Math.ceil(secs))
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60
  return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + ':' + String(s).padStart(2, '0')
}
