import { app, BrowserWindow, clipboard, ipcMain, Menu, nativeImage, Notification, screen, shell, Tray } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { extractPalette, fallbackPalette } from '../shared/palette'
import { matchScore, search, type AppEntry } from '../shared/search'
import { mockEvents } from '../shared/mockdata'
import { defaultSettings, type AppState, type CalEvent, type Settings, type SwitcherState, type Todo } from '../shared/types'
import { helperPath, MockHelper, NativeHelper, type Helper } from './helper'
import { fetchCalendars, fetchLyrics, fetchWeather } from './services'

const BAR_HEIGHT = 44
const PANEL_ROOM = 520
const isWindows = process.platform === 'win32'

if (!app.requestSingleInstanceLock()) app.quit()

// ---------- Saved data ----------

interface Saved { settings: Settings; todos: Todo[]; localEvents: CalEvent[]; stash: string[]; welcomed?: boolean }
const storePath = () => join(app.getPath('userData'), 'casement.json')

function load(): Saved {
  try {
    const s = JSON.parse(readFileSync(storePath(), 'utf8'))
    return { settings: { ...defaultSettings, ...s.settings }, todos: s.todos ?? [], localEvents: s.localEvents ?? [], stash: s.stash ?? [], welcomed: s.welcomed }
  } catch {
    return { settings: { ...defaultSettings }, todos: [], localEvents: [], stash: [] }
  }
}

let saved: Saved
function persist() {
  saved.settings = state.settings
  saved.todos = state.todos
  saved.stash = state.stash
  writeFileSync(storePath(), JSON.stringify(saved, null, 2))
}

// ---------- State, pushed to every window ----------

let state: AppState
let remoteEvents: CalEvent[] = []
let apps: AppEntry[] = []
let helper: Helper
let bar: BrowserWindow | null = null
let launcher: BrowserWindow | null = null
let switcherWin: BrowserWindow | null = null
let settingsWin: BrowserWindow | null = null
let tray: Tray | null = null
let pushQueued = false

function push() {
  if (pushQueued) return
  pushQueued = true
  setTimeout(() => {
    pushQueued = false
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('state', state)
  }, 30)
}

function update(patch: Partial<AppState>) {
  state = { ...state, ...patch }
  push()
}

function toast(text: string) {
  update({ toast: { text, at: Date.now() } })
}

function refreshEvents() {
  const local = saved.localEvents.filter((e) => e.end > Date.now() - 86400000)
  update({ events: [...local, ...remoteEvents].sort((a, b) => a.start - b.start) })
}

// ---------- Windows ----------

function preload() {
  return join(__dirname, 'preload.js')
}

function page(win: BrowserWindow, name: string) {
  win.loadFile(join(__dirname, 'renderer', `${name}.html`))
}

function placeBar() {
  if (!bar) return
  const d = screen.getPrimaryDisplay()
  const { x, y, width, height } = d.bounds
  const h = BAR_HEIGHT + PANEL_ROOM
  bar.setBounds({ x, y: state.settings.position === 'top' ? y : y + height - h, width, height: h })
  helper.call('appbar', { edge: state.settings.position, height: Math.round(BAR_HEIGHT * d.scaleFactor) }).catch(() => {})
}

function createBar() {
  bar = new BrowserWindow({
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: { preload: preload() },
  })
  bar.setAlwaysOnTop(true, 'screen-saver')
  // The window is taller than the bar so panels can unfold; clicks pass through its empty parts.
  bar.setIgnoreMouseEvents(true, { forward: true })
  page(bar, 'bar')
  bar.once('ready-to-show', () => { placeBar(); bar?.showInactive() })
  screen.on('display-metrics-changed', placeBar)
}

function createLauncher() {
  launcher = new BrowserWindow({
    width: 680,
    height: 520,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: { preload: preload() },
  })
  page(launcher, 'launcher')
  launcher.on('blur', () => launcher?.hide())
}

function hwndOf(win: BrowserWindow): string {
  const buf = win.getNativeWindowHandle()
  return (buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0))).toString()
}

function toggleLauncher() {
  if (!launcher) return
  if (launcher.isVisible()) { launcher.hide(); return }
  const wa = screen.getPrimaryDisplay().workArea
  launcher.setBounds({ x: Math.round(wa.x + (wa.width - 680) / 2), y: Math.round(wa.y + wa.height * 0.16), width: 680, height: 520 })
  launcher.webContents.send('launcher', { open: true })
  launcher.show()
  launcher.focus()
  if (isWindows) helper.call('focus', { hwnd: hwndOf(launcher) }).catch(() => {})
  helper.call<AppEntry[]>('apps').then((a) => { apps = a ?? apps }).catch(() => {})
}

