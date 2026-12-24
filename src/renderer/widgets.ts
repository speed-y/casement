// The widget library. Each widget is a small island in the bar: an icon, a figure and an optional
// detail list that opens when you rest on it. Widgets that read an online service do it through
// Casement's Rust side (httpGet), and a key typed in settings is only ever referred to as
// {secret:<widget>.<option>}, so it never reaches the page.
import type { AppState } from '../shared/types'

export type Category = 'Bar' | 'System' | 'Time' | 'Weather' | 'Money' | 'Developer' | 'News' | 'Productivity' | 'Services' | 'AI' | 'Custom'

export interface Option { key: string; label: string; placeholder?: string; secret?: boolean }
export interface View { icon: string; text: string; sub?: string; meter?: number }
export interface Line { left: string; right?: string }

export interface Ctx {
  s: AppState
  cfg: Record<string, string>
  id: string
  get(url: string, headers?: Record<string, string>): Promise<any>
  text(url: string, headers?: Record<string, string>): Promise<string>
  ping(host: string): Promise<number | null>
  /** Runs one of Casement's Windows actions (see winAction in main.rs). */
  act(what: string, args?: Record<string, unknown>): void
  /** Calls one of Casement's commands and returns its answer. */
  call<T = any>(cmd: string, args?: Record<string, unknown>): Promise<T>
}

export interface Widget {
  id: string
  name: string
  category: Category
  about: string
  options?: Option[]
  /** Seconds between loads, for widgets that fetch. */
  every?: number
  load?: (c: Ctx) => Promise<any> | null
  view?: (c: Ctx, data: any) => View | null
  detail?: (c: Ctx, data: any) => Line[]
  /** What a click on the island does; a right-click runs menu. */
  click?: (c: Ctx) => void
  menu?: (c: Ctx) => void
}

// ---------- Formatting ----------

