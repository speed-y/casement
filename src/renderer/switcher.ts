import type { AppState, SwitcherState } from '../shared/types'
import { applyPalette, bridge, h } from './bridge'
import { icon } from './icons'

const wrap = document.getElementById('wrap')!

function highlight(title: string, filter: string): HTMLElement {
  const i = filter ? title.toLowerCase().indexOf(filter.toLowerCase()) : -1
  if (i < 0) return h('span', {}, title)
  return h('span', {}, title.slice(0, i), h('mark', {}, title.slice(i, i + filter.length)), title.slice(i + filter.length))
}

function render(sw: SwitcherState) {
  const filter = sw.filter
    ? h('div', { class: 'filter' }, h('b', {}, sw.filter), h('i', { class: 'caret' }))
    : h('div', { class: 'filter' }, 'Type a letter or two of a name, then let go')
  const cards = sw.items.length
    ? h('div', { class: 'cards' }, ...sw.items.map((w, i) => h('div', { class: `card ${i === sw.selected ? 'sel' : ''}`, onclick: () => bridge().invoke('switcherPick', { index: i }) },
        h('div', { class: 'shot' }, w.thumb ? h('img', { class: 'thumb', src: w.thumb, alt: '' }) : w.icon ? h('img', { class: 'big', src: w.icon, alt: '' }) : h('span', { html: icon('window', 40) })),
        h('div', { class: 'meta' }, w.icon ? h('img', { src: w.icon, alt: '' }) : h('span', { html: icon('window', 18) }), highlight(w.title, sw.filter)))))
    : h('div', { class: 'empty' }, sw.filter ? `No window matches “${sw.filter}”` : 'No open windows')
  wrap.replaceChildren(filter, cards)
}

bridge().on('switcher', render)
bridge().on('state', (s: AppState) => applyPalette(s))
bridge().invoke<AppState>('getState').then((s) => s && applyPalette(s))