function createSwitcher() {
  switcherWin = new BrowserWindow({
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    show: false,
    hasShadow: false,
    webPreferences: { preload: preload() },
  })
  switcherWin.setAlwaysOnTop(true, 'screen-saver')
  page(switcherWin, 'switcher')
}

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return }
  settingsWin = new BrowserWindow({
    width: 620,
    height: 760,
    title: 'Casement settings',
    backgroundColor: '#111216',
    autoHideMenuBar: true,
    webPreferences: { preload: preload() },
  })
  page(settingsWin, 'settings')
  settingsWin.once('ready-to-show', () => settingsWin?.webContents.send('state', state))
}

// ---------- Switcher (Alt+Tab) ----------

let sw: SwitcherState = { open: false, filter: '', selected: 0, items: [] }

function visibleItems() {
  if (!sw.filter) return sw.items
  return sw.items.filter((w) => Math.max(matchScore(sw.filter, w.title), matchScore(sw.filter, w.exe)) >= 55)
}

function sendSwitcher() {
  const items = visibleItems()
  const selected = items.length ? ((sw.selected % items.length) + items.length) % items.length : 0
  switcherWin?.webContents.send('switcher', { ...sw, selected, items })
}

function openSwitcher(delta: number) {
  const items = state.windows.map((w) => ({ ...w }))
  sw = { open: true, filter: '', selected: items.length > 1 ? (delta > 0 ? 1 : items.length - 1) : 0, items }
  const wa = screen.getPrimaryDisplay().workArea
  switcherWin?.setBounds(wa)
  sendSwitcher()
  switcherWin?.showInactive()
  helper.call<Record<string, string | null>>('thumbs', { hwnds: items.map((w) => w.hwnd) }).then((thumbs) => {
    if (!sw.open || !thumbs) return
    sw.items = sw.items.map((w) => ({ ...w, thumb: thumbs[w.hwnd] ?? undefined }))
    sendSwitcher()
  }).catch(() => {})
}

function closeSwitcher(commit: boolean, index?: number) {
  if (!sw.open) return
  const items = visibleItems()
  const i = index ?? sw.selected
  const target = items.length ? items[((i % items.length) + items.length) % items.length] : undefined
  sw = { ...sw, open: false }
  switcherWin?.hide()
  helper.call('switcherEnd').catch(() => {})
  if (commit && target) helper.call('focus', { hwnd: target.hwnd }).catch(() => {})
}

function onSwitcherEvent(e: { type: string; delta?: number; key?: string }) {
  if (e.type === 'open') return openSwitcher(e.delta ?? 1)
  if (!sw.open) return
  if (e.type === 'move') { sw.selected += e.delta ?? 1; return sendSwitcher() }
  if (e.type === 'commit') return closeSwitcher(true)
  if (e.type !== 'key' || !e.key) return
  const k = e.key
  if (k === 'Escape') return closeSwitcher(false)
  if (k === 'Enter') return closeSwitcher(true)
  if (k === 'ArrowRight' || k === 'ArrowDown') sw.selected++
  else if (k === 'ArrowLeft' || k === 'ArrowUp') sw.selected--
  else if (k === 'Backspace') { sw.filter = sw.filter.slice(0, -1); sw.selected = 0 }
  else if (k === 'Delete') {
    const items = visibleItems()
    const target = items[((sw.selected % items.length) + items.length) % items.length]
    if (target) {
      helper.call('close', { hwnd: target.hwnd }).catch(() => {})
      sw.items = sw.items.filter((w) => w.hwnd !== target.hwnd)
    }
  } else if (k.length === 1) { sw.filter += k; sw.selected = 0 }
  sendSwitcher()
}

// ---------- Commands from the windows ----------

function startTimer(seconds: number, label: string) {
  update({ timer: { label, duration: seconds, endsAt: Date.now() + seconds * 1000 } })
}

