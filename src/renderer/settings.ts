import type { AppState, Settings, WidgetId } from '../shared/types'
import { applyPalette, bridge, h } from './bridge'
import { icon } from './icons'

const app = document.getElementById('app')!
const WIDGETS: [WidgetId, string][] = [
  ['apps', 'Open apps'], ['system', 'Processor'], ['memory', 'Memory'], ['battery', 'Battery'], ['clock', 'Date and time'],
  ['weather', 'Weather'], ['quick', 'Quick controls'], ['worldclock', 'World clock'], ['launcher', 'Search button'],
]
let settings: Settings | null = null

const set = (patch: Partial<Settings>) => bridge().invoke('settingsSet', { patch })

function item(label: string, hint: string, control: HTMLElement) {
  return h('div', { class: 'item' }, h('label', {}, label, hint ? h('small', {}, hint) : null), control)
}

function check(value: boolean, onChange: (v: boolean) => void) {
  const el = h('input', { type: 'checkbox' })
  el.checked = value
  el.addEventListener('change', () => onChange(el.checked))
  return el
}

function text(value: string, placeholder: string, onChange: (v: string) => void) {
  const el = h('input', { type: 'text', value, placeholder })
  el.addEventListener('change', () => onChange(el.value.trim()))
  return el
}

function select<T extends string>(value: T, options: [T, string][], onChange: (v: T) => void) {
  const el = h('select', {}, ...options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)))
  el.addEventListener('change', () => onChange(el.value as T))
  return el
}

function widgetPicker(side: 'left' | 'right') {
  const s = settings!
  return h('div', { class: 'widgets' }, ...WIDGETS.map(([id, label]) => {
    const box = check(s[side].includes(id), (on) => {
      const s = settings!
      const list = on ? [...s[side].filter((x) => x !== id), id] : s[side].filter((x) => x !== id)
      const other = side === 'left' ? 'right' : 'left'
      set({ [side]: list, [other]: s[other].filter((x) => !(on && x === id)) } as Partial<Settings>)
    })
    return h('label', {}, box, label)
  }))
}

function render() {
  const s = settings!
  const calendars = h('textarea', { placeholder: 'https://calendar.google.com/calendar/ical/…/basic.ics' })
  calendars.value = s.calendars.join('\n')
  calendars.addEventListener('change', () => set({ calendars: calendars.value.split(/\s+/).filter(Boolean) }))

  app.replaceChildren(
    h('h1', { html: `${icon('logo', 28)} Casement` }),
    h('p', { class: 'lede' }, 'A bar, a launcher and a window switcher for Windows 11, in the colours of your wallpaper. Press the Windows key to search, and Alt+Tab to switch.'),

    h('h2', {}, 'Bar'),
    h('div', { class: 'group' },
      item('Position', '', select(s.position, [['top', 'Top of the screen'], ['bottom', 'Bottom of the screen']], (v) => set({ position: v }))),
      item('Hide the Windows taskbar', 'It comes back when Casement quits.', check(s.hideTaskbar, (v) => set({ hideTaskbar: v }))),
      item('Start with Windows', '', check(s.launchAtLogin, (v) => set({ launchAtLogin: v }))),
      item('24-hour clock', '', check(s.clock24h, (v) => set({ clock24h: v }))),
      item('Left side', '', widgetPicker('left')),
      item('Right side', '', widgetPicker('right'))),

    h('h2', {}, 'Weather and time'),
    h('div', { class: 'group' },
      item('Your town', 'For the forecast, from Open-Meteo.', text(s.city, 'e.g. Budapest', (v) => set({ city: v }))),
      item('Units', '', select(s.units, [['celsius', 'Celsius'], ['fahrenheit', 'Fahrenheit']], (v) => set({ units: v }))),
      item('World clock name', '', text(s.worldClock.label, 'Tokyo', (v) => set({ worldClock: { ...settings!.worldClock, label: v } }))),
      item('World clock time zone', 'An IANA name, such as Asia/Tokyo.', text(s.worldClock.timeZone, 'Asia/Tokyo', (v) => set({ worldClock: { ...settings!.worldClock, timeZone: v } })))),

    h('h2', {}, 'Calendars'),
    h('div', { class: 'group' },
      h('div', { class: 'item', style: { display: 'block' } },
        h('label', {}, 'Calendar addresses', h('small', {}, 'One per line. In Google Calendar: Settings, your calendar, “Secret address in iCal format”. In Outlook: Settings, Calendar, Shared calendars, Publish a calendar, ICS link.')),
        h('div', { style: { marginTop: '10px' } }, calendars))),

    h('h2', {}, 'Music'),
    h('div', { class: 'group' },
      item('Lyrics in the pill', 'Synced lyrics from LRCLIB, when a song has them.', check(s.lyrics, (v) => set({ lyrics: v })))),

    h('h2', {}, 'About'),
    h('div', { class: 'group' },
      h('div', { class: 'about', html:
        'Casement is free and open source under the MIT licence. It has no account, no licence key and no analytics. ' +
        'It goes online only for what you turn on: the forecast from Open-Meteo, lyrics from LRCLIB, and the calendar addresses above. ' +
        'Your windows, files and media never leave your PC.<br><br>' +
        'Casement is an independent project. It is not made by, endorsed by or affiliated with Microsoft. Windows is a trademark of Microsoft Corporation.' })),
  )
}

bridge().on('state', (s: AppState) => {
  applyPalette(s)
  const changed = JSON.stringify(s.settings) !== JSON.stringify(settings)
  settings = s.settings
  // Rebuilding while someone types would lose their text, so wait until they leave the field.
  const a = document.activeElement
  const typing = (a instanceof HTMLInputElement && a.type === 'text') || a instanceof HTMLTextAreaElement
  if (changed && !typing) render()
})
bridge().invoke<AppState>('getState').then((s) => { if (s) { applyPalette(s); settings = s.settings; render() } })