const n0 = (v: number) => Math.round(v).toLocaleString('en-US')
export function compact(v: number): string {
  if (!Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e9) return (v / 1e9).toFixed(1).replace(/\.0$/, '') + 'B'
  if (a >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'
  if (a >= 1e4) return (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'k'
  return n0(v)
}
export function rate(bytes: number): string {
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + ' MB/s'
  if (bytes >= 1e3) return Math.round(bytes / 1e3) + ' KB/s'
  return Math.round(bytes) + ' B/s'
}
export function money(v: number, currency = 'USD'): string {
  try { return v.toLocaleString('en-US', { style: 'currency', currency, maximumFractionDigits: v < 10 ? 2 : 0 }) } catch { return v.toFixed(2) }
}
const pct = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`
const hm = (iso: string) => (iso ? iso.slice(11, 16) : '—')
const dur = (secs: number) => { const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60); return h ? `${h} h ${m} min` : `${m} min` }
const todayIso = () => new Date().toISOString().slice(0, 10)
const startOfDay = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d }
export const pick = (o: any, path: string) => path.split('.').filter(Boolean).reduce((v, k) => (v == null ? v : v[k]), o)

function daysUntil(date: string): number | null {
  const t = new Date(date + 'T00:00').getTime()
  return Number.isNaN(t) ? null : Math.ceil((t - startOfDay().getTime()) / 86400000)
}

// Moon phase from the mean synodic month, counted from a known new moon (6 Jan 2000, 18:14 UTC).
export function moonPhase(t = Date.now()): { name: string; fraction: number } {
  const days = (t - Date.UTC(2000, 0, 6, 18, 14)) / 86400000
  const f = (((days % 29.530588853) + 29.530588853) % 29.530588853) / 29.530588853
  const names = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent']
  return { name: names[Math.round(f * 8) % 8], fraction: f }
}

export function isoWeek(d = new Date()): number {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7))
  return Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7)
}

const aqiWord = (v: number) => (v <= 20 ? 'Good' : v <= 40 ? 'Fair' : v <= 60 ? 'Moderate' : v <= 80 ? 'Poor' : v <= 100 ? 'Very poor' : 'Extreme')
const compass = (deg: number) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8]

// A stopwatch and a break reminder keep their time here, in the bar page.
const stopwatch = { start: 0, total: 0 }
const breaks = { since: Date.now() }
const clockText = (ms: number) => { const t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60; return `${h ? h + ':' : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s).padStart(2, '0')}` }
const size = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`

// ---------- The widgets ----------

const w = (def: Widget) => def

const weather = (name: string, id: string, about: string, view: (x: NonNullable<AppState['weather']>) => View | null): Widget =>
  w({ id, name, category: 'Weather', about: `${about} Uses your town from settings.`, view: ({ s }) => (s.weather ? view(s.weather) : { icon: 'cloudsun', text: 'Set town' }) })

const stooq = (id: string, name: string, symbol: string, about: string): Widget => w({
  id, name, category: 'Money', about, every: 600,
  options: symbol ? undefined : [{ key: 'symbol', label: 'Stooq symbol', placeholder: 'aapl.us' }],
  load: async (c) => {
    const sym = symbol || c.cfg.symbol || 'aapl.us'
    const csv = await c.text(`https://stooq.com/q/l/?s=${encodeURIComponent(sym)}&f=sd2t2ohlc&h&e=csv`)
    const [, row] = csv.trim().split(/\r?\n/)
    const [s, , , open, , , close] = row.split(',')
    return { symbol: s, open: +open, close: +close }
  },
  view: (_, d) => d && Number.isFinite(d.close) ? { icon: 'chart', text: compact(d.close), sub: `${d.symbol.replace(/\.US$/i, '')} ${pct(((d.close - d.open) / d.open) * 100)}` } : null,
})

const coin = (id: string, name: string, fixed?: string): Widget => w({
  id, name, category: 'Money', about: `Price from CoinGecko, in your chosen currency.`, every: 300,
  options: [...(fixed ? [] : [{ key: 'coin', label: 'CoinGecko coin id', placeholder: 'solana' }]), { key: 'currency', label: 'Currency', placeholder: 'usd' }],
  load: async (c) => {
    const coinId = fixed || c.cfg.coin || 'solana'
    const cur = (c.cfg.currency || 'usd').toLowerCase()
    const r = await c.get(`https://api.coingecko.com/api/v3/simple/price?ids=${coinId}&vs_currencies=${cur}&include_24hr_change=true`)
    return { price: r[coinId]?.[cur], change: r[coinId]?.[`${cur}_24h_change`], cur, coinId }
  },
  view: (_, d) => d?.price != null ? { icon: 'coin', text: money(d.price, d.cur.toUpperCase()), sub: pct(d.change ?? 0) } : null,
})

const custom = (n: number): Widget => w({
  id: `custom${n}`, name: `Custom JSON ${n}`, category: 'Custom', every: 300,
  about: 'Shows one figure from any web address that returns JSON. The key, if any, is sent as a header and stays encrypted on this PC.',
  options: [
    { key: 'url', label: 'Address', placeholder: 'https://api.example.com/stats' },
    { key: 'path', label: 'Field path', placeholder: 'data.visitors' },
    { key: 'label', label: 'Label', placeholder: 'Visitors' },
    { key: 'header', label: 'Header name for the key', placeholder: 'Authorization' },
    { key: 'key', label: 'Header value', placeholder: 'Bearer …', secret: true },
    { key: 'every', label: 'Refresh every (minutes)', placeholder: '5' },
  ],
  load: async (c) => {
    if (!c.cfg.url) return null
    const headers = c.cfg.header ? { [c.cfg.header]: `{secret:${c.id}.key}` } : undefined
    return pick(await c.get(c.cfg.url, headers), c.cfg.path || '')
  },
  view: (c, d) => ({ icon: 'bolt', text: d == null ? 'Set up' : typeof d === 'number' ? compact(d) : String(d).slice(0, 28), sub: c.cfg.label }),
})

// AI usage. Claude Code and Codex log plan usage on this PC, so those two need no key; the
// spend widgets read the providers' billing APIs with an admin key, which stays encrypted here.
const until = (t: number | null | undefined) => { if (!t) return ''; const m = Math.max(0, Math.round((t - Date.now()) / 60000)); return m >= 1440 ? `${Math.round(m / 1440)} d` : m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min` }
const limitName = (mins: number | null) => (!mins ? 'Limit' : mins >= 10080 ? 'Weekly' : mins >= 1440 ? `${Math.round(mins / 1440)}-day` : `${Math.round(mins / 60)}-hour`)
// A logged limit whose window has since ended no longer says anything.
const live = (l: any) => (l && (!l.resetsAt || l.resetsAt > Date.now()) ? l : null)
const monthStart = () => { const d = startOfDay(); d.setDate(1); return d }
const daysThisMonth = () => new Date().getDate()

const aiWidgets: Widget[] = [
  w({ id: 'claudecode', name: 'Claude Code session', category: 'AI', every: 60,
    about: 'Tokens Claude Code has used in the current five-hour window, and when it resets. Read from Claude Code\'s own logs on this PC; no key needed.',
    load: (c) => c.call('aiUsage', { tool: 'claude' }),
    view: (_, d) => (!d ? { icon: 'sparkle', text: 'No Claude Code' } : d.resetsAt ? { icon: 'sparkle', text: compact(d.block), sub: until(d.resetsAt) } : { icon: 'sparkle', text: 'Idle', sub: `${compact(d.today)} today` }),
    detail: (_, d) => (!d ? [{ left: 'Claude Code has not run on this PC' }] : [
      { left: 'This window', right: d.resetsAt ? `${compact(d.block)} tokens` : 'No session' },
      { left: 'Resets in', right: d.resetsAt ? until(d.resetsAt) : '—' },
      { left: 'Today', right: `${compact(d.today)} tokens` },
    ]) }),
  w({ id: 'codex', name: 'Codex usage', category: 'AI', every: 60,
    about: 'How much of your ChatGPT plan\'s Codex limits you have used, as Codex last logged it on this PC; no key needed.',
    load: (c) => c.call('aiUsage', { tool: 'codex' }),
    view: (_, d) => {
      if (!d) return { icon: 'sparkle', text: 'No Codex' }
      const p = live(d.primary)
      return p ? { icon: 'sparkle', text: `${Math.round(p.percent)}%`, sub: until(p.resetsAt), meter: p.percent / 100 } : { icon: 'sparkle', text: 'Codex', sub: d.primary ? 'reset' : 'no limits' }
    },
    detail: (_, d) => {
      if (!d) return [{ left: 'Codex has not run on this PC' }]
      const limits = [d.primary, d.secondary].filter(Boolean)
      if (!limits.length) return [{ left: 'Codex has not logged any plan limits yet' }]
      return limits.map((l: any) => ({ left: limitName(l.minutes), right: live(l) ? `${Math.round(l.percent)}% · resets ${until(l.resetsAt)}` : 'Reset since last use' }))
    } }),
  w({ id: 'openaispend', name: 'OpenAI API spend', category: 'AI', every: 900,
    about: 'What your OpenAI organisation has spent on the API this month. Needs an admin key (platform.openai.com → Settings → Admin keys).',
    options: [{ key: 'key', label: 'Admin key', secret: true }],
    load: (c) => c.cfg.key ? c.get(`https://api.openai.com/v1/organization/costs?start_time=${Math.floor(monthStart().getTime() / 1000)}&bucket_width=1d&limit=31`, { Authorization: `Bearer {secret:${c.id}.key}` }) : null,
    view: (_, d) => { if (!d?.data) return { icon: 'sparkle', text: 'Add key' }; const days = d.data.map((b: any) => (b.results ?? []).reduce((a: number, r: any) => a + Number(r.amount?.value ?? 0), 0)); return { icon: 'sparkle', text: money(days.reduce((a: number, v: number) => a + v, 0)), sub: `today ${money(days.at(-1) ?? 0)}` } } }),
  w({ id: 'anthropicspend', name: 'Claude API spend', category: 'AI', every: 900,
    about: 'What your Anthropic organisation has spent on the API this month. Needs an admin key (console.anthropic.com → Settings → Admin keys).',
    options: [{ key: 'key', label: 'Admin key', secret: true }],
    load: (c) => c.cfg.key ? c.get(`https://api.anthropic.com/v1/organizations/cost_report?starting_at=${monthStart().toISOString()}&bucket_width=1d&limit=31`, { 'x-api-key': `{secret:${c.id}.key}`, 'anthropic-version': '2023-06-01' }) : null,
    // Amounts come in cents, as decimal strings.
    view: (_, d) => { if (!d?.data) return { icon: 'sparkle', text: 'Add key' }; const days = d.data.map((b: any) => (b.results ?? []).reduce((a: number, r: any) => a + Number(r.amount ?? 0) / 100, 0)); return { icon: 'sparkle', text: money(days.reduce((a: number, v: number) => a + v, 0)), sub: `${daysThisMonth()} days` } } }),
  w({ id: 'grokcredits', name: 'Grok API credits', category: 'AI', every: 900,
    about: 'Prepaid credit left on your xAI team. Needs a management key and your team ID (console.x.ai → Settings).',
    options: [{ key: 'team', label: 'Team ID', placeholder: 'from console.x.ai' }, { key: 'key', label: 'Management key', secret: true }],
    load: (c) => c.cfg.key && c.cfg.team ? c.get(`https://management-api.x.ai/v1/billing/teams/${encodeURIComponent(c.cfg.team)}/prepaid/balance`, { Authorization: `Bearer {secret:${c.id}.key}` }) : null,
    // xAI counts credit bought as negative cents.
    view: (_, d) => (d?.total ? { icon: 'sparkle', text: money(Math.abs(Number(d.total.val ?? 0)) / 100), sub: 'credit' } : { icon: 'sparkle', text: 'Add key' }) }),
]

