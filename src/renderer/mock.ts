// Lets the pages run in a plain browser with sample data, for development and screenshots.
// In the app, the preload script defines window.casement first and this file does nothing.
import { mockApps, mockEvents, mockMedia, mockWindows } from '../shared/mockdata'
import { parseLrc } from '../shared/lrc'
import { defaultSettings, type AppState } from '../shared/types'
import type { Bridge } from './bridge'

if (!(window as { casement?: unknown }).casement) {
  const params = new URLSearchParams(location.search)
  const listeners: Record<string, ((d: any) => void)[]> = {}
  const emit = (ch: string, d: unknown) => (listeners[ch] ?? []).forEach((cb) => cb(d))
  const pill = params.get('pill') ?? 'media'
  const t = Date.now()

  const state: AppState = {
    settings: { ...defaultSettings, city: 'Budapest', position: params.has('bottom') ? 'bottom' : 'top', worldClock: { label: 'Tokyo', timeZone: 'Asia/Tokyo' }, left: ['system', 'memory', 'clock', 'weather', 'aqi'], right: ['apps', 'github', 'quick', 'battery', 'worldclock'], widgets: { github: { user: 'sample' } } },
    windows: mockWindows,
    media: pill === 'media' || pill === 'lyrics' ? mockMedia() : null,
    lyrics: pill === 'lyrics' ? parseLrc('[00:00.00]The harbour lights are coming on\n[01:00.00]Lanterns drifting over water, slow') : [],
    system: { cpu: 37, memory: 62, memoryUsedGB: 19.8, cpuHistory: [22, 30, 28, 41, 35, 50, 38, 33, 45, 37, 29, 37], disks: [{ name: 'C:', usedGb: 612, totalGb: 1000 }], netDown: 2400000, netUp: 120000, uptime: 93000, processes: 214 },
    battery: { present: true, percent: 84, charging: false },
    volume: { level: 0.6, muted: false },
    weather: { place: 'Budapest', lat: 47.5, lon: 19.04, feelsLike: 1, humidity: 81, wind: 14, windDirection: 300, pressure: 1021, visibility: 24000, uv: 0.4, uvMax: 1, isDay: 1, sunrise: '2026-12-23T07:28', sunset: '2026-12-23T15:56', daylight: 30500, rainChance: 20, air: { european_aqi: 31, grass_pollen: 0 }, hourly: [4, 4, 3, 3, 2, 2].map((t, i) => ({ time: new Date(Date.now() + i * 3600000).toISOString().slice(0, 13) + ':00', temp: t, code: 2, rain: i === 4 ? 60 : 10 })), temperature: 4, code: 2, high: 6, low: -1, daily: Array.from({ length: 6 }, (_, i) => ({ date: new Date(t + i * 86400000).toISOString().slice(0, 10), code: [2, 3, 61, 0, 71, 1][i], high: [6, 5, 3, 7, 1, 4][i], low: [-1, 0, 1, -2, -4, -1][i] })) },
    events: pill === 'event' ? [{ id: 'x', title: 'Design review', start: t + 12 * 60000, end: t + 72 * 60000, allDay: false, source: 'sample' }, ...mockEvents()] : mockEvents(),
    todos: [{ id: '1', text: 'Book train tickets', done: false }, { id: '2', text: 'Send invoice', done: true }],
    timer: pill === 'timer' ? { label: 'Focus', duration: 1500, endsAt: t + 1500000 * 0.62 } : null,
    stash: ['C:\\Users\\sam\\Downloads\\Quarterly plan.pdf', 'C:\\Users\\sam\\Pictures\\harbour.jpg'],
    // The palette Casement picks from the preview wallpaper.
    palette: { base: '#1b120d', accent: '#f0703b', text: '#f6f4f0' },
    toast: null,
    code: pill === 'code' ? { value: '482913', app: 'Messages', at: t } : null,
    quick: { wifi: true, bluetooth: false },
    extra: { gpu: 23, temp: 54, topCpu: [{ name: 'chrome', value: 12.4 }, { name: 'Code', value: 6.1 }], topMem: [{ name: 'chrome', value: 2140 }, { name: 'Code', value: 880 }], keyboard: { short: 'EN', full: 'en-GB' }, keepAwake: false, micMuted: false, dark: true, recycle: { items: 14, bytes: 320000000 }, brightness: 70, recent: ['Quarterly plan.pdf', 'harbour.jpg'], connection: { kind: 'Wi-Fi', adapter: 'Wi-Fi', ssid: 'Harbour', ip: '192.168.1.24', mbps: 866 }, devices: [{ name: 'Headphones', level: 62 }], screenTime: { total: 15300, apps: [{ name: 'Code', secs: 8100 }, { name: 'chrome', secs: 5200 }] } },
    notices: [
      { app: 'Chat', title: 'Sam', body: 'Dinner at 7? Bring the good bread', at: t - 4 * 60000 },
      { app: 'Mail', title: 'Invoice #2041 paid', body: 'Thanks, the payment for December has gone through.', at: t - 38 * 60000 },
      { app: 'Calendar', title: 'Design review', body: 'Starts at 14:00 in Room 3', at: t - 2 * 3600000 },
    ],
    notice: pill === 'notice' ? { app: 'Chat', title: 'Sam', body: 'Dinner at 7? Bring the good bread', at: t } : null,
    accounts: { google: true, microsoft: false, notifications: true },
    secrets: ['stripe.key'],
  }

  const thumb = (a: string, b: string) => 'data:image/svg+xml;base64,' + btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="280"><rect width="480" height="280" fill="${a}"/><rect width="480" height="34" fill="${b}"/><rect x="24" y="60" width="260" height="14" rx="7" fill="white" opacity=".55"/><rect x="24" y="90" width="380" height="10" rx="5" fill="white" opacity=".25"/><rect x="24" y="112" width="330" height="10" rx="5" fill="white" opacity=".25"/><rect x="24" y="134" width="360" height="10" rx="5" fill="white" opacity=".25"/></svg>`)
  const thumbs = ['#2b2a26', '#14161b', '#1d2633', '#13241b', '#1c1830', '#2a1720'].map((c, i) => thumb(c, ['#e0a43a', '#3a3f4b', '#3d7be0', '#2fa86a', '#7a5af0', '#d9487a'][i]))

  const handlers: Record<string, (a: any) => unknown> = {
    getState: () => state,
    wallpaper: () => '../assets/preview-wallpaper.jpg',
    apps: () => mockApps,
    settingsSet: ({ patch }) => { state.settings = { ...state.settings, ...patch }; emit('state', state) },
    httpGet: ({ url }) => url.includes('/users/') && url.includes('/events')
      ? { status: 200, body: JSON.stringify(Array.from({ length: 13 }, (_, i) => ({ type: i % 3 ? 'PushEvent' : 'PullRequestEvent', repo: { name: 'sample/casement' }, created_at: new Date().toISOString() }))) }
      : { status: 0, body: '' },
    aiUsage: ({ tool }) => tool === 'codex'
      ? { primary: { percent: 38, minutes: 300, resetsAt: Date.now() + 132 * 60000 }, secondary: { percent: 61, minutes: 10080, resetsAt: Date.now() + 3 * 864e5 } }
      : { today: 2_481_000, block: 812_400, resetsAt: Date.now() + 97 * 60000 },
    chatSend: ({ id, messages }) => {
      const words = `Here is a sample reply to “${messages.at(-1).content}”. In Casement it comes from **your own** Claude, ChatGPT or Grok.\n\n\`\`\`ts\nconst answer = 42\n\`\`\``.split(/(?<= )/)
      words.forEach((w: string, i: number) => setTimeout(() => emit('chat', { id, delta: w }), 40 * i))
      setTimeout(() => emit('chat', { id, done: true }), 40 * words.length + 20)
    },
    secretSet: ({ name }) => { state.secrets = [...state.secrets, name]; emit('state', state) },
    timerStart: ({ seconds, label }) => { state.timer = { label, duration: seconds, endsAt: Date.now() + seconds * 1000 }; emit('state', state) },
    volume: ({ level, muted }) => { state.volume = { level: level ?? state.volume.level, muted: muted ?? state.volume.muted }; emit('state', state) },
    quickToggle: ({ what }) => { state.quick = { ...state.quick, [what]: !state.quick[what as 'wifi'] }; emit('state', state) },
    timerCancel: () => { state.timer = null; emit('state', state) },
    todoToggle: ({ id }) => { state.todos = state.todos.map((x) => (x.id === id ? { ...x, done: !x.done } : x)); emit('state', state) },
    media: () => { if (state.media) { state.media = { ...state.media, playing: !state.media.playing, updatedAt: Date.now() }; emit('state', state) } },
  }

  const mock: Bridge = {
    invoke: async (cmd: string, args?: unknown) => handlers[cmd]?.(args ?? {}) as any,
    on: (ch, cb) => { (listeners[ch] ??= []).push(cb) },
  }
  window.casement = mock
  // In a browser the page itself is the screen, so glass lines up with the page background.
  Object.defineProperty(window, '__desk', { get: () => ({ x: 0, y: 0, w: innerWidth, h: innerHeight }) })

  // The preview wallpaper gives the page a desktop to sit on.
  const page = location.pathname.split('/').pop()
  if (page !== 'settings.html') {
    document.documentElement.style.background = `#000 url(../assets/preview-wallpaper.jpg) center / cover`
  }
  if (page === 'switcher.html') {
    setTimeout(() => {
      emit('switcher', { type: 'open', delta: 1, windows: mockWindows })
      emit('thumbs', Object.fromEntries(mockWindows.map((w, i) => [w.hwnd, w.minimized ? null : thumbs[i]])))
      for (const k of params.get('filter') ?? '') emit('switcher', { type: 'key', key: k })
    }, 50)
  }
  if (page === 'launcher.html' && params.get('q')) {
    setTimeout(() => {
      const q = document.getElementById('q') as HTMLInputElement
      q.value = params.get('q')!
      q.dispatchEvent(new Event('input'))
    }, 50)
  }
}
