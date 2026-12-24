import { calculate, formatNumber } from './calc'
import { parseDuration, parseQuickEvent } from './quickadd'
import type { LauncherResult, WindowInfo } from './types'

export interface AppEntry {
  name: string
  path: string
  icon?: string
}

const SETTINGS: [string, string, string][] = [
  ['Wi-Fi', 'ms-settings:network-wifi', 'wifi wireless network internet'],
  ['Bluetooth', 'ms-settings:bluetooth', 'bluetooth devices headphones'],
  ['Display', 'ms-settings:display', 'display screen resolution scale monitor'],
  ['Night light', 'ms-settings:nightlight', 'night light blue warm'],
  ['Sound', 'ms-settings:sound', 'sound audio volume speakers microphone'],
  ['Notifications', 'ms-settings:notifications', 'notifications focus do not disturb'],
  ['Power & battery', 'ms-settings:powersleep', 'power battery sleep energy'],
  ['Storage', 'ms-settings:storagesense', 'storage disk space'],
  ['Installed apps', 'ms-settings:appsfeatures', 'apps uninstall installed programs'],
  ['Default apps', 'ms-settings:defaultapps', 'default apps browser'],
  ['Personalisation', 'ms-settings:personalization-background', 'wallpaper background personalize personalization theme'],
  ['Windows Update', 'ms-settings:windowsupdate', 'update windows updates'],
  ['Mouse', 'ms-settings:mousetouchpad', 'mouse touchpad cursor'],
  ['Keyboard', 'ms-settings:typing', 'keyboard typing language'],
  ['Date & time', 'ms-settings:dateandtime', 'date time clock timezone'],
  ['Privacy', 'ms-settings:privacy', 'privacy permissions camera location'],
  ['VPN', 'ms-settings:network-vpn', 'vpn network'],
  ['Printers', 'ms-settings:printers', 'printer printers scanner'],
]

const OWN: [string, string, string][] = [
  ['Casement settings', 'own:settings', 'casement settings preferences bar'],
  ['Lock PC', 'own:lock', 'lock screen pc'],
  ['Take a screenshot', 'own:screenshot', 'screenshot snip capture'],
  ['Quit Casement', 'own:quit', 'quit exit casement'],
]

// Scores how well a query matches a name: prefix beats word start beats subsequence.
export function matchScore(query: string, name: string, keywords = ''): number {
  const q = query.toLowerCase().trim()
  const n = name.toLowerCase()
  if (!q) return 0
  if (n === q) return 100
  if (n.startsWith(q)) return 90 - Math.min(n.length - q.length, 20) / 2
  const words = n.split(/[\s\-_.]+/)
  if (words.some((w) => w.startsWith(q))) return 75
  const initials = words.map((w) => w[0]).join('')
  if (q.length >= 2 && initials.startsWith(q)) return 70
  if (n.includes(q)) return 60
  if (keywords && keywords.split(' ').some((k) => k.startsWith(q))) return 55
  let i = 0
  for (const c of n) if (c === q[i]) i++
  return i === q.length ? 30 : 0
}

export function search(query: string, apps: AppEntry[], windows: WindowInfo[], now = new Date()): LauncherResult[] {
  const q = query.trim()
  if (!q) return apps.slice(0, 8).map((a) => ({ id: `app:${a.path}`, kind: 'app', title: a.name, subtitle: 'App', icon: a.icon }))
  const out: (LauncherResult & { score: number })[] = []

  const value = calculate(q.replace(/^=/, ''))
  if (value !== null) out.push({ id: `calc:${value}`, kind: 'calc', title: formatNumber(value), subtitle: `${q} · Enter copies it`, copy: String(value), score: 1000 })

  const timer = /^(timer|focus)\b\s*(.*)$/i.exec(q) ?? /^(.*?)\s*(timer)$/i.exec(q)
  if (timer) {
    const isFocus = timer[1].toLowerCase() === 'focus'
    const spec = /timer$/i.test(q) && !/^timer/i.test(q) ? timer[1] : timer[2]
    const secs = parseDuration(spec || (isFocus ? '25' : ''))
    if (secs) {
      const label = isFocus ? 'Focus' : 'Timer'
      out.push({ id: `timer:${secs}:${label}`, kind: 'command', title: `${label} for ${describe(secs)}`, subtitle: 'Counts down in the pill', score: 950 })
    }
  }

  const todo = /^(todo|to do|task)\s+(.+)$/i.exec(q)
  if (todo) out.push({ id: `todo:${todo[2]}`, kind: 'command', title: `Add to-do: ${todo[2]}`, subtitle: 'Shows in the pill panel', score: 940 })

  for (const a of apps) {
    const s = matchScore(q, a.name)
    if (s > 0) out.push({ id: `app:${a.path}`, kind: 'app', title: a.name, subtitle: 'App', icon: a.icon, score: s + 5 })
  }
  for (const w of windows) {
    const s = Math.max(matchScore(q, w.title), matchScore(q, w.exe))
    if (s >= 55) out.push({ id: `window:${w.hwnd}`, kind: 'window', title: w.title, subtitle: `Open window · ${w.exe}`, icon: w.icon, score: s - 5 })
  }
  for (const [title, uri, kw] of [...SETTINGS, ...OWN]) {
    const s = matchScore(q, title, kw)
    if (s > 0) out.push({ id: uri.startsWith('own:') ? uri : `setting:${uri}`, kind: 'setting', title, subtitle: uri.startsWith('own:') ? 'Casement' : 'Windows settings', score: s })
  }

  const ev = !todo && !timer && value === null ? parseQuickEvent(q, now) : null
  if (ev) {
    const when = new Date(ev.start).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
    out.push({ id: `event:${ev.start}:${ev.title}`, kind: 'command', title: `Add “${ev.title}”, ${when}`, subtitle: 'To your Casement calendar', score: 50 })
  }

  out.sort((a, b) => b.score - a.score)
  const results = out.slice(0, 8).map(({ score: _s, ...r }) => r)
  results.push({ id: `ask:${q}`, kind: 'ask', title: `Ask AI “${q}”`, subtitle: 'Quick chat · Tab', })
  results.push({ id: `web:${q}`, kind: 'web', title: `Search the web for “${q}”`, subtitle: 'Opens your browser', })
  return results
}

export function describe(secs: number): string {
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60
  return [h && `${h} h`, m && `${m} min`, s && `${s} s`].filter(Boolean).join(' ')
}
