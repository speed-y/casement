import { parseIcs } from '../shared/ics'
import { parseLrc } from '../shared/lrc'
import type { CalEvent, LyricLine, Settings, Weather } from '../shared/types'

const UA = { 'User-Agent': 'Casement/0.1 (open source Windows bar)' }

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: UA })
  if (!res.ok) throw new Error(`${res.status} ${url}`)
  return res.json()
}

// Forecast from Open-Meteo, which needs no key. The town is looked up once by name.
export async function fetchWeather(settings: Settings): Promise<Weather | null> {
  if (!settings.city.trim()) return null
  const geo = await getJson(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(settings.city.trim())}`)
  const place = geo.results?.[0]
  if (!place) return null
  const unit = settings.units === 'fahrenheit' ? '&temperature_unit=fahrenheit' : ''
  const f = await getJson(
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
      `&current=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=6${unit}`,
  )
  return {
    place: place.name,
    temperature: Math.round(f.current.temperature_2m),
    code: f.current.weather_code,
    high: Math.round(f.daily.temperature_2m_max[0]),
    low: Math.round(f.daily.temperature_2m_min[0]),
    daily: f.daily.time.map((date: string, i: number) => ({
      date,
      code: f.daily.weather_code[i],
      high: Math.round(f.daily.temperature_2m_max[i]),
      low: Math.round(f.daily.temperature_2m_min[i]),
    })),
  }
}

// Synced lyrics from LRCLIB, a free community database. Returns [] when a song has none.
export async function fetchLyrics(artist: string, title: string, album: string, duration: number): Promise<LyricLine[]> {
  const q = new URLSearchParams({ artist_name: artist, track_name: title, album_name: album, duration: String(Math.round(duration)) })
  try {
    const hit = await getJson(`https://lrclib.net/api/get?${q}`)
    if (hit.syncedLyrics) return parseLrc(hit.syncedLyrics)
  } catch { /* fall through to a looser search */ }
  try {
    const list = await getJson(`https://lrclib.net/api/search?${new URLSearchParams({ track_name: title, artist_name: artist })}`)
    const match = list.find((x: any) => x.syncedLyrics)
    return match ? parseLrc(match.syncedLyrics) : []
  } catch {
    return []
  }
}

// Reads each calendar's iCal address. Google and Outlook both offer a private one in their settings.
export async function fetchCalendars(urls: string[]): Promise<CalEvent[]> {
  const from = Date.now() - 86400000
  const to = Date.now() + 21 * 86400000
  const all = await Promise.all(urls.filter(Boolean).map(async (url) => {
    try {
      const res = await fetch(url.replace(/^webcal:/, 'https:'), { headers: UA })
      return res.ok ? parseIcs(await res.text(), url, from, to) : []
    } catch {
      return []
    }
  }))
  return all.flat()
}
