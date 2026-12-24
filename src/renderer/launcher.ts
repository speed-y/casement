import { search, type AppEntry } from '../shared/search'
import type { AppState, LauncherResult } from '../shared/types'
import { applyPalette, bridge, h } from './bridge'
import { initGlass } from './glass'
import { icon } from './icons'

initGlass()
const box = document.querySelector('.box') as HTMLElement

// Plays the closing animation, then asks Rust to hide the window. Hiding gives focus back to the
// window that had it, so a window opened afterwards (the chat) has to wait for that.
let afterHide: (() => void) | null = null
function hide() {
  box.classList.remove('opening')
  box.classList.add('closing')
  setTimeout(async () => {
    await bridge().invoke('launcherHide')
    box.classList.remove('closing')
    afterHide?.(); afterHide = null
  }, 110)
}
const openChat = (text: string | null) => { afterHide = () => bridge().invoke('chatOpen', { text }) }

const q = document.getElementById('q') as HTMLInputElement
const list = document.getElementById('results')!
document.getElementById('glass')!.innerHTML = icon('search', 20)

let results: LauncherResult[] = []
let apps: AppEntry[] = []
let state: AppState | null = null
let appsAt = 0

// The app list takes a moment to build, so it is fetched when the launcher opens and kept for ten minutes.
async function loadApps() {
  if (Date.now() - appsAt < 600000 && apps.length) return
  apps = (await bridge().invoke<AppEntry[]>('apps')) ?? []
  appsAt = Date.now()
  refresh()
}
let selected = 0

const kindIcon: Record<LauncherResult['kind'], string> = { calc: 'calc', command: 'timer', app: 'app', setting: 'gear', web: 'web', window: 'window', ask: 'sparkle' }

function render() {
  list.replaceChildren(...results.map((r, i) => h('div', {
    class: `result kind-${r.kind} ${i === selected ? 'sel' : ''}`,
    onmousemove: () => { if (selected !== i) { selected = i; render() } },
    onclick: () => run(i),
  },
    h('div', { class: 'icon' }, r.icon ? h('img', { src: r.icon, alt: '' }) : h('span', { html: icon(r.id.startsWith('event:') ? 'calendar' : kindIcon[r.kind], 17) })),
    h('div', { style: { minWidth: '0' } }, h('div', { class: 't' }, r.title), h('div', { class: 'st' }, r.subtitle)),
    h('span', { class: 'kbd' }, 'Enter'))))
}

function refresh() {
  results = search(q.value, apps, state?.windows ?? [])
  selected = 0
  render()
}

function run(i: number) {
  const r = results[i]
  if (!r) return
  const b = bridge()
  const [kind, ...restParts] = r.id.split(':')
  const rest = restParts.join(':')
  hide()
  switch (kind) {
    case 'calc': b.invoke('copy', { text: rest }); break
    case 'timer': { const [secs, label] = rest.split(':'); b.invoke('timerStart', { seconds: Number(secs), label }); break }
    case 'todo': b.invoke('todoAdd', { text: rest }); break
    case 'event': { const sep = rest.indexOf(':'); b.invoke('eventAdd', { start: Number(rest.slice(0, sep)), title: rest.slice(sep + 1) }); break }
    case 'app': b.invoke('launch', { path: rest }); break
    case 'window': b.invoke('focus', { hwnd: rest }); break
    case 'setting': b.invoke('openUri', { uri: rest }); break
    case 'ask': openChat(rest); break
    case 'web': b.invoke('openUri', { uri: `https://duckduckgo.com/?q=${encodeURIComponent(rest)}` }); break
    case 'own':
      if (rest === 'settings') b.invoke('openSettings')
      else if (rest === 'lock') b.invoke('lock')
      else if (rest === 'screenshot') b.invoke('openUri', { uri: 'ms-screenclip:' })
      else if (rest === 'quit') b.invoke('quit')
      break
  }
  q.value = ''
  refresh()
}

q.addEventListener('input', refresh)
// The Windows key closes the launcher. Rust also stops Windows opening Start when it is let go.
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Meta' || e.repeat) return
  q.value = ''
  bridge().invoke('launcherWinKey')
}, true)
q.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { selected = Math.min(results.length - 1, selected + 1); render(); e.preventDefault() }
  else if (e.key === 'ArrowUp') { selected = Math.max(0, selected - 1); render(); e.preventDefault() }
  else if (e.key === 'Enter') run(selected)
  // Tab hands what is typed to the quick chat.
  else if (e.key === 'Tab') { e.preventDefault(); openChat(q.value.trim() || null); hide(); q.value = '' }
  else if (e.key === 'Escape') { q.value = ''; hide() }
})

bridge().on('launcher', () => {
  box.classList.remove('opening', 'closing')
  void box.offsetWidth
  box.classList.add('opening')
  q.value = ''; q.focus(); refresh(); loadApps()
})
bridge().on('state', (s: AppState) => { state = s; applyPalette(s) })
bridge().invoke<AppState>('getState').then((s) => { if (s) { state = s; applyPalette(s) } loadApps() })
refresh()
