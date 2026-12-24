import type { AppState, Settings } from '../shared/types'
import { applyPalette, bridge, h } from './bridge'
import { icon } from './icons'
import { WIDGETS, type Category, type Widget } from './widgets'

const app = document.getElementById('app')!
let state: AppState | null = null
let openWidget: string | null = null
let busy: string | null = null
let error = ''

const cur = () => state!.settings
const set = (patch: Partial<Settings>) => bridge().invoke('settingsSet', { patch })

function item(label: string, hint: string, control: HTMLElement | null) {
  return h('div', { class: 'item' }, h('label', {}, label, hint ? h('small', {}, hint) : null), control)
}

function check(value: boolean, onChange: (v: boolean) => void) {
  const el = h('input', { type: 'checkbox' })
  el.checked = value
  el.addEventListener('change', () => onChange(el.checked))
  return el
}

function text(value: string, placeholder: string, onChange: (v: string) => void, type = 'text') {
  const el = h('input', { type, value, placeholder })
  el.addEventListener('change', () => onChange(el.value.trim()))
  return el
}

function select<T extends string>(value: T, options: [T, string][], onChange: (v: T) => void) {
  const el = h('select', {}, ...options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)))
  el.addEventListener('change', () => onChange(el.value as T))
  return el
}

// ---------- Widgets ----------

function side(id: string): 'left' | 'right' | 'off' {
  return cur().left.includes(id) ? 'left' : cur().right.includes(id) ? 'right' : 'off'
}

function place(id: string, where: 'left' | 'right' | 'off') {
  const s = cur()
  const left = s.left.filter((x) => x !== id)
  const right = s.right.filter((x) => x !== id)
  if (where === 'left') left.push(id)
  if (where === 'right') right.push(id)
  set({ left, right })
}

function widgetRow(wd: Widget) {
  const where = side(wd.id)
  const cfg = cur().widgets?.[wd.id] ?? {}
  const row = h('div', { class: `widget ${where !== 'off' ? 'on' : ''}` },
    h('div', { class: 'wtop' },
      h('div', { class: 'wname' }, h('b', {}, wd.name), h('small', {}, wd.about)),
      wd.options?.length ? h('button', { class: 'link', onclick: () => { openWidget = openWidget === wd.id ? null : wd.id; render() } }, openWidget === wd.id ? 'Done' : 'Options') : null,
      select(where, [['off', 'Off'], ['left', 'Left'], ['right', 'Right']], (v) => place(wd.id, v))))
  if (openWidget === wd.id && wd.options) {
    row.append(h('div', { class: 'wopts' }, ...wd.options.map((o) => {
      if (o.secret) {
        const name = `${wd.id}.${o.key}`
        const saved = state!.secrets.includes(name)
        return item(o.label, saved ? 'Saved, encrypted on this PC. Type to replace, or clear to remove.' : 'Encrypted on this PC; only sent to this service.',
          text('', saved ? '••••••••' : o.placeholder ?? '', (v) => bridge().invoke('secretSet', { name, value: v }), 'password'))
      }
      return item(o.label, '', text(cfg[o.key] ?? '', o.placeholder ?? '', (v) => set({ widgets: { ...cur().widgets, [wd.id]: { ...(cur().widgets?.[wd.id] ?? {}), [o.key]: v } } })))
    })))
  }
  return row
}

function widgetLibrary() {
  const cats: Category[] = ['Bar', 'System', 'Time', 'Weather', 'Money', 'Developer', 'News', 'Productivity', 'Services', 'AI', 'Custom']
  return cats.map((c) => h('div', {},
    h('h3', {}, c),
    h('div', { class: 'group' }, ...WIDGETS.filter((wd) => wd.category === c).map(widgetRow))))
}

// ---------- Accounts ----------

function account(provider: 'google' | 'microsoft', label: string) {
  const on = !!state!.accounts?.[provider]
  const button = busy === provider
    ? h('button', { class: 'btn', disabled: true }, 'Waiting for your browser…')
    : on
      ? h('button', { class: 'btn', onclick: () => bridge().invoke('accountDisconnect', { provider }) }, 'Disconnect')
      : h('button', { class: 'btn primary', onclick: async () => {
          busy = provider; error = ''; render()
          try { await bridge().invoke('accountConnect', { provider }) } catch (e) { error = String(e) }
          busy = null; render()
        } }, 'Connect')
  return item(label, on ? 'Connected. Events fill your week.' : 'Read-only access to your calendars.', button)
}

// ---------- Page ----------

