import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { mockApps, mockMedia, mockWindows } from '../shared/mockdata'

// Runs casement-helper.exe and speaks its line-delimited JSON protocol (see helper/Program.cs).
// Events: windows, media, system, wallpaper, launcher, switcher, fullscreen, log.
export interface Helper extends EventEmitter {
  call<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>
  stop(): void
}

export function helperPath(resourcesPath: string, appPath: string): string | null {
  for (const p of [join(resourcesPath, 'helper', 'casement-helper.exe'), join(appPath, 'build', 'helper', 'casement-helper.exe')]) {
    if (existsSync(p)) return p
  }
  return null
}

export class NativeHelper extends EventEmitter implements Helper {
  private proc: ChildProcessWithoutNullStreams
  private next = 1
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  private buffer = ''

  constructor(exe: string) {
    super()
    this.proc = spawn(exe, ['--owner-pid', String(process.pid)], { windowsHide: true })
    this.proc.stdout.setEncoding('utf8')
    this.proc.stdout.on('data', (chunk: string) => {
      this.buffer += chunk
      let nl: number
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, nl)
        this.buffer = this.buffer.slice(nl + 1)
        if (line.trim()) this.handle(line)
      }
    })
    this.proc.stderr.on('data', (d) => console.error('[helper]', String(d)))
    this.proc.on('exit', (code) => this.emit('exit', code))
  }

  private handle(line: string) {
    let msg: any
    try { msg = JSON.parse(line) } catch { return }
    if (msg.event) { this.emit(msg.event, msg.data); return }
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    if (msg.ok) p.resolve(msg.result)
    else p.reject(new Error(msg.error))
  }

  call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    const id = this.next++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.proc.stdin.write(JSON.stringify({ id, cmd, args }) + '\n')
    })
  }

  stop() {
    this.proc.stdin.end()
  }
}

// Stands in for the helper on macOS and Linux, so the interface can be developed anywhere.
export class MockHelper extends EventEmitter implements Helper {
  private timers: NodeJS.Timeout[] = []

  constructor() {
    super()
    setTimeout(() => {
      this.emit('windows', mockWindows)
      this.emit('media', mockMedia())
    }, 300)
    this.timers.push(setInterval(() => {
      const cpu = 20 + Math.round(Math.random() * 30)
      this.emit('system', { cpu, memory: 62, memoryUsedGB: 19.8, battery: { present: true, percent: 84, charging: false }, volume: { level: 0.6, muted: false } })
    }, 2000))
  }

  async call<T>(cmd: string): Promise<T> {
    if (cmd === 'apps') return mockApps as T
    if (cmd === 'thumbs') return {} as T
    if (cmd === 'volume') return { level: 0.6, muted: false } as T
    return null as T
  }

  stop() {
    this.timers.forEach(clearInterval)
  }
}
