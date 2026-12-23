// Sample data for previews and for running on a non-Windows machine. Every name here is made up,
// and every icon is a plain coloured letter, so no real product's name or logo appears.
import type { CalEvent, Media, WindowInfo } from './types'

export function letterIcon(letter: string, color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect x="3" y="3" width="42" height="42" rx="12" fill="${color}"/><text x="24" y="32" font-family="Segoe UI,Arial,sans-serif" font-size="22" font-weight="700" fill="white" text-anchor="middle">${letter}</text></svg>`
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

export function coverArt(): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f2a65a"/><stop offset="0.55" stop-color="#c8553d"/><stop offset="1" stop-color="#2d3047"/></linearGradient></defs><rect width="200" height="200" fill="url(#g)"/><circle cx="140" cy="62" r="26" fill="#ffe8c2" opacity="0.9"/><path d="M0 150 Q50 120 100 145 T200 135 V200 H0Z" fill="#1b1d2e" opacity="0.85"/></svg>`
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

export const mockWindows: WindowInfo[] = [
  { hwnd: '101', title: 'Quarterly plan - Notes', exe: 'Notes', icon: letterIcon('N', '#e0a43a'), active: true, minimized: false },
  { hwnd: '102', title: 'Terminal', exe: 'Terminal', icon: letterIcon('>', '#3a3f4b'), active: false, minimized: false },
  { hwnd: '103', title: 'Inbox (3) - Mail', exe: 'Mail', icon: letterIcon('M', '#3d7be0'), active: false, minimized: false },
  { hwnd: '104', title: 'Lanterns Over Water - Music', exe: 'Music', icon: letterIcon('♪', '#2fa86a'), active: false, minimized: false },
  { hwnd: '105', title: 'casement - Code editor', exe: 'Code editor', icon: letterIcon('C', '#7a5af0'), active: false, minimized: false },
  { hwnd: '106', title: 'Photos', exe: 'Photos', icon: letterIcon('P', '#d9487a'), active: false, minimized: true },
]

export function mockMedia(): Media {
  return { app: 'Music', title: 'Lanterns Over Water', artist: 'The Quiet Harbour', album: 'Low Tide', playing: true, cover: coverArt(), position: 64, duration: 212, updatedAt: Date.now() }
}

export function mockEvents(now = new Date()): CalEvent[] {
  const at = (dayOffset: number, h: number, m: number) => {
    const d = new Date(now)
    d.setDate(d.getDate() + dayOffset)
    d.setHours(h, m, 0, 0)
    return d.getTime()
  }
  const ev = (id: string, title: string, start: number, mins: number): CalEvent => ({ id, title, start, end: start + mins * 60000, allDay: false, source: 'sample' })
  return [
    ev('1', 'Standup', at(0, 9, 30), 15),
    ev('2', 'Design review', at(0, 14, 0), 60),
    ev('3', 'Dinner with Sam', at(0, 19, 30), 90),
    ev('4', 'Dentist', at(1, 15, 0), 45),
    ev('5', 'Gym', at(2, 7, 0), 60),
    ev('6', 'Team lunch', at(3, 12, 30), 60),
  ]
}

export const mockApps = [
  ['Notes', '#e0a43a'], ['Terminal', '#3a3f4b'], ['Mail', '#3d7be0'], ['Music', '#2fa86a'], ['Code editor', '#7a5af0'],
  ['Photos', '#d9487a'], ['Calculator', '#5a6270'], ['Calendar', '#e05a3d'], ['File Explorer', '#e8b93a'], ['Paint', '#3aa0e0'],
  ['Settings', '#6b7280'], ['Spreadsheet', '#2f9e5a'], ['Video player', '#c43ad9'], ['Weather', '#3ab8e0'],
].map(([name, color]) => ({ name, path: `mock:${name}`, icon: letterIcon(name[0], color) }))
