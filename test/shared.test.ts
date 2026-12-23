import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calculate } from '../src/shared/calc'
import { parseIcs } from '../src/shared/ics'
import { parseDuration, parseQuickEvent } from '../src/shared/quickadd'
import { search } from '../src/shared/search'
import { extractPalette } from '../src/shared/palette'
import { lineAt, parseLrc } from '../src/shared/lrc'

test('calculator handles percentages, precedence and rejects plain text', () => {
  assert.equal(calculate('18% of 240'), 43.2)
  assert.equal(calculate('200 + 10%'), 220)
  assert.equal(calculate('200 - 25%'), 150)
  assert.equal(calculate('2^3^2'), 512)
  assert.equal(calculate('2 + 3 * 4'), 14)
  assert.equal(calculate('(2 + 3) x 4'), 20)
  assert.equal(calculate('-3 + 5'), 2)
  assert.equal(calculate('1,200 / 4'), 300)
  assert.equal(calculate('42'), null)
  assert.equal(calculate('spotify'), null)
  assert.equal(calculate('2 +'), null)
})

test('calendar feed expands weekly BYDAY rules, honours EXDATE and TZID', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:standup',
    'SUMMARY:Standup',
    'DTSTART;TZID=America/New_York:20260105T093000',
    'DTEND;TZID=America/New_York:20260105T094500',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4',
    'EXDATE;TZID=America/New_York:20260107T093000',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:one',
    'SUMMARY:Dinner\\, with Sam',
    'DTSTART:20260106T183000Z',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
  const events = parseIcs(ics, 'test', Date.UTC(2026, 0, 1), Date.UTC(2026, 1, 1))
  const standups = events.filter((e) => e.title === 'Standup').map((e) => new Date(e.start).toISOString())
  // 9:30 in New York in January is 14:30 UTC. Four occurrences counted, one removed by EXDATE.
  assert.deepEqual(standups, ['2026-01-05T14:30:00.000Z', '2026-01-12T14:30:00.000Z', '2026-01-14T14:30:00.000Z'])
  const dinner = events.find((e) => e.title === 'Dinner, with Sam')!
  assert.equal(dinner.end - dinner.start, 3600000)
})

test('quick add reads a day and a time, and leaves plain text alone', () => {
  const wed = new Date(2026, 0, 7, 10, 0) // a Wednesday, 10:00
  const gym = parseQuickEvent('Gym Fri 7am', wed)!
  assert.equal(gym.title, 'Gym')
  assert.equal(new Date(gym.start).getDay(), 5)
  assert.equal(new Date(gym.start).getHours(), 7)
  const dentist = parseQuickEvent('Dentist tomorrow 15:30', wed)!
  assert.equal(new Date(dentist.start).getDate(), 8)
  assert.equal(new Date(dentist.start).getMinutes(), 30)
  // Wednesday 9am has passed by 10:00, so "Wed 9am" means next week.
  assert.equal(new Date(parseQuickEvent('Call Wed 9am', wed)!.start).getDate(), 14)
  assert.equal(parseQuickEvent('buy milk', wed), null)
})

test('durations add up mixed units', () => {
  assert.equal(parseDuration('10 min'), 600)
  assert.equal(parseDuration('1h 30m'), 5400)
  assert.equal(parseDuration('25'), 1500)
  assert.equal(parseDuration('90s'), 90)
  assert.equal(parseDuration('soon'), null)
})

test('launcher puts the answer or command first and always offers web search', () => {
  const apps = [{ name: 'Spotify', path: 'a' }, { name: 'Visual Studio Code', path: 'b' }, { name: 'Calculator', path: 'c' }]
  assert.equal(search('18% of 240', apps, [])[0].title, '43.2')
  assert.equal(search('timer 10 min', apps, [])[0].id, 'timer:600:Timer')
  assert.equal(search('focus', apps, [])[0].id, 'timer:1500:Focus')
  assert.equal(search('vsc', apps, [])[0].title, 'Visual Studio Code')
  assert.equal(search('spo', apps, [])[0].title, 'Spotify')
  const r = search('zzzq', apps, [])
  assert.equal(r[r.length - 1].kind, 'web')
})

test('palette takes a dark base and a saturated accent from the wallpaper', () => {
  // 90% dull navy, 10% bright orange: the base follows the navy, the accent the orange.
  const px: number[] = []
  for (let i = 0; i < 100; i++) px.push(...(i < 90 ? [30, 40, 80, 255] : [240, 130, 20, 255]))
  const p = extractPalette(new Uint8Array(px))
  const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const [br, bg, bb] = hex(p.base)
  assert.ok(bb > br && br + bg + bb < 120, `base ${p.base} should be dark blue`)
  const [ar, , ab] = hex(p.accent)
  assert.ok(ar > 200 && ab < 100, `accent ${p.accent} should be orange`)
})

test('synced lyrics pick the line being sung', () => {
  const lines = parseLrc('[00:01.00]First\n[00:05.50]Second\n[00:09.00]')
  assert.equal(lineAt(lines, 0.5), '')
  assert.equal(lineAt(lines, 5.6), 'Second')
  assert.equal(lineAt(lines, 10), '')
})
