export type WidgetId = string

export interface Settings {
  position: 'top' | 'bottom'
  hideTaskbar: boolean
  launchAtLogin: boolean
  city: string
  units: 'celsius' | 'fahrenheit'
  clock24h: boolean
  worldClock: { label: string; timeZone: string }
  calendars: string[]
  lyrics: boolean
  left: WidgetId[]
  right: WidgetId[]
  notificationsInPill: boolean
  codesInPill: boolean
  /** Options for each widget, such as the coin a price widget shows. */
  widgets: Record<string, Record<string, string>>
  googleClientId: string
  googleClientSecret: string
  microsoftClientId: string
  /** Quick chat: which AI answers, and a model name per provider (blank for its default). */
  chat: { provider: ChatProvider; models: Record<string, string> }
}

export type ChatProvider = 'claude-cli' | 'codex-cli' | 'anthropic' | 'openai' | 'xai'

export interface WindowInfo {
  hwnd: string
  title: string
  exe: string
  icon?: string
  active: boolean
  minimized: boolean
}

export interface Media {
  app: string
  title: string
  artist: string
  album: string
  playing: boolean
  cover?: string
  position: number
  duration: number
  updatedAt: number
}

export interface LyricLine {
  time: number
  text: string
}

export interface Weather {
  place: string
  lat: number
  lon: number
  temperature: number
  code: number
  high: number
  low: number
  daily: { date: string; code: number; high: number; low: number }[]
  hourly: { time: string; temp: number; code: number; rain: number }[]
  feelsLike: number
  humidity: number
  wind: number
  windDirection: number
  pressure: number
  visibility: number
  uv: number
  isDay: number
  sunrise: string
  sunset: string
  daylight: number
  rainChance: number
  uvMax: number
  air: { european_aqi?: number; us_aqi?: number; pm2_5?: number; pm10?: number; birch_pollen?: number; grass_pollen?: number; ragweed_pollen?: number } | null
}

export interface CalEvent {
  id: string
  title: string
  start: number
  end: number
  allDay: boolean
  source: string
}

export interface Todo {
  id: string
  text: string
  done: boolean
}

export interface Timer {
  label: string
  duration: number
  endsAt: number
  finishedAt?: number
}

export interface Palette {
  base: string
  accent: string
  text: string
}

export interface AppState {
  settings: Settings
  windows: WindowInfo[]
  media: Media | null
  lyrics: LyricLine[]
  system: {
    cpu: number; memory: number; memoryUsedGB: number; cpuHistory: number[]
    disks: { name: string; usedGb: number; totalGb: number }[]; netDown: number; netUp: number; uptime: number; processes: number
  }
  battery: { present: boolean; percent: number; charging: boolean }
  volume: { level: number; muted: boolean }
  weather: Weather | null
  events: CalEvent[]
  todos: Todo[]
  timer: Timer | null
  stash: string[]
  palette: Palette
  toast: { text: string; at: number } | null
  /** A sign-in code found in a notification. */
  code: { value: string; app: string; at: number } | null
  /** The latest notification, shown briefly in the pill. */
  notice: { app: string; title: string; body: string; at: number } | null
  /** Windows facts and switches for the library widgets (Rust: native/extra.rs). */
  extra: {
    gpu?: number; temp?: number | null; topCpu?: { name: string; value: number }[]; topMem?: { name: string; value: number }[]
    keyboard?: { short: string; full: string }; keepAwake?: boolean; micMuted?: boolean | null; dark?: boolean | null
    recycle?: { items: number; bytes: number } | null; brightness?: number | null; recent?: string[]
    connection?: { kind: string; adapter: string; ssid?: string | null; ip: string; mbps: number } | null
    devices?: { name: string; level: number }[]; screenTime?: { total: number; apps: { name: string; secs: number }[] }
  }
  /** Quick-settings radios; null when the PC has no such radio. */
  quick: { wifi?: boolean | null; bluetooth?: boolean | null }
  /** The latest notifications, newest first. */
  notices: { app: string; title: string; body: string; at: number }[]
  accounts: { google?: boolean; microsoft?: boolean; notifications?: boolean }
  /** Names of saved widget keys, never their values. */
  secrets: string[]
}

export interface LauncherResult {
  id: string
  kind: 'calc' | 'command' | 'app' | 'setting' | 'web' | 'window' | 'ask'
  title: string
  subtitle: string
  icon?: string
  copy?: string
}

export interface SwitcherState {
  open: boolean
  filter: string
  selected: number
  items: (WindowInfo & { thumb?: string })[]
}

export const defaultSettings: Settings = {
  position: 'top',
  hideTaskbar: true,
  launchAtLogin: false,
  city: '',
  units: 'celsius',
  clock24h: true,
  worldClock: { label: 'Tokyo', timeZone: 'Asia/Tokyo' },
  calendars: [],
  lyrics: true,
  left: ['system', 'memory', 'clock', 'weather'],
  right: ['apps', 'quick', 'battery', 'worldclock'],
  notificationsInPill: true,
  codesInPill: true,
  widgets: {},
  googleClientId: '',
  googleClientSecret: '',
  microsoftClientId: '',
  chat: { provider: 'claude-cli', models: {} },
}
