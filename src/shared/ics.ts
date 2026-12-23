import type { CalEvent } from './types'

// Parses the subset of iCalendar that Google and Outlook "secret address" feeds use:
// VEVENTs with DTSTART/DTEND, and RRULEs with FREQ=DAILY|WEEKLY|MONTHLY|YEARLY,
// INTERVAL, COUNT, UNTIL and (weekly) BYDAY. EXDATE removes single occurrences.

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

function unfold(text: string): string[] {
  return text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n')
}

function parseDate(value: string, params: string): { t: number; allDay: boolean } {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim())
  if (!m) return { t: NaN, allDay: false }
  const [, y, mo, d, h, mi, s, z] = m
  if (h === undefined) return { t: new Date(+y, +mo - 1, +d).getTime(), allDay: true }
  if (z) return { t: Date.UTC(+y, +mo - 1, +d, +h, +mi, +s), allDay: false }
  const tz = /TZID=([^;:]+)/.exec(params)?.[1]
  const local = new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime()
  if (!tz) return { t: local, allDay: false }
  return { t: zonedToUtc(+y, +mo - 1, +d, +h, +mi, +s, tz) ?? local, allDay: false }
}

// Converts a wall-clock time in an IANA zone to a UTC timestamp.
function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number | null {
  try {
    const guess = Date.UTC(y, mo, d, h, mi, s)
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    const offsetAt = (t: number) => {
      const p = Object.fromEntries(fmt.formatToParts(t).map((x) => [x.type, x.value]))
      return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t
    }
    const first = guess - offsetAt(guess)
    return guess - offsetAt(first)
  } catch {
    return null
  }
}

interface Raw {
  uid: string
  summary: string
  start: number
  end: number
  allDay: boolean
  rrule?: Record<string, string>
  exdates: Set<number>
}

export function parseIcs(text: string, source: string, from: number, to: number): CalEvent[] {
  const raws: Raw[] = []
  let cur: Raw | null = null
  for (const line of unfold(text)) {
    if (line === 'BEGIN:VEVENT') { cur = { uid: '', summary: '', start: NaN, end: NaN, allDay: false, exdates: new Set() }; continue }
    if (line === 'END:VEVENT') { if (cur && !isNaN(cur.start)) raws.push(cur); cur = null; continue }
    if (!cur) continue
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const head = line.slice(0, colon)
    const value = line.slice(colon + 1)
    const [name, ...rest] = head.split(';')
    const params = rest.join(';')
    if (name === 'UID') cur.uid = value
    else if (name === 'SUMMARY') cur.summary = value.replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\n/gi, ' ')
    else if (name === 'DTSTART') { const d = parseDate(value, params); cur.start = d.t; cur.allDay = d.allDay }
    else if (name === 'DTEND') cur.end = parseDate(value, params).t
    else if (name === 'RRULE') cur.rrule = Object.fromEntries(value.split(';').map((kv) => kv.split('=') as [string, string]))
    else if (name === 'EXDATE') for (const v of value.split(',')) cur.exdates.add(parseDate(v, params).t)
  }

  const out: CalEvent[] = []
  for (const r of raws) {
    const length = isNaN(r.end) ? (r.allDay ? 86400000 : 3600000) : r.end - r.start
    const push = (start: number) => {
      if (r.exdates.has(start)) return
      if (start + length < from || start > to) return
      out.push({ id: `${r.uid}@${start}`, title: r.summary || 'Untitled', start, end: start + length, allDay: r.allDay, source })
    }
    if (!r.rrule) { push(r.start); continue }
    const freq = r.rrule.FREQ
    const interval = Math.max(1, parseInt(r.rrule.INTERVAL ?? '1', 10))
    const count = r.rrule.COUNT ? parseInt(r.rrule.COUNT, 10) : Infinity
    const until = r.rrule.UNTIL ? parseDate(r.rrule.UNTIL, '').t : Infinity
    const byDay = r.rrule.BYDAY?.split(',').map((d) => DAYS.indexOf(d.slice(-2))).filter((d) => d >= 0)
    const first = new Date(r.start)
    let n = 0
    for (let step = 0; step < 5000 && n < count; step++) {
      const base = new Date(first)
      if (freq === 'DAILY') base.setDate(first.getDate() + step * interval)
      else if (freq === 'WEEKLY') base.setDate(first.getDate() + step * interval * 7)
      else if (freq === 'MONTHLY') base.setMonth(first.getMonth() + step * interval)
      else if (freq === 'YEARLY') base.setFullYear(first.getFullYear() + step * interval)
      else break
      const candidates: Date[] = []
      if (freq === 'WEEKLY' && byDay?.length) {
        const weekStart = new Date(base)
        weekStart.setDate(base.getDate() - base.getDay())
        for (const wd of byDay.sort()) {
          const c = new Date(weekStart)
          c.setDate(weekStart.getDate() + wd)
          if (c.getTime() >= r.start) candidates.push(c)
        }
      } else candidates.push(base)
      let past = false
      for (const c of candidates) {
        const t = c.getTime()
        if (t > until || n >= count) { past = true; break }
        n++
        push(t)
      }
      if (past || base.getTime() > to) break
    }
  }
  return out.sort((a, b) => a.start - b.start)
}