function runLauncherResult(id: string) {
  launcher?.hide()
  const [kind, ...restParts] = id.split(':')
  const rest = restParts.join(':')
  switch (kind) {
    case 'calc': clipboard.writeText(rest); toast(`Copied ${rest}`); break
    case 'timer': { const [secs, label] = rest.split(':'); startTimer(parseInt(secs, 10), label); break }
    case 'todo': update({ todos: [...state.todos, { id: String(Date.now()), text: rest, done: false }] }); persist(); toast('Added to your to-dos'); break
    case 'event': {
      const sep = rest.indexOf(':')
      addLocalEvent(rest.slice(sep + 1), parseInt(rest.slice(0, sep), 10))
      break
    }
    case 'app': helper.call('launch', { path: rest }).catch(() => shell.openPath(rest)); break
    case 'window': helper.call('focus', { hwnd: rest }).catch(() => {}); break
    case 'setting': shell.openExternal(rest); break
    case 'web': shell.openExternal(`https://duckduckgo.com/?q=${encodeURIComponent(rest)}`); break
    case 'own':
      if (rest === 'settings') openSettings()
      else if (rest === 'lock') helper.call('lock').catch(() => {})
      else if (rest === 'screenshot') shell.openExternal('ms-screenclip:')
      else if (rest === 'quit') app.quit()
      break
  }
}

function addLocalEvent(title: string, start: number) {
  saved.localEvents.push({ id: `local-${Date.now()}`, title, start, end: start + 3600000, allDay: false, source: 'local' })
  persist()
  refreshEvents()
  toast(`Added ${title}`)
}

function applySettings(next: Settings, prev: Settings) {
  if (next.position !== prev.position) placeBar()
  if (next.hideTaskbar !== prev.hideTaskbar) helper.call('taskbar', { hide: next.hideTaskbar }).catch(() => {})
  if (next.launchAtLogin !== prev.launchAtLogin) app.setLoginItemSettings({ openAtLogin: next.launchAtLogin })
  if (next.city !== prev.city || next.units !== prev.units) refreshWeather()
  if (next.calendars.join() !== prev.calendars.join()) refreshCalendars()
  if (next.lyrics !== prev.lyrics) update({ lyrics: [] })
}

const handlers: Record<string, (a: any, win: BrowserWindow | null) => unknown> = {
  mouse: ({ capture }, win) => win?.setIgnoreMouseEvents(!capture, { forward: true }),
  focusWindow: ({ hwnd }) => {
    const w = state.windows.find((x) => x.hwnd === hwnd)
    return helper.call(w?.active ? 'minimize' : 'focus', { hwnd })
  },
  media: ({ action }) => helper.call('media', { action }),
  volume: async (a) => { const v = await helper.call<AppState['volume']>('volume', a); if (v) update({ volume: v }) },
  timerStart: ({ seconds, label }) => startTimer(seconds, label ?? 'Timer'),
  timerCancel: () => update({ timer: null }),
  todoAdd: ({ text }) => { update({ todos: [...state.todos, { id: String(Date.now()), text, done: false }] }); persist() },
  todoToggle: ({ id }) => { update({ todos: state.todos.map((t) => (t.id === id ? { ...t, done: !t.done } : t)) }); persist() },
  todoRemove: ({ id }) => { update({ todos: state.todos.filter((t) => t.id !== id) }); persist() },
  eventAdd: ({ title, start }) => addLocalEvent(title, start),
  stashAdd: ({ paths }) => { update({ stash: [...new Set([...state.stash, ...paths])] }); persist() },
  stashRemove: ({ path }) => { update({ stash: state.stash.filter((p) => p !== path) }); persist() },
  stashOpen: ({ path }) => shell.openPath(path),
  settingsSet: ({ patch }) => {
    const prev = state.settings
    update({ settings: { ...prev, ...patch } })
    persist()
    applySettings(state.settings, prev)
  },
  openSettings: () => openSettings(),
  openLauncher: () => toggleLauncher(),
  openUri: ({ uri }) => shell.openExternal(uri),
  lock: () => helper.call('lock'),
  launcherSearch: ({ query }) => search(query, apps, state.windows),
  launcherRun: ({ id }) => runLauncherResult(id),
  launcherHide: () => launcher?.hide(),
  switcherPick: ({ index }) => closeSwitcher(true, index),
  getState: () => state,
}

// ---------- Background refreshes ----------

async function refreshWeather() {
  try { update({ weather: await fetchWeather(state.settings) }) } catch (e) { console.error('weather', e) }
}

async function refreshCalendars() {
  remoteEvents = isWindows || state.settings.calendars.length ? await fetchCalendars(state.settings.calendars) : mockEvents()
  refreshEvents()
}

