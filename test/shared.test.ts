import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calculate } from '../src/shared/calc'
import { parseDuration, parseQuickEvent } from '../src/shared/quickadd'
import { search } from '../src/shared/search'
import { lineAt, parseLrc } from '../src/shared/lrc'
import { compact, isoWeek, moonPhase, pick } from '../src/renderer/widgets'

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

test('widget helpers: ISO weeks, moon phases, compact numbers and field paths', () => {
  assert.equal(isoWeek(new Date(2026, 0, 1)), 1)
  // 2026 ends on a Thursday, so it has 53 weeks and 1 January 2027 still belongs to week 53.
  assert.equal(isoWeek(new Date(2027, 0, 1)), 53)
  assert.equal(isoWeek(new Date(2027, 0, 4)), 1)
  assert.equal(moonPhase(Date.UTC(2000, 0, 21, 4, 40)).name, 'Full moon')
  assert.equal(moonPhase(Date.UTC(2026, 0, 18, 19, 52)).name, 'New moon')
  assert.equal(compact(1234), '1,234')
  assert.equal(compact(25400), '25.4k')
  assert.equal(compact(3_000_000), '3M')
  assert.equal(pick({ data: { items: [{ n: 7 }] } }, 'data.items.0.n'), 7)
  assert.equal(pick({ a: 1 }, 'b.c'), undefined)
})

test('synced lyrics pick the line being sung', () => {
  const lines = parseLrc('[00:01.00]First\n[00:05.50]Second\n[00:09.00]')
  assert.equal(lineAt(lines, 0.5), '')
  assert.equal(lineAt(lines, 5.6), 'Second')
  assert.equal(lineAt(lines, 10), '')
})
