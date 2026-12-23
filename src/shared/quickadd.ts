// Reads short event phrases such as "Gym Fri 7am", "Dentist tomorrow 15:30" or "Call mum 9pm".
// Returns null when the phrase has no time or day, so it can be treated as a to-do instead.

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

export function parseQuickEvent(text: string, now = new Date()): { title: string; start: number } | null {
  let rest = ` ${text.trim()} `
  let day: Date | null = null
  let hour: number | null = null
  let minute = 0

  const time = /\s(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?=\s)/i.exec(rest)
  if (time && (time[2] !== undefined || time[3] !== undefined)) {
    hour = parseInt(time[1], 10)
    minute = time[2] ? parseInt(time[2], 10) : 0
    const ap = time[3]?.toLowerCase()
    if (ap === 'pm' && hour < 12) hour += 12
    if (ap === 'am' && hour === 12) hour = 0
    if (hour > 23 || minute > 59) return null
    rest = rest.replace(time[0], ' ')
  }

  const dayWord = /\s(today|tonight|tomorrow|tmrw|mon|tue|wed|thu|fri|sat|sun)[a-z]*(?=\s)/i.exec(rest)
  if (dayWord) {
    const w = dayWord[1].toLowerCase()
    day = new Date(now)
    day.setHours(0, 0, 0, 0)
    if (w === 'tomorrow' || w === 'tmrw') day.setDate(day.getDate() + 1)
    else if (w !== 'today' && w !== 'tonight') {
      const target = WEEKDAYS.indexOf(w)
      let diff = (target - day.getDay() + 7) % 7
      if (diff === 0 && hour !== null && (hour < now.getHours() || (hour === now.getHours() && minute <= now.getMinutes()))) diff = 7
      day.setDate(day.getDate() + diff)
    }
    if (w === 'tonight' && hour !== null && hour < 12) hour += 12
    rest = rest.replace(dayWord[0], ' ')
  }

  if (hour === null && !day) return null
  const title = rest.replace(/\s+(at|on)\s*$/i, '').replace(/\s+/g, ' ').trim()
  if (!title) return null
  const start = day ?? new Date(now)
  if (!day) start.setHours(0, 0, 0, 0)
  start.setHours(hour ?? 9, minute, 0, 0)
  if (!day && start.getTime() <= now.getTime()) start.setDate(start.getDate() + 1)
  return { title, start: start.getTime() }
}

// Reads "timer 10 min", "timer 1h 30m", "focus 25" and "10 min timer". Returns seconds.
export function parseDuration(text: string): number | null {
  let total = 0
  let found = false
  const re = /(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds)?\b/gi
  for (const m of text.matchAll(re)) {
    const n = parseFloat(m[1])
    const u = (m[2] ?? 'm').toLowerCase()
    total += u.startsWith('h') ? n * 3600 : u.startsWith('s') ? n : n * 60
    found = true
  }
  return found && total > 0 ? Math.round(total) : null
}
