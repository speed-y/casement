import { matchScore } from '../shared/search'
import type { AppState, SwitcherState, WindowInfo } from '../shared/types'
import { applyPalette, bridge, h } from './bridge'
import { initGlass } from './glass'
import { icon } from './icons'

initGlass()

// Alt+Tab. Rust's keyboard hook sends what was pressed while Alt is held: open, move, key, commit.
// This page keeps the list, the filter typed so far and the selection, and tells Rust which window to switch to.

const wrap = document.getElementById('wrap')!
let sw: SwitcherState = { open: false, filter: '', selected: 0, items: [] }

function visible(): SwitcherState['items'] {
  if (!sw.filter) return sw.items
  return sw.items.filter((w) => Math.max(matchScore(sw.filter, w.title), matchScore(sw.filter, w.exe)) >= 55)
}

function current() {
  const items = visible()
  return items.length ? items[((sw.selected % items.length) + items.length) % items.length] : undefined
}

function highlight(title: string, filter: string): HTMLElement {
  const i = filter ? title.toLowerCase().indexOf(filter.toLowerCase()) : -1
  if (i < 0) return h('span', {}, title)
  return h('span', {}, title.slice(0, i), h('mark', {}, title.slice(i, i + filter.length)), title.slice(i + filter.length))
}

function render() {
  const items = visible()
  const sel = current()
  const filter = sw.filter
    ? h('div', { class: 'filter' }, h('b', {}, sw.filter), h('i', { class: 'caret' }))
    : h('div', { class: 'filter' }, 'Type a letter or two of a name, then let go')
  const cards = items.length
    ? h('div', { class: 'cards' }, ...items.map((w) => h('div', { class: `card ${w === sel ? 'sel' : ''}`, onclick: () => pick(w) },
        h('div', { class: 'shot' }, w.thumb ? h('img', { class: 'thumb', src: w.thumb, alt: '' }) : w.icon ? h('img', { class: 'big', src: w.icon, alt: '' }) : h('span', { html: icon('window', 40) })),
        h('div', { class: 'meta' }, w.icon ? h('img', { src: w.icon, alt: '' }) : h('span', { html: icon('window', 18) }), highlight(w.title, sw.filter)))))
    : h('div', { class: 'empty' }, sw.filter ? `No window matches “${sw.filter}”` : 'No open windows')
  wrap.replaceChildren(filter, cards)
}

// Plays the closing animation, then tells Rust which window to switch to.
function pick(w: WindowInfo | undefined) {
  sw.open = false
  wrap.classList.remove('opening')
  wrap.classList.add('closing')
  setTimeout(() => { bridge().invoke('switcherPick', { hwnd: w?.hwnd ?? null }); wrap.classList.remove('closing') }, 90)
}

bridge().on('switcher', (e: { type: string; delta?: number; key?: string; windows?: WindowInfo[] }) => {
  if (e.type === 'open') {
    const items = e.windows ?? []
    sw = { open: true, filter: '', selected: items.length > 1 ? ((e.delta ?? 1) > 0 ? 1 : items.length - 1) : 0, items }
    wrap.classList.remove('opening', 'closing')
    void wrap.offsetWidth
    wrap.classList.add('opening')
    return render()
  }
  if (!sw.open) return
  if (e.type === 'move') sw.selected += e.delta ?? 1
  else if (e.type === 'commit') return pick(current())
  else if (e.type === 'key' && e.key) {
    const k = e.key
    if (k === 'Escape') return pick(undefined)
    if (k === 'Enter') return pick(current())
    if (k === 'ArrowRight' || k === 'ArrowDown') sw.selected++
    else if (k === 'ArrowLeft' || k === 'ArrowUp') sw.selected--
    else if (k === 'Backspace') { sw.filter = sw.filter.slice(0, -1); sw.selected = 0 }
    else if (k === 'Delete') {
      const target = current()
      if (target) { bridge().invoke('closeWindow', { hwnd: target.hwnd }); sw.items = sw.items.filter((w) => w !== target) }
    } else if (k.length === 1) { sw.filter += k; sw.selected = 0 }
  }
  render()
})

bridge().on('thumbs', (thumbs: Record<string, string | null>) => {
  sw.items = sw.items.map((w) => ({ ...w, thumb: thumbs[w.hwnd] ?? undefined }))
  render()
})
bridge().on('state', (s: AppState) => applyPalette(s))
bridge().invoke<AppState>('getState').then((s) => s && applyPalette(s))