const gh = (c: Ctx) => (c.cfg.token ? { Authorization: `Bearer {secret:${c.id}.token}` } : undefined)

export const WIDGETS: Widget[] = [
  // Built into the bar; drawn by bar.ts.
  w({ id: 'apps', name: 'Open apps', category: 'Bar', about: 'Your open windows, and the search button.' }),
  w({ id: 'system', name: 'Processor', category: 'Bar', about: 'Processor use, with its last minute.' }),
  w({ id: 'memory', name: 'Memory', category: 'Bar', about: 'Memory in use.' }),
  w({ id: 'battery', name: 'Battery', category: 'Bar', about: 'Charge, on PCs with a battery.' }),
  w({ id: 'clock', name: 'Date and time', category: 'Bar', about: 'Rest on it for the week.' }),
  w({ id: 'weather', name: 'Weather', category: 'Bar', about: 'Now, and the next six days.' }),
  w({ id: 'quick', name: 'Quick controls', category: 'Bar', about: 'Volume, Wi-Fi, Bluetooth, night light, screenshot and lock.' }),
  w({ id: 'worldclock', name: 'World clock', category: 'Bar', about: 'The time in another city.' }),
  w({ id: 'launcher', name: 'Search button', category: 'Bar', about: 'Opens the launcher.' }),

  // System
  w({ id: 'disk', name: 'Disk space', category: 'System', about: 'How full your system drive is; rest on it for every drive.',
    view: ({ s }) => { const d = s.system.disks?.[0]; return d ? { icon: 'disk', text: `${d.name} ${Math.round((d.usedGb / d.totalGb) * 100)}%`, sub: `${d.totalGb - d.usedGb} GB free`, meter: (d.usedGb / d.totalGb) * 100 } : null },
    detail: ({ s }) => (s.system.disks ?? []).map((d) => ({ left: d.name, right: `${d.usedGb} of ${d.totalGb} GB` })) }),
  w({ id: 'network', name: 'Network speed', category: 'System', about: 'Download and upload right now.',
    view: ({ s }) => ({ icon: 'net', text: `↓ ${rate(s.system.netDown ?? 0)}`, sub: `↑ ${rate(s.system.netUp ?? 0)}` }) }),
  w({ id: 'uptime', name: 'Uptime', category: 'System', about: 'Time since Windows started.', view: ({ s }) => ({ icon: 'timer', text: dur(s.system.uptime ?? 0), sub: 'up' }) }),
  w({ id: 'processes', name: 'Processes', category: 'System', about: 'How many programs are running.', view: ({ s }) => ({ icon: 'cpu', text: String(s.system.processes ?? 0), sub: 'processes' }) }),
  w({ id: 'ping', name: 'Latency', category: 'System', about: 'How long a connection to a server takes.', every: 30,
    options: [{ key: 'host', label: 'Server', placeholder: 'one.one.one.one' }],
    load: (c) => c.ping(c.cfg.host || 'one.one.one.one'),
    view: (c, ms) => ({ icon: 'net', text: ms == null ? 'Offline' : `${ms} ms`, sub: (c.cfg.host || 'one.one.one.one').split('.')[0] }) }),

  w({ id: 'gpu', name: 'Graphics', category: 'System', about: 'How busy the graphics card is.',
    view: ({ s }) => s.extra.gpu == null ? null : { icon: 'chart', text: `${s.extra.gpu}%`, sub: 'GPU', meter: s.extra.gpu } }),
  w({ id: 'temperature', name: 'Temperature', category: 'System', about: 'The warmest temperature sensor Windows reports. Many desktop boards report none.',
    view: ({ s }) => ({ icon: 'gauge', text: s.extra.temp == null ? '—' : `${s.extra.temp}°C`, sub: s.extra.temp == null ? 'no sensor' : undefined }) }),
  w({ id: 'topcpu', name: 'Top processor apps', category: 'System', about: 'The app using the most processor; rest on it for the top five.',
    view: ({ s }) => { const t = s.extra.topCpu?.[0]; return t ? { icon: 'cpu', text: t.name, sub: `${Math.round(t.value)}%` } : null },
    detail: ({ s }) => (s.extra.topCpu ?? []).map((t) => ({ left: t.name, right: `${t.value}%` })) }),
  w({ id: 'topmem', name: 'Top memory apps', category: 'System', about: 'The app using the most memory; rest on it for the top five.',
    view: ({ s }) => { const t = s.extra.topMem?.[0]; return t ? { icon: 'memory', text: t.name, sub: `${Math.round(t.value)} MB` } : null },
    detail: ({ s }) => (s.extra.topMem ?? []).map((t) => ({ left: t.name, right: `${Math.round(t.value)} MB` })) }),
  w({ id: 'connection', name: 'Connection', category: 'System', about: 'The network you are on; rest on it for the details.',
    view: ({ s }) => { const c = s.extra.connection; return c ? { icon: c.kind === 'Wi-Fi' ? 'wifi' : 'net', text: c.ssid || c.kind } : { icon: 'net', text: 'Offline' } },
    detail: ({ s }) => { const c = s.extra.connection; return c ? [{ left: 'Adapter', right: c.adapter }, { left: 'Address', right: c.ip }, { left: 'Speed', right: `${c.mbps} Mb/s` }] : [] } }),
  w({ id: 'ipaddress', name: 'Internet address', category: 'System', about: 'Your address on the local network and on the internet.', every: 600,
    load: (c) => c.text('https://api.ipify.org'),
    view: ({ s }, pub) => ({ icon: 'globe', text: s.extra.connection?.ip || '—', sub: pub ? undefined : 'local' }),
    detail: ({ s }, pub) => [{ left: 'Local', right: s.extra.connection?.ip || '—' }, { left: 'Internet', right: pub || '—' }] }),
  w({ id: 'keyboard', name: 'Keyboard layout', category: 'System', about: 'The input language in use. Click to switch to the next one.',
    view: ({ s }) => ({ icon: 'key', text: s.extra.keyboard?.short || '—' }), click: (c) => c.act('keyboard') }),
  w({ id: 'keepawake', name: 'Keep awake', category: 'System', about: 'Click to stop Windows sleeping or turning the screen off, and again to let it.',
    view: ({ s }) => ({ icon: 'eye', text: s.extra.keepAwake ? 'Awake' : 'Sleep allowed' }), click: (c) => c.act('keepAwake') }),
  w({ id: 'theme', name: 'Light or dark', category: 'System', about: 'Click to switch Windows and your apps between light and dark.',
    view: ({ s }) => ({ icon: s.extra.dark ? 'moon' : 'sun', text: s.extra.dark ? 'Dark' : 'Light' }), click: (c) => c.act('dark') }),
  w({ id: 'brightness', name: 'Brightness', category: 'System', about: 'Your main screen\'s brightness, for screens that allow it (DDC/CI). Change it in quick controls.',
    view: ({ s }) => s.extra.brightness == null ? { icon: 'sun', text: '—', sub: 'not adjustable' } : { icon: 'sun', text: `${s.extra.brightness}%`, meter: s.extra.brightness } }),
  w({ id: 'microphone', name: 'Microphone', category: 'System', about: 'Click to mute or unmute your microphone.',
    view: ({ s }) => s.extra.micMuted == null ? { icon: 'mute', text: 'No mic' } : { icon: s.extra.micMuted ? 'mute' : 'volume', text: s.extra.micMuted ? 'Mic off' : 'Mic on' }, click: (c) => c.act('mic') }),
  w({ id: 'devicebatteries', name: 'Device batteries', category: 'System', about: 'Battery levels of connected devices such as Bluetooth headphones and mice.',
    view: ({ s }) => { const d = [...(s.extra.devices ?? [])].sort((a, b) => a.level - b.level)[0]; return d ? { icon: 'bluetooth', text: `${d.level}%`, sub: d.name, meter: d.level } : { icon: 'bluetooth', text: 'No devices' } },
    detail: ({ s }) => (s.extra.devices ?? []).map((d) => ({ left: d.name, right: `${d.level}%` })) }),
  w({ id: 'showdesktop', name: 'Show desktop', category: 'System', about: 'Click to show the desktop, and again to bring your windows back.',
    view: () => ({ icon: 'window', text: 'Desktop' }), click: (c) => c.act('desktop') }),
  w({ id: 'osk', name: 'On-screen keyboard', category: 'System', about: 'Click to open Windows\' on-screen keyboard.',
    view: () => ({ icon: 'key', text: 'Keyboard' }), click: (c) => c.act('osk') }),
  w({ id: 'recyclebin', name: 'Recycle Bin', category: 'System', about: 'What is in the Recycle Bin. Click to open it.',
    view: ({ s }) => { const r = s.extra.recycle; return r ? { icon: 'box', text: r.items ? `${r.items} items` : 'Empty', sub: r.items ? size(r.bytes) : undefined } : null }, click: (c) => c.act('recycle') }),
  w({ id: 'recent', name: 'Recently opened', category: 'Productivity', about: 'The files you opened last; rest on it for more.',
    view: ({ s }) => { const f = s.extra.recent?.[0]; return f ? { icon: 'file', text: f.length > 22 ? f.slice(0, 21) + '…' : f } : null },
    detail: ({ s }) => (s.extra.recent ?? []).map((f) => ({ left: f })) }),
  w({ id: 'screentime', name: 'Screen time', category: 'Productivity', about: 'How long you have used the PC today, by app. Time away (two minutes without input) is not counted.',
    view: ({ s }) => ({ icon: 'eye', text: dur(s.extra.screenTime?.total ?? 0), sub: 'today' }),
    detail: ({ s }) => (s.extra.screenTime?.apps ?? []).map((a) => ({ left: a.name, right: dur(a.secs) })) }),
  w({ id: 'stopwatch', name: 'Stopwatch', category: 'Productivity', about: 'Click to start or pause; right-click to reset.',
    view: () => ({ icon: 'timer', text: clockText(stopwatch.total + (stopwatch.start ? Date.now() - stopwatch.start : 0)), sub: stopwatch.start ? undefined : 'paused' }),
    click: () => { if (stopwatch.start) { stopwatch.total += Date.now() - stopwatch.start; stopwatch.start = 0 } else stopwatch.start = Date.now() },
    menu: () => { stopwatch.start = 0; stopwatch.total = 0 } }),
  w({ id: 'breaks', name: 'Breaks', category: 'Productivity', about: 'Reminds you to get up every so often. Click when you have had your break.',
    options: [{ key: 'minutes', label: 'Every (minutes)', placeholder: '50' }],
    view: (c) => { const left = (Number(c.cfg.minutes) || 50) * 60000 - (Date.now() - breaks.since); return left > 0 ? { icon: 'timer', text: `${Math.ceil(left / 60000)} min`, sub: 'to a break' } : { icon: 'alert', text: 'Take a break' } },
    click: () => { breaks.since = Date.now() } }),

  // Time
  w({ id: 'monthprogress', name: 'Month progress', category: 'Time', about: 'How much of this month has gone.', view: () => { const d = new Date(), a = new Date(d.getFullYear(), d.getMonth(), 1).getTime(), b = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(); const p = ((Date.now() - a) / (b - a)) * 100; return { icon: 'calendar', text: `${Math.floor(p)}%`, sub: d.toLocaleDateString('en-GB', { month: 'long' }), meter: p } } }),
  w({ id: 'sevenday', name: 'Seven-day strip', category: 'Time', about: 'This week at a glance; rest on it for each day\'s events.',
    view: () => { const d = new Date(); return { icon: 'calendar', text: `Week ${isoWeek(d)}`, sub: d.toLocaleDateString('en-GB', { weekday: 'short' }) } },
    detail: ({ s }) => Array.from({ length: 7 }, (_, i) => { const d = startOfDay(); d.setDate(d.getDate() + i); const e = d.getTime(); const n = s.events.filter((x) => x.start >= e && x.start < e + 864e5).length; return { left: d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric' }), right: n ? `${n} event${n > 1 ? 's' : ''}` : '' } }) }),
  w({ id: 'date', name: 'Date', category: 'Time', about: 'The full date.', view: () => ({ icon: 'calendar', text: new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }) }) }),
  w({ id: 'week', name: 'Week number', category: 'Time', about: 'The ISO week of the year.', view: () => ({ icon: 'calendar', text: `Week ${isoWeek()}` }) }),
  w({ id: 'dayprogress', name: 'Day progress', category: 'Time', about: 'How much of today has gone.', view: () => { const p = ((Date.now() - startOfDay().getTime()) / 864e5) * 100; return { icon: 'sun', text: `${Math.floor(p)}%`, sub: 'of today', meter: p } } }),
  w({ id: 'yearprogress', name: 'Year progress', category: 'Time', about: 'How much of the year has gone.', view: () => { const y = new Date().getFullYear(), a = new Date(y, 0, 1).getTime(), b = new Date(y + 1, 0, 1).getTime(); const p = ((Date.now() - a) / (b - a)) * 100; return { icon: 'calendar', text: `${y} ${Math.floor(p)}%`, meter: p } } }),
  ...[1, 2].map((n) => w({ id: `countdown${n}`, name: `Countdown ${n}`, category: 'Time', about: 'Days until a date.',
    options: [{ key: 'label', label: 'Name', placeholder: 'Holiday' }, { key: 'date', label: 'Date', placeholder: '2027-07-01' }],
    view: (c) => { const d = daysUntil(c.cfg.date || ''); return { icon: 'timer', text: d == null ? 'Set a date' : d === 0 ? 'Today' : `${Math.abs(d)} days`, sub: c.cfg.label || (d != null && d < 0 ? 'ago' : 'to go') } } })),
  ...[2, 3].map((n) => w({ id: `worldclock${n}`, name: `World clock ${n}`, category: 'Time', about: 'The time in another city.',
    options: [{ key: 'label', label: 'Name', placeholder: 'New York' }, { key: 'zone', label: 'Time zone', placeholder: 'America/New_York' }],
    view: (c) => { try { return { icon: 'globe', text: new Date().toLocaleTimeString(c.s.settings.clock24h ? 'en-GB' : 'en-US', { hour: '2-digit', minute: '2-digit', timeZone: c.cfg.zone || 'America/New_York' }), sub: c.cfg.label || 'New York' } } catch { return { icon: 'globe', text: 'Bad zone' } } } })),
  w({ id: 'utc', name: 'UTC time', category: 'Time', about: 'Coordinated Universal Time.', view: () => ({ icon: 'globe', text: new Date().toISOString().slice(11, 16), sub: 'UTC' }) }),
  w({ id: 'moon', name: 'Moon phase', category: 'Time', about: 'Tonight\'s moon.', view: () => { const m = moonPhase(); return { icon: 'moon', text: m.name } } }),

  // Weather (from the same Open-Meteo forecast as the weather island)
  weather('Feels like', 'feelslike', 'The temperature as it feels.', (x) => ({ icon: 'sun', text: `${x.feelsLike}°`, sub: 'feels like' })),
  weather('Humidity', 'humidity', 'Relative humidity.', (x) => ({ icon: 'drop', text: `${x.humidity}%`, sub: 'humidity' })),
  weather('Wind', 'wind', 'Wind speed and direction.', (x) => ({ icon: 'wind', text: `${x.wind} ${compass(x.windDirection ?? 0)}`, sub: 'wind' })),
  weather('UV index', 'uv', 'Ultraviolet index now, and today\'s peak.', (x) => ({ icon: 'sun', text: `UV ${Math.round(x.uv ?? 0)}`, sub: `max ${Math.round(x.uvMax ?? 0)}` })),
  weather('Rain chance', 'rain', 'Chance of rain today.', (x) => ({ icon: 'rain', text: `${x.rainChance ?? 0}%`, sub: 'rain' })),
  weather('Next rain', 'nextrain', 'When rain is likely in the next day.', (x) => { const h = x.hourly?.find((v) => v.rain >= 50); return { icon: 'rain', text: h ? hm(h.time) : 'Dry', sub: h ? 'rain likely' : 'next 24 h' } }),
  weather('Air quality', 'aqi', 'European air quality index.', (x) => { const v = x.air?.european_aqi; return v == null ? null : { icon: 'wind', text: `AQI ${Math.round(v)}`, sub: aqiWord(v) } }),
  weather('Pollen', 'pollen', 'Grass, birch and ragweed pollen, where measured.', (x) => { const a = x.air; const v = Math.max(a?.grass_pollen ?? 0, a?.birch_pollen ?? 0, a?.ragweed_pollen ?? 0); return { icon: 'leaf', text: v < 1 ? 'Low' : v < 20 ? 'Medium' : 'High', sub: 'pollen' } }),
  weather('Sunrise', 'sunrise', 'When the sun rises today.', (x) => ({ icon: 'sun', text: hm(x.sunrise), sub: 'sunrise' })),
  weather('Sunset', 'sunset', 'When the sun sets today.', (x) => ({ icon: 'moon', text: hm(x.sunset), sub: 'sunset' })),
  weather('Daylight', 'daylight', 'How long the day is.', (x) => ({ icon: 'sun', text: dur(x.daylight ?? 0), sub: 'daylight' })),
  weather('Pressure', 'pressure', 'Air pressure at sea level.', (x) => ({ icon: 'gauge', text: `${x.pressure} hPa` })),
  weather('Visibility', 'visibility', 'How far you can see.', (x) => ({ icon: 'eye', text: `${Math.round((x.visibility ?? 0) / 1000)} km`, sub: 'visibility' })),
  w({ id: 'hourly', name: 'Next hours', category: 'Weather', about: 'Temperature over the next hours; rest on it for the day.',
    view: ({ s }) => (s.weather?.hourly?.length ? { icon: 'cloudsun', text: s.weather.hourly.slice(1, 4).map((h) => `${h.temp}°`).join(' ') } : null),
    detail: ({ s }) => (s.weather?.hourly ?? []).slice(0, 12).map((h) => ({ left: hm(h.time), right: `${h.temp}° · ${h.rain}% rain` })) }),

  // Money
  coin('bitcoin', 'Bitcoin', 'bitcoin'),
  coin('ethereum', 'Ethereum', 'ethereum'),
  coin('crypto', 'Any coin'),
  w({ id: 'fx', name: 'Exchange rate', category: 'Money', about: 'A currency pair from the European Central Bank, via Frankfurter.', every: 3600,
    options: [{ key: 'from', label: 'From', placeholder: 'EUR' }, { key: 'to', label: 'To', placeholder: 'USD' }],
    load: async (c) => { const f = (c.cfg.from || 'EUR').toUpperCase(), t = (c.cfg.to || 'USD').toUpperCase(); const r = await c.get(`https://api.frankfurter.app/latest?from=${f}&to=${t}`); return { f, t, v: r.rates?.[t] } },
    view: (_, d) => d?.v ? { icon: 'coin', text: d.v.toFixed(4), sub: `${d.f}/${d.t}` } : null }),
  stooq('stock', 'Stock', '', 'A share price from Stooq, such as aapl.us or msft.us.'),
  stooq('gold', 'Gold', 'xauusd', 'Gold in dollars per ounce, from Stooq.'),
  stooq('sp500', 'S&P 500', '^spx', 'The S&P 500 index, from Stooq.'),

  // Developer
  w({ id: 'github', name: 'GitHub activity', category: 'Developer', about: 'Your public GitHub events today; rest on it for the latest.', every: 600,
    options: [{ key: 'user', label: 'GitHub user', placeholder: 'octocat' }, { key: 'token', label: 'Token (optional, read-only)', secret: true }],
    load: async (c) => (c.cfg.user ? c.get(`https://api.github.com/users/${c.cfg.user}/events?per_page=100`, gh(c)) : null),
    view: (_, d) => { if (!Array.isArray(d)) return { icon: 'code', text: 'Set user' }; const n = d.filter((e: any) => e.created_at?.slice(0, 10) === todayIso()).length; return { icon: 'code', text: `${n} today` } },
    detail: (_, d) => (Array.isArray(d) ? d.slice(0, 6).map((e: any) => ({ left: e.type.replace(/Event$/, ''), right: e.repo?.name })) : []) }),
  w({ id: 'ghstars', name: 'GitHub stars', category: 'Developer', about: 'Stars on a repository.', every: 900,
    options: [{ key: 'repo', label: 'Repository', placeholder: 'owner/name' }],
    load: (c) => (c.cfg.repo ? c.get(`https://api.github.com/repos/${c.cfg.repo}`) : null),
    view: (c, d) => d ? { icon: 'star', text: compact(d.stargazers_count), sub: c.cfg.repo.split('/')[1] } : { icon: 'star', text: 'Set repo' } }),
  w({ id: 'ghissues', name: 'GitHub issues', category: 'Developer', about: 'Open issues and pull requests on a repository.', every: 900,
    options: [{ key: 'repo', label: 'Repository', placeholder: 'owner/name' }],
    load: (c) => (c.cfg.repo ? c.get(`https://api.github.com/repos/${c.cfg.repo}`) : null),
    view: (_, d) => d ? { icon: 'code', text: compact(d.open_issues_count), sub: 'open' } : { icon: 'code', text: 'Set repo' } }),
  w({ id: 'ghprs', name: 'My pull requests', category: 'Developer', about: 'Your open pull requests across GitHub.', every: 900,
    options: [{ key: 'user', label: 'GitHub user', placeholder: 'octocat' }],
    load: (c) => (c.cfg.user ? c.get(`https://api.github.com/search/issues?q=${encodeURIComponent(`is:pr is:open author:${c.cfg.user}`)}&per_page=10`) : null),
    view: (_, d) => d ? { icon: 'code', text: String(d.total_count), sub: 'open PRs' } : { icon: 'code', text: 'Set user' },
    detail: (_, d) => (d?.items ?? []).map((i: any) => ({ left: i.title, right: i.repository_url.split('/').slice(-1)[0] })) }),
  w({ id: 'ghnotifications', name: 'GitHub notifications', category: 'Developer', about: 'Unread GitHub notifications. Needs a token with the notifications scope.', every: 300,
    options: [{ key: 'token', label: 'Token', secret: true }],
    load: (c) => c.get('https://api.github.com/notifications', gh(c)),
    view: (_, d) => Array.isArray(d) ? { icon: 'bell', text: String(d.length), sub: 'unread' } : { icon: 'bell', text: 'Add token' },
    detail: (_, d) => (Array.isArray(d) ? d.slice(0, 6).map((n: any) => ({ left: n.subject?.title, right: n.repository?.name })) : []) }),
  w({ id: 'ghactions', name: 'GitHub Actions', category: 'Developer', about: 'The latest workflow run on a repository.', every: 120,
    options: [{ key: 'repo', label: 'Repository', placeholder: 'owner/name' }, { key: 'token', label: 'Token (for private repos)', secret: true }],
    load: (c) => (c.cfg.repo ? c.get(`https://api.github.com/repos/${c.cfg.repo}/actions/runs?per_page=1`, gh(c)) : null),
    view: (_, d) => { const r = d?.workflow_runs?.[0]; return r ? { icon: 'bolt', text: r.status === 'completed' ? (r.conclusion === 'success' ? 'Passing' : r.conclusion) : 'Running', sub: r.name } : { icon: 'bolt', text: 'Set repo' } } }),
  w({ id: 'npm', name: 'npm downloads', category: 'Developer', about: 'Downloads of a package in the last week.', every: 3600,
    options: [{ key: 'package', label: 'Package', placeholder: 'react' }],
    load: (c) => c.get(`https://api.npmjs.org/downloads/point/last-week/${c.cfg.package || 'react'}`),
    view: (c, d) => d ? { icon: 'box', text: compact(d.downloads), sub: `${c.cfg.package || 'react'} /wk` } : null }),
  w({ id: 'crates', name: 'crates.io downloads', category: 'Developer', about: 'Recent downloads of a Rust crate.', every: 3600,
    options: [{ key: 'crate', label: 'Crate', placeholder: 'serde' }],
    load: (c) => c.get(`https://crates.io/api/v1/crates/${c.cfg.crate || 'serde'}`),
    view: (c, d) => d?.crate ? { icon: 'box', text: compact(d.crate.recent_downloads), sub: c.cfg.crate || 'serde' } : null }),
  w({ id: 'pypi', name: 'PyPI downloads', category: 'Developer', about: 'Downloads of a Python package in the last week.', every: 3600,
    options: [{ key: 'package', label: 'Package', placeholder: 'requests' }],
    load: (c) => c.get(`https://pypistats.org/api/packages/${c.cfg.package || 'requests'}/recent`),
    view: (c, d) => d?.data ? { icon: 'box', text: compact(d.data.last_week), sub: `${c.cfg.package || 'requests'} /wk` } : null }),
  w({ id: 'docker', name: 'Docker pulls', category: 'Developer', about: 'Total pulls of a Docker Hub image.', every: 3600,
    options: [{ key: 'image', label: 'Image', placeholder: 'library/nginx' }],
    load: (c) => c.get(`https://hub.docker.com/v2/repositories/${c.cfg.image || 'library/nginx'}/`),
    view: (c, d) => d ? { icon: 'box', text: compact(d.pull_count), sub: (c.cfg.image || 'nginx').split('/').pop() } : null }),
  w({ id: 'status', name: 'Status page', category: 'Developer', about: 'Whether a service is up, from its status page (Atlassian Statuspage sites).', every: 300,
    options: [{ key: 'url', label: 'Status page', placeholder: 'https://www.githubstatus.com' }, { key: 'label', label: 'Name', placeholder: 'GitHub' }],
    load: (c) => c.get(`${(c.cfg.url || 'https://www.githubstatus.com').replace(/\/$/, '')}/api/v2/status.json`),
    view: (c, d) => d?.status ? { icon: d.status.indicator === 'none' ? 'check' : 'alert', text: d.status.indicator === 'none' ? 'Up' : d.status.description, sub: c.cfg.label || 'GitHub' } : null }),
  w({ id: 'vercel', name: 'Vercel deploy', category: 'Developer', about: 'Your latest Vercel deployment. Needs a read-only token.', every: 120,
    options: [{ key: 'token', label: 'Token', secret: true }],
    load: (c) => c.get('https://api.vercel.com/v6/deployments?limit=1', { Authorization: `Bearer {secret:${c.id}.token}` }),
    view: (_, d) => { const x = d?.deployments?.[0]; return x ? { icon: 'bolt', text: (x.state ?? x.readyState ?? '').toLowerCase().replace(/^./, (m: string) => m.toUpperCase()), sub: x.name } : { icon: 'bolt', text: 'Add token' } } }),

  // News
  w({ id: 'hn', name: 'Hacker News', category: 'News', about: 'The top story; rest on it for the top five.', every: 900,
    load: async (c) => { const ids: number[] = await c.get('https://hacker-news.firebaseio.com/v0/topstories.json'); return Promise.all(ids.slice(0, 5).map((i) => c.get(`https://hacker-news.firebaseio.com/v0/item/${i}.json`))) },
    view: (_, d) => d?.[0] ? { icon: 'news', text: d[0].title.slice(0, 34) + (d[0].title.length > 34 ? '…' : ''), sub: `${d[0].score}` } : null,
    detail: (_, d) => (d ?? []).map((x: any) => ({ left: x.title, right: String(x.score) })) }),
  w({ id: 'rss', name: 'News feed', category: 'News', about: 'The newest headline from any RSS or Atom feed.', every: 900,
    options: [{ key: 'url', label: 'Feed address', placeholder: 'https://feeds.bbci.co.uk/news/rss.xml' }],
    load: async (c) => { const xml = await c.text(c.cfg.url || 'https://feeds.bbci.co.uk/news/rss.xml'); const doc = new DOMParser().parseFromString(xml, 'text/xml'); return [...doc.querySelectorAll('item > title, entry > title')].slice(0, 6).map((t) => t.textContent?.trim() ?? '') },
    view: (_, d) => d?.[0] ? { icon: 'news', text: d[0].slice(0, 36) + (d[0].length > 36 ? '…' : '') } : null,
    detail: (_, d) => (d ?? []).map((t: string) => ({ left: t })) }),
  w({ id: 'wikipedia', name: 'Wikipedia today', category: 'News', about: 'Today\'s featured article on English Wikipedia.', every: 21600,
    load: (c) => { const d = new Date(); return c.get(`https://api.wikimedia.org/feed/v1/wikipedia/en/featured/${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`) },
    view: (_, d) => d?.tfa ? { icon: 'news', text: d.tfa.normalizedtitle ?? d.tfa.title, sub: 'featured' } : null }),

  // Productivity (from Casement's own data)
  w({ id: 'todos', name: 'To-dos', category: 'Productivity', about: 'How many to-dos are left.', view: ({ s }) => ({ icon: 'check', text: String(s.todos.filter((t) => !t.done).length), sub: 'to do' }), detail: ({ s }) => s.todos.filter((t) => !t.done).map((t) => ({ left: t.text })) }),
  w({ id: 'nextevent', name: 'Next event', category: 'Productivity', about: 'Your next calendar event.', view: ({ s }) => { const e = s.events.find((x) => x.start > Date.now()); return e ? { icon: 'calendar', text: e.title.slice(0, 24), sub: new Date(e.start).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) } : { icon: 'calendar', text: 'Free' } } }),
  w({ id: 'today', name: 'Today\'s events', category: 'Productivity', about: 'How many events are left today.', view: ({ s }) => { const end = startOfDay().getTime() + 864e5; return { icon: 'calendar', text: String(s.events.filter((e) => e.end > Date.now() && e.start < end).length), sub: 'today' } } }),
  w({ id: 'stashcount', name: 'Stash', category: 'Productivity', about: 'Files kept in the pill\'s stash.', view: ({ s }) => ({ icon: 'file', text: String(s.stash.length), sub: 'files' }) }),
  w({ id: 'note', name: 'Sticky note', category: 'Productivity', about: 'A short note of your own.', options: [{ key: 'text', label: 'Note', placeholder: 'Call the bank' }], view: (c) => ({ icon: 'note', text: c.cfg.text || 'Write a note in settings' }) }),

  // Services (each needs a read-only key)
  w({ id: 'stripe', name: 'Stripe sales today', category: 'Services', about: 'What you sold today on Stripe. Use a restricted key with read access to balance transactions.', every: 300,
    options: [{ key: 'key', label: 'Restricted key', secret: true }],
    load: (c) => c.get(`https://api.stripe.com/v1/balance_transactions?limit=100&type=charge&created[gte]=${Math.floor(startOfDay().getTime() / 1000)}`, { Authorization: `Bearer {secret:${c.id}.key}` }),
    view: (_, d) => { if (!d?.data) return { icon: 'coin', text: 'Add key' }; const cur = (d.data[0]?.currency ?? 'usd').toUpperCase(); return { icon: 'coin', text: money(d.data.reduce((a: number, t: any) => a + t.amount, 0) / 100, cur), sub: `${d.data.length} sales` } } }),
  w({ id: 'gumroad', name: 'Gumroad sales today', category: 'Services', about: 'Sales today on Gumroad.', every: 600,
    options: [{ key: 'token', label: 'Access token', secret: true }],
    load: (c) => c.get(`https://api.gumroad.com/v2/sales?after=${todayIso()}&access_token={secret:${c.id}.token}`),
    view: (_, d) => d?.sales ? { icon: 'coin', text: String(d.sales.length), sub: 'sales today' } : { icon: 'coin', text: 'Add token' } }),
  w({ id: 'plausible', name: 'Plausible visitors', category: 'Services', about: 'Visitors to your site today, from Plausible Analytics.', every: 300,
    options: [{ key: 'site', label: 'Site', placeholder: 'example.com' }, { key: 'key', label: 'API key', secret: true }],
    load: (c) => c.get(`https://plausible.io/api/v1/stats/aggregate?site_id=${c.cfg.site}&period=day&metrics=visitors`, { Authorization: `Bearer {secret:${c.id}.key}` }),
    view: (_, d) => d?.results ? { icon: 'eye', text: compact(d.results.visitors.value), sub: 'visitors' } : { icon: 'eye', text: 'Set up' } }),
  w({ id: 'todoist', name: 'Todoist today', category: 'Services', about: 'Tasks due today in Todoist.', every: 300,
    options: [{ key: 'token', label: 'API token', secret: true }],
    load: (c) => c.get('https://api.todoist.com/rest/v2/tasks?filter=today', { Authorization: `Bearer {secret:${c.id}.token}` }),
    view: (_, d) => Array.isArray(d) ? { icon: 'check', text: String(d.length), sub: 'due today' } : { icon: 'check', text: 'Add token' },
    detail: (_, d) => (Array.isArray(d) ? d.slice(0, 8).map((t: any) => ({ left: t.content })) : []) }),
  w({ id: 'youtube', name: 'YouTube subscribers', category: 'Services', about: 'Subscribers of a channel. Needs a YouTube Data API key.', every: 3600,
    options: [{ key: 'channel', label: 'Channel ID', placeholder: 'UC…' }, { key: 'key', label: 'API key', secret: true }],
    load: (c) => c.get(`https://www.googleapis.com/youtube/v3/channels?part=statistics&id=${c.cfg.channel}&key={secret:${c.id}.key}`),
    view: (_, d) => { const st = d?.items?.[0]?.statistics; return st ? { icon: 'play', text: compact(+st.subscriberCount), sub: 'subscribers' } : { icon: 'play', text: 'Set up' } } }),

  ...aiWidgets,

  // Custom
  custom(1), custom(2), custom(3),
]

export const byId = new Map(WIDGETS.map((x) => [x.id, x]))