function render() {
  const s = cur()
  const calendars = h('textarea', { placeholder: 'https://calendar.google.com/calendar/ical/…/basic.ics' })
  calendars.value = s.calendars.join('\n')
  calendars.addEventListener('change', () => set({ calendars: calendars.value.split(/\s+/).filter(Boolean) }))
  const scrollY = window.scrollY

  app.replaceChildren(
    h('h1', { html: `${icon('logo', 28)} Casement` }),
    h('p', { class: 'lede' }, 'A bar, a launcher and a window switcher for Windows 11, in the colours of your wallpaper. Press the Windows key to search, and Alt+Tab to switch.'),

    h('h2', {}, 'Bar'),
    h('div', { class: 'group' },
      item('Position', '', select(s.position, [['top', 'Top of the screen'], ['bottom', 'Bottom of the screen']], (v) => set({ position: v }))),
      item('Hide the Windows taskbar', 'It comes back when Casement quits.', check(s.hideTaskbar, (v) => set({ hideTaskbar: v }))),
      item('Start with Windows', '', check(s.launchAtLogin, (v) => set({ launchAtLogin: v }))),
      item('24-hour clock', '', check(s.clock24h, (v) => set({ clock24h: v })))),

    h('h2', {}, 'The pill'),
    h('div', { class: 'group' },
      item('Sign-in codes', 'A code from a text or an email notification comes into the pill. Click it to copy.', check(s.codesInPill !== false, (v) => set({ codesInPill: v }))),
      item('Messages', 'Each new notification shows in the pill for a few seconds.', check(s.notificationsInPill !== false, (v) => set({ notificationsInPill: v }))),
      item('Lyrics', 'Synced lyrics from LRCLIB, when a song has them.', check(s.lyrics, (v) => set({ lyrics: v }))),
      state!.accounts?.notifications === false ? h('div', { class: 'about' }, 'Windows\' notification list could not be read on this PC, so codes and messages will not appear.') : null),

    h('h2', {}, 'Weather and time'),
    h('div', { class: 'group' },
      item('Your town', 'For the forecast, from Open-Meteo.', text(s.city, 'e.g. Budapest', (v) => set({ city: v }))),
      item('Units', '', select(s.units, [['celsius', 'Celsius'], ['fahrenheit', 'Fahrenheit']], (v) => set({ units: v }))),
      item('World clock name', '', text(s.worldClock.label, 'Tokyo', (v) => set({ worldClock: { ...cur().worldClock, label: v } }))),
      item('World clock time zone', 'An IANA name, such as Asia/Tokyo.', text(s.worldClock.timeZone, 'Asia/Tokyo', (v) => set({ worldClock: { ...cur().worldClock, timeZone: v } })))),

    h('h2', {}, 'Calendars'),
    h('div', { class: 'group' },
      account('google', 'Google Calendar'),
      account('microsoft', 'Outlook and Microsoft 365'),
      error ? h('div', { class: 'about error' }, error) : null,
      h('details', { class: 'item', style: { display: 'block' } },
        h('summary', {}, 'App registrations', h('small', {}, 'Sign-in needs a client ID from Google Cloud and from Microsoft Entra. Official builds include them; add your own here for a build of your own.')),
        h('div', { class: 'stack', style: { marginTop: '10px' } },
          item('Google client ID', '', text(s.googleClientId, '…apps.googleusercontent.com', (v) => set({ googleClientId: v }))),
          item('Google client secret', 'For a desktop app this is not confidential.', text(s.googleClientSecret, 'GOCSPX-…', (v) => set({ googleClientSecret: v }))),
          item('Microsoft client ID', 'A public client with redirect http://localhost.', text(s.microsoftClientId, '00000000-0000-…', (v) => set({ microsoftClientId: v }))))),
      h('div', { class: 'item', style: { display: 'block' } },
        h('label', {}, 'Calendar addresses', h('small', {}, 'Or paste private iCal addresses, one per line. In Google Calendar: Settings, your calendar, “Secret address in iCal format”. In Outlook: Settings, Calendar, Shared calendars, Publish a calendar, ICS link.')),
        h('div', { style: { marginTop: '10px' } }, calendars))),

    h('h2', {}, `Widgets · ${WIDGETS.length}`),
    h('p', { class: 'lede small' }, 'Put any widget on the left or right of the bar. Ones that read an account need a key that can only read; keys are encrypted on this PC and sent only to that service.'),
    ...widgetLibrary(),

    h('h2', {}, 'About'),
    h('div', { class: 'group' },
      h('div', { class: 'about', html:
        'Casement is free and open source under the MIT licence. It has no account, no licence key and no analytics. ' +
        'It goes online only for what you turn on: the forecast from Open-Meteo, lyrics from LRCLIB, your calendars, and the widgets you add. ' +
        'Notifications are read on this PC and never leave it.<br><br>' +
        'Casement is an independent project. It is not made by, endorsed by or affiliated with Microsoft. Windows is a trademark of Microsoft Corporation.' })),
  )
  window.scrollTo(0, scrollY)
}

bridge().on('state', (s: AppState) => {
  applyPalette(s)
  const changed = !state || JSON.stringify([s.settings, s.accounts, s.secrets]) !== JSON.stringify([state.settings, state.accounts, state.secrets])
  state = s
  // Rebuilding while someone types would lose their text, so wait until they leave the field.
  const a = document.activeElement
  const typing = (a instanceof HTMLInputElement && (a.type === 'text' || a.type === 'password')) || a instanceof HTMLTextAreaElement
  if (changed && !typing) render()
})
bridge().invoke<AppState>('getState').then((s) => { if (s) { applyPalette(s); state = s; render() } })
