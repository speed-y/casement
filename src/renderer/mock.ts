// Lets the pages run in a plain browser with sample data, for development and screenshots.
// In the app, the preload script defines window.casement first and this file does nothing.
import { extractPalette, fallbackPalette } from '../shared/palette'
import { search } from '../shared/search'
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
    settings: { ...defaultSettings, city: 'Budapest', position: params.has('bottom') ? 'bottom' : 'top', worldClock: { label: 'Tokyo', timeZone: 'Asia/Tokyo' } },
    windows: mockWindows,
    media: pill === 'media' || pill === 'lyrics' ? mockMedia() : null,
    lyrics: pill === 'lyrics' ? parseLrc('[00:00.00]The harbour lights are coming on\n[01:00.00]Lanterns drifting over water, slow') : [],
    system: { cpu: 37, memory: 62, memoryUsedGB: 19.8, cpuHistory: [22, 30, 28, 41, 35, 50, 38, 33, 45, 37, 29, 37] },
    battery: { present: true, percent: 84, charging: false },
    volume: { level: 0.6, muted: false },
    weather: { place: 'Budapest', temperature: 4, code: 2, high: 6, low: -1, daily: Array.from({ length: 6 }, (_, i) => ({ date: new Date(t + i * 86400000).toISOString().slice(0, 10), code: [2, 3, 61, 0, 71, 1][i], high: [6, 5, 3, 7, 1, 4][i], low: [-1, 0, 1, -2, -4, -1][i] })) },
    events: pill === 'event' ? [{ id: 'x', title: 'Design review', start: t + 12 * 60000, end: t + 72 * 60000, allDay: false, source: 'sample' }, ...mockEvents()] : mockEvents(),
    todos: [{ id: '1', text: 'Book train tickets', done: false }, { id: '2', text: 'Send invoice', done: true }],
    timer: pill === 'timer' ? { label: 'Focus', duration: 1500, endsAt: t + 1500000 * 0.62 } : null,
    stash: ['C:\\Users\\sam\\Downloads\\Quarterly plan.pdf', 'C:\\Users\\sam\\Pictures\\harbour.jpg'],
    palette: fallbackPalette,
    toast: null,
  }

  const thumb = (a: string, b: string) => 'data:image/svg+xml;base64,' + btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="280"><rect width="480" height="280" fill="${a}"/><rect width="480" height="34" fill="${b}"/><rect x="24" y="60" width="260" height="14" rx="7" fill="white" opacity=".55"/><rect x="24" y="90" width="380" height="10" rx="5" fill="white" opacity=".25"/><rect x="24" y="112" width="330" height="10" rx="5" fill="white" opacity=".25"/><rect x="24" y="134" width="360" height="10" rx="5" fill="white" opacity=".25"/></svg>`)
  const thumbs = ['#2b2a26', '#14161b', '#1d2633', '#13241b', '#1c1830', '#2a1720'].map((c, i) => thumb(c, ['#e0a43a', '#3a3f4b', '#3d7be0', '#2fa86a', '#7a5af0', '#d9487a'][i]))

  const handlers: Record<string, (a: any) => unknown> = {
    getState: () => state,
    launcherSearch: ({ query }) => search(query, mockApps, state.windows),
    timerStart: ({ seconds, label }) => { state.timer = { label, duration: seconds, endsAt: Date.now() + seconds * 1000 }; emit('state', state) },
    timerCancel: () => { state.timer = null; emit('state', state) },
    todoToggle: ({ id }) => { state.todos = state.todos.map((x) => (x.id === id ? { ...x, done: !x.done } : x)); emit('state', state) },
    media: () => { if (state.media) { state.media = { ...state.media, playing: !state.media.playing, updatedAt: Date.now() }; emit('state', state) } },
  }

  const mock: Bridge = {
    invoke: async (cmd: string, args?: unknown) => handlers[cmd]?.(args ?? {}) as any,
    on: (ch, cb) => { (listeners[ch] ??= []).push(cb) },
    startDrag: () => {},
    pathForFile: (f: File) => f.name,
  }
  window.casement = mock

  // The preview wallpaper gives the page a desktop to sit on, and the palette its colours.
  const img = new Image()
  img.src = '../assets/preview-wallpaper.jpg'
  img.onload = () => {
    const c = document.createElement('canvas')
    c.width = 96; c.height = 54
    const g = c.getContext('2d')!
    g.drawImage(img, 0, 0, 96, 54)
    state.palette = extractPalette(g.getImageData(0, 0, 96, 54).data)
    emit('state', state)
  }
  const page = location.pathname.split('/').pop()
  if (page !== 'settings.html') {
    document.documentElement.style.background = `#000 url(../assets/preview-wallpaper.jpg) center / cover`
  }
  if (page === 'switcher.html') {
    setTimeout(() => emit('switcher', {
      open: true, filter: params.get('filter') ?? '', selected: params.has('filter') ? 0 : 1,
      items: mockWindows.filter((w) => !params.get('filter') || w.title.toLowerCase().includes(params.get('filter')!)).map((w) => ({ ...w, thumb: w.minimized ? undefined : thumbs[mockWindows.indexOf(w)] })),
    }), 50)
  }
  if (page === 'launcher.html' && params.get('q')) {
    setTimeout(() => {
      const q = document.getElementById('q') as HTMLInputElement
      q.value = params.get('q')!
      q.dispatchEvent(new Event('input'))
    }, 50)
  }
}
