import { lineAt } from '../shared/lrc'
import { parseQuickEvent } from '../shared/quickadd'
import type { AppState, CalEvent } from '../shared/types'
import { applyPalette, bridge, fmtClock, fmtTime, h } from './bridge'
import { icon, weatherIcon, weatherWord } from './icons'
import { initGlass } from './glass'
import { byId, type Ctx } from './widgets'

let s: AppState
const root = document.getElementById('root')!
const left = document.getElementById('left')!
const right = document.getElementById('right')!
const pill = document.getElementById('pill')!
const panel = document.getElementById('panel')!
const popover = document.getElementById('popover')!
const DAY = 86400000

// ---------- Helpers ----------

const now = () => Date.now()
const h24 = () => s.settings.clock24h

function mediaPosition(): number {
  const m = s.media
  if (!m) return 0
  return Math.min(m.duration || Infinity, m.position + (m.playing ? (now() - m.updatedAt) / 1000 : 0))
}

function nextEvent(): CalEvent | undefined {
  return s.events.find((e) => !e.allDay && e.start > now() - 5 * 60000 && e.start - now() <= 30 * 60000)
}

function untilText(t: number): string {
  const mins = Math.round((t - now()) / 60000)
  if (mins <= 0) return 'now'
  return mins < 60 ? `in ${mins} min` : `in ${Math.floor(mins / 60)} h ${mins % 60} min`
}

function ring(fraction: number, size = 20): string {
  const r = size / 2 - 2.5, c = 2 * Math.PI * r
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="transform:rotate(-90deg)"><circle class="track" cx="${size / 2}" cy="${size / 2}" r="${r}"/><circle class="fill" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - fraction)}"/></svg>`
}

function spark(values: number[]): string {
  const v = values.length > 1 ? values : [0, 0]
  const pts = v.map((x, i) => `${((i / (v.length - 1)) * 40).toFixed(1)},${(13 - (x / 100) * 12).toFixed(1)}`)
  return `<svg class="spark" viewBox="0 0 40 14"><path d="M${pts.join(' L')}"/></svg>`
}

function batteryGlyph(percent: number, charging: boolean): HTMLElement {
  return h('span', { class: `battery ${percent <= 15 && !charging ? 'low' : ''}`, html: `<span class="shell"><i style="width:${Math.max(8, percent)}%"></i></span><span class="tip"></span>${charging ? icon('bolt', 12) : ''}` })
}

// Replaces only the children whose markup changed, so a button under the pointer survives a refresh.
// New children animate in (staggered); changed ones play a short update.
function patch(container: HTMLElement, nodes: HTMLElement[]) {
  nodes.forEach((n, i) => {
    n.dataset.sig ??= n.outerHTML
    const old = container.children[i] as HTMLElement | undefined
    if (old?.dataset.sig === n.dataset.sig) return
    if (old) {
      // Only a changed figure ticks; a different widget in this slot enters instead.
      n.classList.add(old.title === n.title ? 'upd' : 'enter')
      old.replaceWith(n)
    } else {
      n.classList.add('enter')
      n.style.animationDelay = `${i * 45}ms`
      container.append(n)
    }
  })
  while (container.children.length > nodes.length) container.lastElementChild!.remove()
  const slot = container.querySelector('[data-slot=add]')
  if (slot && addInput.parentElement !== slot) slot.append(addInput)
}

// Moving parts (song progress, lyrics, timer countdowns) update in place between renders.
function tickLive() {
  const pos = mediaPosition()
  const m = s.media
  for (const el of document.querySelectorAll<HTMLElement>('[data-live]')) {
    const kind = el.dataset.live
    if (kind === 'progress' && m) el.style.width = `${m.duration ? (pos / m.duration) * 100 : 0}%`
    else if (kind === 'pos') el.textContent = fmtClock(pos)
    else if (kind === 'lyric') el.textContent = s.settings.lyrics && s.lyrics.length ? lineAt(s.lyrics, pos + 0.3) : ''
    else if (kind === 'clock') el.textContent = fmtTime(now(), h24())
    else if (kind === 'timer' && s.timer) el.textContent = fmtClock((s.timer.endsAt - now()) / 1000)
  }
}

// ---------- Islands ----------

