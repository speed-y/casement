export type WidgetId = 'system' | 'memory' | 'battery' | 'clock' | 'weather' | 'apps' | 'worldclock' | 'quick' | 'launcher'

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
}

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
  temperature: number
  code: number
  high: number
  low: number
  daily: { date: string; code: number; high: number; low: number }[]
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
  system: { cpu: number; memory: number; memoryUsedGB: number; cpuHistory: number[] }
  battery: { present: boolean; percent: number; charging: boolean }
  volume: { level: number; muted: boolean }
  weather: Weather | null
  events: CalEvent[]
  todos: Todo[]
  timer: Timer | null
  stash: string[]
  palette: Palette
  toast: { text: string; at: number } | null
}

export interface LauncherResult {
  id: string
  kind: 'calc' | 'command' | 'app' | 'setting' | 'web' | 'window'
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
}
