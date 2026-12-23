import { lineAt } from '../shared/lrc'
import { parseQuickEvent } from '../shared/quickadd'
import type { AppState, CalEvent, WidgetId } from '../shared/types'
import { applyPalette, bridge, fmtClock, fmtTime, h } from './bridge'
import { icon, weatherIcon, weatherWord } from './icons'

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
function patch(container: HTMLElement, nodes: HTMLElement[]) {
  nodes.forEach((n, i) => {
    n.dataset.sig ??= n.outerHTML
    const old = container.children[i] as HTMLElement | undefined
    if (old?.dataset.sig === n.dataset.sig) return
    if (old) old.replaceWith(n)
    else container.append(n)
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
    else if (kind === 'timer' && s.timer) el.textContent = fmtClock((s.timer.endsAt - now()) / 1000)
  }
}

// ---------- Islands ----------

const widgets: Record<WidgetId, () => HTMLElement | null> = {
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

function renderIslands() {
  for (const [el, ids] of [[left, s.settings.left], [right, s.settings.right]] as const) {
    patch(el, ids.map((id) => widgets[id]?.()).filter((x): x is HTMLElement => !!x))
  }
}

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
  pill.dataset.key = key
  pill.className = `surface ${cls}`
  pill.replaceChildren(...content)
}

pill.addEventListener('click', () => {
  if (s.timer?.finishedAt) bridge().invoke('timerCancel')
})

// ---------- Panel under the pill ----------

const addInput = h('input', { class: 'add', placeholder: 'Add to today: Dentist 3pm, or a thing to do' })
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
  return h('div', { class: 'card' },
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
}

function weatherCard(): HTMLElement {
  const w = s.weather
  if (!w) return h('div', { class: 'card' }, h('h4', { html: `${icon('cloudsun', 12)} Weather` }), h('button', { class: 'chip', onclick: () => bridge().invoke('openSettings') }, 'Set your town'))
  return h('div', { class: 'card' },
    h('h4', { html: `${icon(weatherIcon(w.code), 12)} ${w.place}` }),
    h('div', { class: 'weather-now' }, h('span', { class: 'big num' }, `${w.temperature}°`), h('span', { html: icon(weatherIcon(w.code), 30) })),
    h('div', { class: 'dim', style: { marginTop: '6px', fontSize: '12px' } }, `${weatherWord(w.code)} · ${w.high}° / ${w.low}°`))
}

function timerCard(): HTMLElement {
  const t = s.timer
  const card = h('div', { class: 'card' }, h('h4', { html: `${icon('timer', 12)} Timer` }))
  if (t && !t.finishedAt) {
    card.append(
      h('div', { class: 'big num', 'data-live': 'timer' }),
      h('div', { class: 'chips', style: { marginTop: '8px' } }, h('button', { class: 'chip', onclick: () => bridge().invoke('timerCancel') }, 'Cancel')))
  } else {
    card.append(h('div', { class: 'chips' }, ...[1, 5, 10, 25].map((m) =>
      h('button', { class: 'chip', onclick: () => bridge().invoke('timerStart', { seconds: m * 60, label: m === 25 ? 'Focus' : 'Timer' }) }, `${m} min`))))
  }
  return card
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
  if (!s.stash.length) card.append(h('div', { class: 'drop-hint' }, 'Drop files on the pill to keep them here. Drag them out when you need them.'))
  else card.append(h('div', { class: 'stash' }, ...s.stash.map((p) => {
    const name = p.split(/[\\/]/).pop()!
    return h('div', {
      class: 'file', draggable: 'true', title: p,
      ondragstart: (e: DragEvent) => { e.preventDefault(); bridge().startDrag(p) },
      ondblclick: () => bridge().invoke('stashOpen', { path: p }),
    }, h('span', { html: icon('file', 13) }), h('span', {}, name),
      h('button', { html: icon('x', 11), title: 'Remove', onclick: () => bridge().invoke('stashRemove', { path: p }) }))
  })))
  return card
}

const stack = h('div', { class: 'stack' })
panel.append(stack)

function renderPanel() {
  if (!panel.classList.contains('open')) return
  const keepFocus = document.activeElement === addInput
  const cards = [playerCard(), h('div', { class: 'row2' }, weatherCard(), timerCard()), calendarCard(), todosCard(), stashCard()]
  patch(stack, cards.filter((c): c is HTMLElement => !!c))
  if (keepFocus) addInput.focus()
  tickLive()
}

// ---------- Popovers under islands ----------

function quickPopover(): HTMLElement {
  const vol = h('input', { type: 'range', min: '0', max: '100', value: String(Math.round(s.volume.level * 100)) })
  vol.addEventListener('input', () => bridge().invoke('volume', { level: Number(vol.value) / 100 }))
  vol.addEventListener('pointerdown', () => { sliding = true })
  vol.addEventListener('pointerup', () => { sliding = false })
  const tile = (ico: string, label: string, fn: () => void) => h('button', { class: 'tile', onclick: fn, html: `${icon(ico, 18)}<span>${label}</span>` })
  const uri = (u: string) => () => bridge().invoke('openUri', { uri: u })
  return h('div', {},
    h('div', { class: 'slider' },
      h('button', { html: icon(s.volume.muted ? 'mute' : 'volume', 16), title: 'Mute', onclick: () => bridge().invoke('volume', { muted: !s.volume.muted }) }), vol,
      h('span', { class: 'num dim' }, `${Math.round(s.volume.level * 100)}`)),
    h('div', { class: 'tiles' },
      tile('wifi', 'Wi-Fi', uri('ms-settings:network-wifi')),
      tile('bluetooth', 'Bluetooth', uri('ms-settings:bluetooth')),
      tile('volume', 'Output', uri('ms-settings:sound')),
      tile('moon', 'Night light', uri('ms-settings:nightlight')),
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
    h('div', { class: 'forecast' }, ...w.daily.map((d) => h('div', {},
      h('div', { class: 'dim' }, new Date(d.date + 'T12:00').toLocaleDateString('en-GB', { weekday: 'short' })),
      h('div', { html: icon(weatherIcon(d.code), 18) }),
      h('div', { class: 'num' }, `${d.high}°`), h('div', { class: 'num dim' }, `${d.low}°`)))))
}

let sliding = false
let popKind: string | null = null
let popAnchor: HTMLElement | null = null

function renderPopover() {
  if (!popKind || !popAnchor || sliding) return
  const body = popKind === 'quick' ? quickPopover() : popKind === 'weather' ? weatherPopover() : calendarCard()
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

let capturing = false
let panelTimer: number | undefined
let popTimer: number | undefined

function setPanel(open: boolean) {
  clearTimeout(panelTimer)
  panelTimer = window.setTimeout(() => {
    if (open === panel.classList.contains('open')) return
    if (!open && panel.contains(document.activeElement) && document.hasFocus()) return
    panel.classList.toggle('open', open)
    if (open) { setPop(null, null); renderPanel() }
  }, open ? 140 : 280)
}

function setPop(kind: string | null, anchor: HTMLElement | null) {
  clearTimeout(popTimer)
  const apply = () => {
    if (kind && (kind !== popKind || anchor !== popAnchor)) {
      popKind = kind
      popAnchor = anchor
      panel.classList.remove('open')
      renderPopover()
      popover.classList.add('open')
    } else if (!kind) {
      if (popover.contains(document.activeElement) && document.hasFocus()) return
      popKind = null
      popAnchor = null
      popover.classList.remove('open')
    }
  }
  if (kind) apply()
  else popTimer = window.setTimeout(apply, 260)
}

function track(x: number, y: number) {
  const el = document.elementFromPoint(x, y) as HTMLElement | null
  const hit = !!el?.closest('[data-hit]')
  if (hit !== capturing) { capturing = hit; bridge().invoke('mouse', { capture: hit }) }
  setPanel(!!el?.closest('#pill, #panel'))
  const anchor = el?.closest<HTMLElement>('[data-pop]')
  if (anchor) setPop(anchor.dataset.pop!, anchor)
  else if (!el?.closest('#popover')) setPop(null, null)
}

document.addEventListener('mousemove', (e) => track(e.clientX, e.clientY))
document.addEventListener('mouseleave', () => track(-1, -1))

// Files dropped on the pill or its panel go to the stash.
document.addEventListener('dragover', (e) => {
  const over = !!(e.target as HTMLElement).closest?.('#pill, #panel')
  root.classList.toggle('dropping', over)
  if (over) { e.preventDefault(); setPanel(true) }
})
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) root.classList.remove('dropping') })
document.addEventListener('drop', (e) => {
  e.preventDefault()
  root.classList.remove('dropping')
  const paths = [...(e.dataTransfer?.files ?? [])].map((f) => bridge().pathForFile(f)).filter(Boolean)
  if (paths.length) bridge().invoke('stashAdd', { paths })
})

// ---------- Wiring ----------

function render() {
  applyPalette(s)
  root.classList.toggle('bottom', s.settings.position === 'bottom')
  renderIslands()
  renderPill()
  renderPanel()
  renderPopover()
}

bridge().on('state', (next: AppState) => { s = next; render() })
bridge().invoke<AppState>('getState').then((st) => { if (st) { s = st; render() } })

// Clocks, timers, lyrics and the song's progress move on their own.
setInterval(() => {
  if (!s) return
  renderPill()
  tickLive()
}, 250)
setInterval(() => { if (s) renderIslands() }, 15000)