const widgets: Record<string, () => HTMLElement | null> = {
  system: () => h('div', { class: 'island surface', 'data-hit': true, title: 'Processor' },
    h('span', { html: icon('cpu', 15) }), h('span', { class: 'num' }, `${s.system.cpu}%`), h('span', { html: spark(s.system.cpuHistory) })),

  memory: () => h('div', { class: 'island surface', 'data-hit': true, title: 'Memory' },
    h('span', { html: icon('memory', 15) }), h('span', { class: 'num' }, `${s.system.memory}%`),
    h('span', { class: 'sub num' }, `${s.system.memoryUsedGB.toFixed(1)} GB`),
    h('span', { class: 'meter', html: `<i style="width:${s.system.memory}%"></i>` })),

  battery: () => !s.battery.present ? null : h('div', { class: 'island surface', 'data-hit': true, title: 'Battery' },
    batteryGlyph(s.battery.percent, s.battery.charging), h('span', { class: 'num' }, `${s.battery.percent}%`)),

  clock: () => {
    const d = new Date()
    return h('div', { class: 'island surface', 'data-hit': true, 'data-pop': 'calendar' },
      h('span', { class: 'sub' }, d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' })),
      h('span', { class: 'num' }, fmtTime(d, h24())))
  },

  weather: () => {
    const w = s.weather
    if (!w) return h('div', { class: 'island surface', 'data-hit': true, onclick: () => bridge().invoke('openSettings') }, h('span', { html: icon('cloudsun', 15) }), h('span', { class: 'sub' }, 'Set your town'))
    return h('div', { class: 'island surface', 'data-hit': true, 'data-pop': 'weather' }, h('span', { html: icon(weatherIcon(w.code), 16) }), h('span', { class: 'num' }, `${w.temperature}°`))
  },

  apps: () => {
    const box = h('div', { class: 'island surface apps', 'data-hit': true })
    box.append(h('button', { class: 'app start', title: 'Search apps, files and settings', html: icon('logo', 18), onclick: () => bridge().invoke('openLauncher') }))
    for (const w of s.windows) {
      box.append(h('button', {
        class: `app ${w.active ? 'active' : ''} ${w.minimized ? 'minimized' : ''}`,
        title: w.title,
        onclick: () => bridge().invoke('focusWindow', { hwnd: w.hwnd }),
      }, w.icon ? h('img', { src: w.icon, alt: '' }) : h('span', { html: icon('window', 18) })))
    }
    return box
  },

  launcher: () => h('button', { class: 'island surface', 'data-hit': true, html: icon('search', 15), onclick: () => bridge().invoke('openLauncher') }),

  quick: () => h('div', { class: 'island surface', 'data-hit': true, 'data-pop': 'quick' },
    h('span', { html: icon(s.volume.muted ? 'mute' : 'volume', 15) }),
    h('span', { class: 'num' }, s.volume.muted ? 'Muted' : `${Math.round(s.volume.level * 100)}%`)),

  worldclock: () => h('div', { class: 'island surface', 'data-hit': true },
    h('span', { html: icon('globe', 15) }), h('span', {}, s.settings.worldClock.label),
    h('span', { class: 'num' }, fmtTime(now(), h24(), s.settings.worldClock.timeZone))),
}

// ---------- Library widgets (see widgets.ts) ----------

const wdata = new Map<string, { data: any; at: number; busy: boolean; cfg: string }>()

function ctx(id: string): Ctx {
  const getText = async (url: string, headers?: Record<string, string>) => {
    const r = await bridge().invoke<{ status: number; body: string }>('httpGet', { url, headers })
    if (!r || r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r?.status}`)
    return r.body
  }
  return {
    s, id, cfg: s.settings.widgets?.[id] ?? {},
    text: getText,
    get: async (url, headers) => JSON.parse(await getText(url, headers)),
    ping: (host) => bridge().invoke<number | null>('ping', { host }),
    act: (what, args) => { bridge().invoke('winAction', { what, ...args }) },
    call: (cmd, args) => bridge().invoke(cmd, args),
  }
}

function libraryIsland(id: string): HTMLElement | null {
  const def = byId.get(id)
  if (!def?.view) return null
  let v = null
  try { v = def.view(ctx(id), wdata.get(id)?.data) } catch { v = null }
  v ??= { icon: def.load ? 'timer' : 'app', text: def.load ? '…' : '—' }
  return h('div', {
    class: `island surface ${def.click ? 'clickable' : ''}`, 'data-hit': true, 'data-pop': def.detail ? `w:${id}` : undefined, title: def.detail ? undefined : def.name,
    onclick: def.click ? () => { def.click!(ctx(id)); renderIslands() } : undefined,
    oncontextmenu: def.menu ? (e: Event) => { e.preventDefault(); def.menu!(ctx(id)); renderIslands() } : undefined,
  },
    h('span', { html: icon(v.icon, 15) }), h('span', { class: 'num' }, v.text), v.sub ? h('span', { class: 'sub' }, v.sub) : null,
    v.meter != null ? h('span', { class: 'meter', html: `<i style="width:${Math.min(100, Math.max(0, v.meter))}%"></i>` }) : null)
}

async function loadWidgets() {
  if (!s) return
  for (const id of [...s.settings.left, ...s.settings.right]) {
    const def = byId.get(id)
    if (!def?.load) continue
    const cfg = s.settings.widgets?.[id] ?? {}
    const key = JSON.stringify(cfg)
    const e = wdata.get(id) ?? { data: undefined, at: 0, busy: false, cfg: key }
    if (e.cfg !== key) { e.cfg = key; e.at = 0 }
    wdata.set(id, e)
    const every = (id.startsWith('custom') && Number(cfg.every) > 0 ? Number(cfg.every) * 60 : def.every ?? 300) * 1000
    if (e.busy || Date.now() - e.at < every) continue
    e.busy = true
    try { e.data = await def.load(ctx(id)) } catch { /* keep the last figure */ }
    e.at = Date.now()
    e.busy = false
    renderIslands()
  }
}
setInterval(loadWidgets, 5000)
// Widgets that count seconds in the page redraw every second.
setInterval(() => { if (s && [...s.settings.left, ...s.settings.right].some((id) => id === 'stopwatch' || id === 'breaks')) renderIslands() }, 1000)

function renderIslands() {
  for (const [el, ids] of [[left, s.settings.left], [right, s.settings.right]] as const) {
    patch(el, ids.map((id) => (widgets[id] ? widgets[id]() : libraryIsland(id))).filter((x): x is HTMLElement => !!x))
  }
  fitPill()
  reportHits()
}

// The pill stays centred, so it may only grow as far as the nearer group of islands.
function fitPill() {
  const mid = window.innerWidth / 2
  const lastLeft = left.lastElementChild?.getBoundingClientRect().right ?? 0
  const firstRight = right.firstElementChild?.getBoundingClientRect().left ?? window.innerWidth
  const room = 2 * Math.min(mid - lastLeft, firstRight - mid) - 16
  pill.style.maxWidth = `${Math.max(140, Math.min(460, room))}px`
  pill.style.minWidth = `${Math.min(210, Math.max(120, room))}px`
}
window.addEventListener('resize', () => s && renderIslands())

// ---------- Pill ----------

function renderPill() {
  const t = now()
  const ev = nextEvent()
  const timer = s.timer
  const m = s.media
  let cls = ''
  let content: (Node | string)[] = []

  if (s.toast && t - s.toast.at < 2500) {
    content = [h('span', { class: 'glyph', html: icon('check', 13) }), h('span', { class: 'label' }, s.toast.text)]
    cls = 'toast'
  } else if (s.code && t - s.code.at < 5 * 60000) {
    const v = s.code.value
    const spaced = v.length === 6 ? `${v.slice(0, 3)} ${v.slice(3)}` : v
    content = [h('span', { class: 'glyph', html: icon('key', 13) }), h('span', { class: 'label num code' }, spaced), h('span', { class: 'trail num' }, `${s.code.app ? s.code.app + ' · ' : ''}${fmtClock((s.code.at + 5 * 60000 - t) / 1000)}`)]
    cls = 'alert'
  } else if (s.notice && t - s.notice.at < 6000) {
    content = [h('span', { class: 'glyph', html: icon('message', 13) }), h('span', { class: 'label notice' }, h('b', {}, s.notice.title), ' ', s.notice.body), h('span', { class: 'trail' }, s.notice.app)]
  } else if (timer?.finishedAt) {
    content = [h('span', { class: 'glyph', html: icon('timer', 13) }), h('span', { class: 'label' }, `${timer.label} done`), h('span', { class: 'trail' }, 'Dismiss')]
    cls = 'alert'
  } else if (ev) {
    content = [h('span', { class: 'glyph', html: icon('calendar', 13) }), h('span', { class: 'label' }, ev.title), h('span', { class: 'trail num' }, untilText(ev.start))]
    cls = ev.start - t < 5 * 60000 ? 'alert' : ''
  } else if (timer) {
    const left = (timer.endsAt - t) / 1000
    content = [h('span', { html: ring(1 - left / timer.duration, 22) }), h('span', { class: 'label' }, timer.label), h('span', { class: 'trail num' }, fmtClock(left))]
  } else if (m && m.playing) {
    const line = s.settings.lyrics && s.lyrics.length ? lineAt(s.lyrics, mediaPosition() + 0.3) : ''
    content = [
      m.cover ? h('img', { class: 'cover', src: m.cover, alt: '' }) : h('span', { class: 'glyph', html: icon('play', 12) }),
      line ? h('span', { class: 'label lyric', key: line }, line) : h('span', { class: 'label' }, m.title),
      h('span', { class: 'eq on', html: '<i></i><i></i><i></i><i></i>' }),
    ]
  } else {
    content = [h('span', { class: 'label num' }, fmtTime(t, h24()))]
    cls = 'rest'
  }

  const key = cls + '|' + content.map((c) => (c instanceof HTMLElement ? c.outerHTML : String(c))).join('')
  if (pill.dataset.key === key) return
  // The content animates in only when the pill shows something else, not on every clock tick.
  const kind = cls + '|' + (content[1] instanceof HTMLElement ? content[1].className : '')
  const sameKind = pill.dataset.kind === kind
  pill.dataset.key = key
  pill.dataset.kind = kind
  const from = pill.offsetWidth
  pill.className = `surface ${cls}`
  pill.replaceChildren(...content)
  if (sameKind) { for (const c of pill.children) (c as HTMLElement).style.animation = 'none'; return }
  // Grow or shrink smoothly to the new content's width.
  pill.style.width = ''
  const to = pill.offsetWidth
  if (from && from !== to) {
    pill.style.width = `${from}px`
    void pill.offsetWidth
    pill.style.width = `${to}px`
    pill.addEventListener('transitionend', () => { pill.style.width = ''; fitPill(); reportHits() }, { once: true })
  }
  reportHits()
}

pill.addEventListener('click', () => {
  const t = now()
  if (s.code && t - s.code.at < 5 * 60000) bridge().invoke('codeCopy')
  else if (s.notice && t - s.notice.at < 6000) bridge().invoke('dismiss')
  else if (s.timer?.finishedAt) bridge().invoke('timerCancel')
})

// ---------- Panel under the pill ----------

const addInput = h('input', { class: 'add', placeholder: 'Add to today: Dentist 3pm, or a thing to do' })
// The bar window cannot take focus (so clicking it leaves your app in front), except while typing here.
addInput.addEventListener('mousedown', () => { bridge().invoke('barKeyboard', { on: true }).then(() => addInput.focus()) })
// Once typing ends, the panel closes if the pointer has already left it.
addInput.addEventListener('blur', () => { bridge().invoke('barKeyboard', { on: false }); track(lastX, lastY) })
// Emptying the field counts as done typing, so the panel can close if the pointer already left.
addInput.addEventListener('input', () => { if (!addInput.value.trim()) track(lastX, lastY) })
addInput.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !addInput.value.trim()) return
  const text = addInput.value.trim()
  const ev = parseQuickEvent(text)
  if (ev) bridge().invoke('eventAdd', ev)
  else bridge().invoke('todoAdd', { text })
  addInput.value = ''
})

function playerCard(): HTMLElement | null {
  const m = s.media
  if (!m) return null
  const card = h('div', { class: `card ${m.cover ? 'player-card' : ''}` },
    h('div', { class: 'player' },
      m.cover ? h('img', { src: m.cover, alt: '' }) : h('div', { class: 'card', html: icon('play', 24) }),
      h('div', {},
        h('div', { class: 't' }, m.title),
        h('div', { class: 'a' }, [m.artist, m.app].filter(Boolean).join(' · ')),
        h('div', { class: 'progress', html: '<i data-live="progress"></i>' }),
        h('div', { class: 'times num' }, h('span', { 'data-live': 'pos' }), h('span', {}, m.duration ? fmtClock(m.duration) : '')))),
    h('div', { class: 'controls' },
      h('button', { html: icon('prev', 16), title: 'Previous', onclick: () => bridge().invoke('media', { action: 'previous' }) }),
      h('button', { class: 'main', html: icon(m.playing ? 'pause' : 'play', 16), title: m.playing ? 'Pause' : 'Play', onclick: () => bridge().invoke('media', { action: 'toggle' }) }),
      h('button', { html: icon('next', 16), title: 'Next', onclick: () => bridge().invoke('media', { action: 'next' }) })),
    s.settings.lyrics && s.lyrics.length ? h('div', { class: 'lyrics-line', 'data-live': 'lyric' }) : null)
  if (m.cover) card.style.setProperty('--cover', `url("${m.cover}")`)
  return card
}

const focusing = () => !!s.timer && !s.timer.finishedAt && s.timer.label === 'Focus'

function timerCard(): HTMLElement {
  const t = s.timer
  const card = h('div', { class: 'card' }, h('h4', { html: `${icon('timer', 12)} Timer` }))
  if (focusing()) card.append(h('div', { class: 'drop-hint' }, 'Free again when your focus session ends.'))
  else if (t && !t.finishedAt) {
    card.append(
      h('div', { class: 'timer-ring' }, h('span', { html: ring(Math.max(0, 1 - (t.endsAt - now()) / 1000 / t.duration), 46) }), h('div', { class: 'big num', 'data-live': 'timer' })),
      h('div', { class: 'chips', style: { marginTop: '8px' } }, h('button', { class: 'chip', onclick: () => bridge().invoke('timerCancel') }, 'Cancel')))
  } else {
    card.append(h('div', { class: 'chips' }, ...[1, 5, 10, 25].map((m) =>
      h('button', { class: 'chip', onclick: () => bridge().invoke('timerStart', { seconds: m * 60, label: 'Timer' }) }, `${m} min`))))
  }
  return card
}

// A focus session: a countdown that holds notifications back from the pill until it ends.
function focusCard(): HTMLElement {
  const t = s.timer
  const card = h('div', { class: 'card focus-card' }, h('h4', { html: `${icon('eye', 12)} Focus` }))
  if (focusing()) {
    card.classList.add('on')
    card.append(
      h('div', { class: 'timer-ring' }, h('span', { html: ring(Math.max(0, 1 - (t!.endsAt - now()) / 1000 / t!.duration), 46) }), h('div', { class: 'big num', 'data-live': 'timer' })),
      h('div', { class: 'chips', style: { marginTop: '8px' } },
        h('span', { class: 'dim', style: { fontSize: '11.5px' } }, 'Notifications held'),
        h('button', { class: 'chip', onclick: () => bridge().invoke('timerCancel') }, 'End')))
  } else {
    card.append(
      h('div', { class: 'drop-hint', style: { marginBottom: '8px' } }, 'Quiet the pill and count down.'),
      h('div', { class: 'chips' }, ...[25, 50].map((m) =>
        h('button', { class: 'chip', onclick: () => bridge().invoke('timerStart', { seconds: m * 60, label: 'Focus' }) }, `${m} min`))))
  }
  return card
}

function ago(at: number): string {
  const m = Math.round((now() - at) / 60000)
  return m < 1 ? 'now' : m < 60 ? `${m} min` : `${Math.round(m / 60)} h`
}

function notificationsCard(): HTMLElement {
  const card = h('div', { class: 'card' }, h('h4', { html: `${icon('bell', 12)} Notifications` },
    s.notices.length ? h('button', { class: 'clear', onclick: () => bridge().invoke('noticesClear') }, 'Clear') : ''))
  if (!s.accounts.notifications) card.append(h('div', { class: 'drop-hint' }, 'Windows does not let Casement read notifications on this PC.'))
  else if (!s.notices.length) card.append(h('div', { class: 'drop-hint' }, 'Nothing new.'))
  else card.append(...s.notices.slice(0, 4).map((n) => h('div', { class: 'note' },
    h('div', { class: 'note-top' }, h('b', {}, n.app), h('span', { class: 'dim num' }, ago(n.at))),
    h('div', { class: 'note-title' }, n.title),
    n.body ? h('div', { class: 'note-body dim' }, n.body) : '')))
  return card
}

// The top of the panel: a greeting, the time, and what is next today.
function greetingCard(): HTMLElement {
  const t = now()
  const hour = new Date(t).getHours()
  const part = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const endOfDay = new Date(t).setHours(24, 0, 0, 0)
  const next = s.events.find((e) => !e.allDay && e.start > t && e.start < endOfDay)
  const mins = next ? Math.round((next.start - t) / 60000) : 0
  return h('div', { class: 'greeting' },
    h('div', {}, h('div', { class: 'hello' }, part), h('div', { class: 'next dim' },
      next ? `${next.title} ${mins < 60 ? `in ${mins} min` : `at ${fmtTime(next.start, h24())}`}` : 'Nothing else today')),
    h('div', { class: 'clock num', 'data-live': 'clock' }, fmtTime(t, h24())))
}

function calendarCard(): HTMLElement {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const start = new Date(today)
  start.setDate(today.getDate() - ((today.getDay() + 6) % 7))
  const week = h('div', { class: 'week' })
  for (let i = 0; i < 7; i++) {
    const d = new Date(start)
    d.setDate(start.getDate() + i)
    const count = s.events.filter((e) => e.start >= d.getTime() && e.start < d.getTime() + DAY).length
    week.append(h('div', { class: d.getTime() === today.getTime() ? 'today' : '' },
      h('div', { class: 'd' }, d.toLocaleDateString('en-GB', { weekday: 'narrow' })),
      h('div', { class: 'n num' }, String(d.getDate())),
      h('div', { class: 'dots', html: '<i></i>'.repeat(Math.min(count, 3)) })))
  }
  const upcoming = s.events.filter((e) => e.end > now() && e.start < today.getTime() + 2 * DAY)
  const card = h('div', { class: 'card' }, h('h4', { html: `${icon('calendar', 12)} ${today.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}` }), week)
  for (const e of upcoming.slice(0, 3)) {
    const isToday = e.start < today.getTime() + DAY
    card.append(h('div', { class: `event ${e.start - now() < 30 * 60000 ? 'soon' : ''}` },
      h('span', { class: 'when num' }, (isToday ? '' : new Date(e.start).toLocaleDateString('en-GB', { weekday: 'short' }) + ' ') + (e.allDay ? 'All day' : fmtTime(e.start, h24()))),
      h('span', { class: 'what' }, e.title)))
  }
  if (upcoming.length > 3) card.append(h('div', { class: 'more' }, `${upcoming.length - 3} more`))
  if (!upcoming.length) card.append(h('div', { class: 'more' }, 'Nothing else today'))
  card.append(h('div', { 'data-slot': 'add' }))
  return card
}

function todosCard(): HTMLElement | null {
  if (!s.todos.length) return null
  return h('div', { class: 'card' }, h('h4', { html: `${icon('check', 12)} To-dos` }),
    ...s.todos.map((t) => h('div', { class: `todo ${t.done ? 'done' : ''}` },
      h('button', { class: 'box', html: t.done ? icon('check', 12) : '', onclick: () => bridge().invoke('todoToggle', { id: t.id }) }),
      h('span', {}, t.text),
      h('button', { class: 'rm', html: icon('x', 12), title: 'Remove', onclick: () => bridge().invoke('todoRemove', { id: t.id }) }))))
}

function stashCard(): HTMLElement {
  const card = h('div', { class: 'card' }, h('h4', { html: `${icon('file', 12)} Stash` }))
  if (!s.stash.length) card.append(h('div', { class: 'drop-hint' }, 'Drop files on the pill to keep them here. Click one to find it, double-click to open it.'))
  else card.append(h('div', { class: 'stash' }, ...s.stash.map((p) => {
    const name = p.split(/[\\/]/).pop()!
    return h('div', {
      class: 'file', title: `${p}\nClick to show in its folder, double-click to open`,
      onclick: () => bridge().invoke('stashReveal', { path: p }),
      ondblclick: () => bridge().invoke('stashOpen', { path: p }),
    }, h('span', { html: icon('file', 13) }), h('span', {}, name),
      h('button', { html: icon('x', 11), title: 'Remove', onclick: () => bridge().invoke('stashRemove', { path: p }) }))
  })))
  return card
}

const stack = h('div', { class: 'stack' })
panel.append(stack)

// A panel's solid area follows its size, which changes as cards arrive or grow.
const resized = new ResizeObserver(() => reportHits())
resized.observe(panel)
resized.observe(popover)

function renderPanel() {
  if (!panel.classList.contains('open')) return
  const keepFocus = document.activeElement === addInput
  const cards = [greetingCard(), playerCard(), h('div', { class: 'row2' }, timerCard(), focusCard()), stashCard(), todosCard(), notificationsCard(), calendarCard()]
  patch(stack, cards.filter((c): c is HTMLElement => !!c))
  if (keepFocus) addInput.focus()
  tickLive()
}

// ---------- Popovers under islands ----------

function quickPopover(): HTMLElement {
  const vol = h('input', { type: 'range', min: '0', max: '100', value: String(Math.round(s.volume.level * 100)) })
  const level = h('span', { class: 'num dim' }, vol.value)
  vol.addEventListener('input', () => { level.textContent = vol.value; bridge().invoke('volume', { level: Number(vol.value) / 100 }) })
  vol.addEventListener('pointerdown', () => { sliding = true })
  // The drag can end anywhere, even outside the bar.
  window.addEventListener('pointerup', () => { sliding = false }, { once: true, capture: true })
  window.addEventListener('blur', () => { sliding = false }, { once: true })
  const tile = (ico: string, label: string, fn: () => void, on?: boolean) => h('button', { class: `tile ${on ? 'on' : ''}`, onclick: fn, html: `${icon(ico, 18)}<span>${label}</span>` })
  const uri = (u: string) => () => bridge().invoke('openUri', { uri: u })
  // A radio tile switches the radio itself; where this PC lacks it, the tile opens its Settings page.
  const toggle = (ico: string, label: string, what: 'wifi' | 'bluetooth', page: string) => {
    const on = s.quick[what]
    return on == null ? tile(ico, label, uri(page)) : tile(ico, label, () => bridge().invoke('quickToggle', { what }), on)
  }
  // Brightness, for screens that accept it. Monitors take a moment per change, so a drag sends at most
  // one level every 150 ms and the final one on release.
  let bright: HTMLElement | null = null
  if (s.extra.brightness != null) {
    const b = h('input', { type: 'range', min: '0', max: '100', value: String(s.extra.brightness) })
    const shown = h('span', { class: 'num dim' }, b.value)
    let last = 0
    const send = () => { last = Date.now(); bridge().invoke('winAction', { what: 'brightness', level: Number(b.value) }) }
    b.addEventListener('input', () => { shown.textContent = b.value; if (Date.now() - last > 150) send() })
    b.addEventListener('change', send)
    b.addEventListener('pointerdown', () => { sliding = true })
    bright = h('div', { class: 'slider' }, h('span', { html: icon('sun', 16) }), b, shown)
  }
  const act = (what: string) => () => bridge().invoke('winAction', { what })
  return h('div', {},
    h('div', { class: 'slider' },
      h('button', { html: icon(s.volume.muted ? 'mute' : 'volume', 16), title: 'Mute', onclick: () => bridge().invoke('volume', { muted: !s.volume.muted }) }), vol,
      level),
    bright,
    h('div', { class: 'tiles' },
      toggle('wifi', 'Wi-Fi', 'wifi', 'ms-settings:network-wifi'),
      toggle('bluetooth', 'Bluetooth', 'bluetooth', 'ms-settings:bluetooth'),
      tile('volume', 'Output', () => bridge().invoke('audioPicker')),
      // Windows ignores Night light changes made outside Settings, so this tile opens it.
      tile('moon', 'Night light', uri('ms-settings:nightlight')),
      tile('sun', 'Dark mode', act('dark'), !!s.extra.dark),
      s.extra.micMuted == null ? tile('mute', 'No mic', () => {}) : tile(s.extra.micMuted ? 'mute' : 'volume', s.extra.micMuted ? 'Mic off' : 'Mic on', act('mic'), !s.extra.micMuted),
      tile('eye', 'Keep awake', act('keepAwake'), !!s.extra.keepAwake),
      tile('snip', 'Screenshot', uri('ms-screenclip:')),
      tile('lock', 'Lock', () => bridge().invoke('lock')),
    ),
    h('div', { class: 'chips', style: { marginTop: '10px', justifyContent: 'space-between' } },
      s.battery.present ? h('span', { class: 'chip' }, batteryGlyph(s.battery.percent, s.battery.charging), `${s.battery.percent}%`) : h('span'),
      h('button', { class: 'chip', html: `${icon('gear', 13)} Casement settings`, onclick: () => bridge().invoke('openSettings') })))
}

function weatherPopover(): HTMLElement | null {
  const w = s.weather
  if (!w) return null
  return h('div', {},
    h('div', { class: 'weather-now' },
      h('div', {}, h('div', { class: 'dim', style: { fontSize: '12px', fontWeight: '600' } }, w.place), h('div', { class: 'big num', style: { fontSize: '40px', marginTop: '4px' } }, `${w.temperature}°`)),
      h('span', { html: icon(weatherIcon(w.code), 40) })),
    h('div', { class: 'dim', style: { fontSize: '12px', marginTop: '4px' } }, `${weatherWord(w.code)} · H ${w.high}° L ${w.low}°`),
    rangeBars(w.daily))
}

function rangeBars(days: { date: string; code: number; high: number; low: number }[]): HTMLElement {
  const min = Math.min(...days.map((d) => d.low)), max = Math.max(...days.map((d) => d.high))
  const span = Math.max(1, max - min)
  return h('div', { style: { marginTop: '10px' } }, ...days.map((d, i) => {
    const left = ((d.low - min) / span) * 100, width = Math.max(4, ((d.high - d.low) / span) * 100)
    // The colour runs over the whole week's range, so a warm day shows warm colours.
    const bar = h('i', { style: { left: `${left}%`, width: `${width}%` } })
    bar.style.setProperty('--scale', `${(100 / width) * 100}%`)
    bar.style.setProperty('--offset', `${(left / Math.max(1, 100 - width)) * 100}%`)
    return h('div', { class: 'range' },
      h('span', { class: 'dim' }, i === 0 ? 'Today' : new Date(d.date + 'T12:00').toLocaleDateString('en-GB', { weekday: 'short' })),
      h('span', { html: icon(weatherIcon(d.code), 16) }),
      h('span', { class: 'lo num' }, `${d.low}°`), h('span', { class: 'track' }, bar), h('span', { class: 'num' }, `${d.high}°`))
  }))
}

function widgetPopover(id: string): HTMLElement | null {
  const def = byId.get(id)
  if (!def?.detail) return null
  const lines = def.detail(ctx(id), wdata.get(id)?.data)
  return h('div', {}, h('h4', { class: 'pop-title' }, def.name),
    ...(lines.length ? lines.map((l) => h('div', { class: 'line' }, h('span', {}, l.left), l.right ? h('span', { class: 'dim num' }, l.right) : null)) : [h('div', { class: 'dim' }, 'Nothing yet')]))
}

let sliding = false
let popKind: string | null = null
let popAnchor: HTMLElement | null = null

function renderPopover() {
  // Islands are rebuilt when their figures change (the volume island while you drag its slider), so
  // follow the current island of this kind rather than the one that opened the popover.
  if (popKind && !popAnchor?.isConnected) popAnchor = document.querySelector<HTMLElement>(`[data-pop="${CSS.escape(popKind)}"]`)
  if (!popKind || !popAnchor || sliding) return
  const body = popKind === 'quick' ? quickPopover() : popKind === 'weather' ? weatherPopover() : popKind.startsWith('w:') ? widgetPopover(popKind.slice(2)) : calendarCard()
  if (!body) return
  const keepFocus = document.activeElement === addInput
  patch(popover, [body])
  if (keepFocus) addInput.focus()
  const r = popAnchor.getBoundingClientRect()
  const width = popKind === 'calendar' ? 340 : 300
  popover.style.width = `${width}px`
  popover.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, r.left + r.width / 2 - width / 2))}px`
}

// ---------- Hover and click-through ----------

// Rust lets clicks through everywhere except these rectangles, so they must follow the layout.
let lastHits = ''
function reportHits() {
  requestAnimationFrame(() => {
    const rects = [...document.querySelectorAll<HTMLElement>('[data-hit]')]
      .filter((el) => !el.classList.contains('panel') || el.classList.contains('open'))
      .map((el) => {
        const r = el.getBoundingClientRect()
        // An open panel also claims the gap between it and the bar, so the pointer stays inside
        // on its way down from the pill or island that opened it.
        if (el.classList.contains('panel') && !root.classList.contains('bottom')) return [r.x, 0, r.width, r.bottom].map((v) => Math.round(v))
        if (el.classList.contains('panel')) return [r.x, r.y, r.width, window.innerHeight - r.y].map((v) => Math.round(v))
        return [r.x, r.y, r.width, r.height].map((v) => Math.round(v))
      })
      .filter((r) => r[2] > 0 && r[3] > 0)
    const key = JSON.stringify(rects)
    if (key === lastHits) return
    lastHits = key
    bridge().invoke('hitRects', { rects })
  })
}

let panelTimer: number | undefined
let popTimer: number | undefined

// Marks a panel as just opened while its cards play their entrance.
function flashOpening(el: HTMLElement) {
  el.classList.add('opening')
  clearTimeout(Number(el.dataset.openingTimer))
  el.dataset.openingTimer = String(setTimeout(() => el.classList.remove('opening'), 800))
}

function setPanel(open: boolean) {
  clearTimeout(panelTimer)
  panelTimer = window.setTimeout(() => {
    if (open === panel.classList.contains('open')) return
    // Half-typed text keeps the panel open; an empty field lets it close (and hands focus back).
    if (!open && document.activeElement === addInput) {
      if (addInput.value.trim() && document.hasFocus()) return
      addInput.blur()
    }
    if (open) panel.style.setProperty('--from-x', `${Math.max(0, (440 - pill.offsetWidth) / 2)}px`)
    panel.classList.toggle('open', open)
    if (open) flashOpening(panel)
    if (open) { setPop(null, null); renderPanel() }
    reportHits()
  }, open ? 140 : 400)
}

function setPop(kind: string | null, anchor: HTMLElement | null) {
  clearTimeout(popTimer)
  const apply = () => {
    if (kind && kind === popKind) {
      popAnchor = anchor
    } else if (kind) {
      popKind = kind
      popAnchor = anchor
      panel.classList.remove('open')
      renderPopover()
      popover.style.setProperty('--from-x', `${Math.max(0, (popover.offsetWidth - anchor!.offsetWidth) / 2)}px`)
      popover.classList.add('open')
      flashOpening(popover)
      reportHits()
    } else {
      // Only typing keeps it open; a clicked tile or button keeps focus too, and must not.
      if (sliding || (popover.contains(document.activeElement) && document.activeElement!.matches('input:not([type=range]), textarea') && document.hasFocus())) return
      popKind = null
      popAnchor = null
      popover.classList.remove('open')
      reportHits()
    }
  }
  if (kind) apply()
  else popTimer = window.setTimeout(apply, 260)
}

let lastX = -1, lastY = -1
// Whether a point is within an open panel or the gap between it and the bar.
function within(el: HTMLElement, x: number, y: number): boolean {
  if (!el.classList.contains('open')) return false
  const r = el.getBoundingClientRect()
  const bottom = root.classList.contains('bottom')
  return x >= r.left && x <= r.right && (bottom ? y >= r.top : y <= r.bottom)
}

// Decides what is hovered from coordinates, so a pointer resting in the gap below the bar, or on an
// island that was just rebuilt, still counts.
function track(x: number, y: number) {
  lastX = x
  lastY = y
  const el = document.elementFromPoint(x, y) as HTMLElement | null
  setPanel(!!el?.closest('#pill, #panel') || within(panel, x, y))
  const anchor = el?.closest<HTMLElement>('[data-pop]')
  if (anchor) setPop(anchor.dataset.pop!, anchor)
  else if (el?.closest('#popover') || within(popover, x, y)) clearTimeout(popTimer)
  else setPop(null, null)
}

document.addEventListener('mousemove', (e) => track(e.clientX, e.clientY))
// Rust watches the cursor itself: the page gets no mouse events until the pointer moves again after
// the bar stops letting clicks through, so Rust reports where it is and when it leaves.
bridge().on('pointer', (p: { x: number; y: number }) => track(p.x, p.y))
bridge().on('pointer-out', () => track(-1, -1))

// Files dropped on the pill or its panel go to the stash.
bridge().on('filedrop', (e: { type: string; paths: string[]; pos: { x: number; y: number } | null }) => {
  const over = !!e.pos && !!(document.elementFromPoint(e.pos.x, e.pos.y) as HTMLElement | null)?.closest('#pill, #panel')
  if (e.type === 'over' || e.type === 'enter') {
    root.classList.toggle('dropping', over)
    if (over) setPanel(true)
  } else {
    root.classList.remove('dropping')
    if (e.type === 'drop' && over && e.paths.length) bridge().invoke('stashAdd', { paths: e.paths })
  }
})

// ---------- Wiring ----------

function render() {
  applyPalette(s)
  root.classList.toggle('bottom', s.settings.position === 'bottom')
  renderIslands()
  renderPill()
  renderPanel()
  renderPopover()
  loadWidgets()
}

initGlass()

bridge().on('state', (next: AppState) => { s = next; render() })
bridge().invoke<AppState>('getState').then((st) => { if (st) { s = st; render() } })

// Clocks, timers, lyrics and the song's progress move on their own.
setInterval(() => {
  if (!s) return
  renderPill()
  tickLive()
}, 250)
setInterval(() => { if (s) renderIslands() }, 15000)
