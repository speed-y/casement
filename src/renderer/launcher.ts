import type { AppState, LauncherResult } from '../shared/types'
import { applyPalette, bridge, h } from './bridge'
import { icon } from './icons'

const q = document.getElementById('q') as HTMLInputElement
const list = document.getElementById('results')!
document.getElementById('glass')!.innerHTML = icon('search', 20)

let results: LauncherResult[] = []
let selected = 0
let seq = 0

const kindIcon: Record<LauncherResult['kind'], string> = { calc: 'calc', command: 'timer', app: 'app', setting: 'gear', web: 'web', window: 'window' }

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

async function refresh() {
  const mine = ++seq
  const r = await bridge().invoke<LauncherResult[]>('launcherSearch', { query: q.value })
  if (mine !== seq) return
  results = r ?? []
  selected = 0
  render()
}

function run(i: number) {
  const r = results[i]
  if (!r) return
  bridge().invoke('launcherRun', { id: r.id })
  q.value = ''
  refresh()
}

q.addEventListener('input', refresh)
q.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { selected = Math.min(results.length - 1, selected + 1); render(); e.preventDefault() }
  else if (e.key === 'ArrowUp') { selected = Math.max(0, selected - 1); render(); e.preventDefault() }
  else if (e.key === 'Enter') run(selected)
  else if (e.key === 'Escape') { q.value = ''; bridge().invoke('launcherHide') }
})

bridge().on('launcher', () => { q.value = ''; q.focus(); refresh() })
bridge().on('state', (s: AppState) => applyPalette(s))
bridge().invoke<AppState>('getState').then((s) => s && applyPalette(s))
refresh()