let lyricsFor = ''
async function refreshLyrics() {
  const m = state.media
  if (!m || !state.settings.lyrics) return
  const key = `${m.artist}\u0001${m.title}`
  if (key === lyricsFor) return
  lyricsFor = key
  update({ lyrics: [] })
  const lines = await fetchLyrics(m.artist, m.title, m.album, m.duration)
  if (lyricsFor === key) update({ lyrics: lines })
}

function tick() {
  const t = state.timer
  if (t && !t.finishedAt && Date.now() >= t.endsAt) {
    update({ timer: { ...t, finishedAt: Date.now() } })
    if (Notification.isSupported()) new Notification({ title: `${t.label} done`, body: 'Casement', silent: false }).show()
  }
  if (t?.finishedAt && Date.now() - t.finishedAt > 15000) update({ timer: null })
}

// ---------- Start ----------

function wireHelper() {
  helper.on('windows', (windows) => update({ windows }))
  helper.on('media', (m) => { update({ media: m ? { ...m, updatedAt: Date.now() } : null }); refreshLyrics() })
  helper.on('system', (s) => {
    update({
      system: { cpu: s.cpu, memory: s.memory, memoryUsedGB: s.memoryUsedGB, cpuHistory: [...state.system.cpuHistory, s.cpu].slice(-24) },
      battery: s.battery,
      volume: s.volume ?? state.volume,
    })
  })
  helper.on('wallpaper', (w) => {
    try { update({ palette: extractPalette(new Uint8Array(Buffer.from(w.rgba, 'base64'))) }) } catch { /* keep the old colours */ }
  })
  helper.on('launcher', () => toggleLauncher())
  helper.on('switcher', onSwitcherEvent)
  helper.on('fullscreen', (on: boolean) => { if (on) bar?.hide(); else bar?.showInactive() })
  helper.on('log', (t) => console.log('[helper]', t))
}

app.whenReady().then(async () => {
  saved = load()
  state = {
    settings: saved.settings,
    windows: [],
    media: null,
    lyrics: [],
    system: { cpu: 0, memory: 0, memoryUsedGB: 0, cpuHistory: [] },
    battery: { present: false, percent: 100, charging: false },
    volume: { level: 0, muted: false },
    weather: null,
    events: [],
    todos: saved.todos,
    timer: null,
    stash: saved.stash,
    palette: fallbackPalette,
    toast: null,
  }

  const exe = isWindows ? helperPath(process.resourcesPath, app.getAppPath()) : null
  helper = exe ? new NativeHelper(exe) : new MockHelper()
  wireHelper()

  ipcMain.handle('invoke', (e, cmd: string, args: unknown) => handlers[cmd]?.(args ?? {}, BrowserWindow.fromWebContents(e.sender)))
  ipcMain.on('stash-drag', (e, path: string) => {
    e.sender.startDrag({ file: path, icon: nativeImage.createFromPath(join(__dirname, 'assets', 'file.png')) })
  })

  createBar()
  createLauncher()
  createSwitcher()

  helper.call('hooks', { launcher: true, switcher: true }).catch(() => {})
  if (state.settings.hideTaskbar) helper.call('taskbar', { hide: true }).catch(() => {})
  helper.call<AppEntry[]>('apps').then((a) => { apps = a ?? [] }).catch(() => {})

  tray = new Tray(nativeImage.createFromPath(join(__dirname, 'assets', 'tray.png')))
  tray.setToolTip('Casement')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open launcher', click: () => toggleLauncher() },
    { label: 'Settings', click: () => openSettings() },
    { type: 'separator' },
    { label: 'Quit Casement', click: () => app.quit() },
  ]))
  tray.on('click', () => openSettings())

  refreshWeather()
  refreshCalendars()
  refreshEvents()
  setInterval(refreshWeather, 20 * 60000)
  setInterval(refreshCalendars, 15 * 60000)
  setInterval(tick, 1000)
  // On the first run, open settings so people can set their town and calendars.
  if (!saved.welcomed) {
    saved.welcomed = true
    persist()
    openSettings()
  }
})

app.on('second-instance', () => toggleLauncher())
app.on('window-all-closed', () => { /* the bar keeps running from the tray */ })
// Closing the helper's input makes it put the taskbar back and give up the bar's screen space.
app.on('before-quit', () => helper?.stop())
