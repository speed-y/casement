// Quick chat (Win+Alt+Space, or Tab in the launcher). Rust sends the conversation to the chosen AI
// and streams the reply back as "chat" events.
import type { AppState, ChatProvider } from '../shared/types'
import { applyPalette, bridge, h } from './bridge'
import { initGlass } from './glass'
import { icon } from './icons'

initGlass()
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const log = $('log'), q = $<HTMLTextAreaElement>('q'), provider = $<HTMLSelectElement>('provider'), model = $<HTMLInputElement>('model')
const keyrow = $('keyrow'), key = $<HTMLInputElement>('key'), box = document.querySelector('.box') as HTMLElement
$('ico').innerHTML = icon('sparkle', 18)
$('clear').innerHTML = icon('plus', 16)
$('close').innerHTML = icon('x', 16)

const DEFAULT_MODEL: Record<ChatProvider, string> = { 'claude-cli': 'plan default', 'codex-cli': 'plan default', anthropic: 'claude-sonnet-4-5', openai: 'gpt-5-mini', xai: 'grok-4' }
const KEY: Partial<Record<ChatProvider, { secret: string; label: string }>> = {
  xai: { secret: 'chat.xai', label: 'xAI API key (console.x.ai)' },
  anthropic: { secret: 'chat.anthropic', label: 'Anthropic API key (console.anthropic.com)' },
  openai: { secret: 'chat.openai', label: 'OpenAI API key (platform.openai.com)' },
}

let state: AppState | null = null
let messages: { role: 'user' | 'assistant'; content: string }[] = []
let reply: { id: string; el: HTMLElement; text: string } | null = null

const chosen = () => provider.value as ChatProvider
const chatSettings = () => state?.settings.chat ?? { provider: 'claude-cli' as ChatProvider, models: {} }

function syncHeader() {
  const p = chosen()
  model.placeholder = DEFAULT_MODEL[p]
  model.value = chatSettings().models[p] ?? ''
  const k = KEY[p]
  keyrow.classList.toggle('show', !!k && !state?.secrets.includes(k.secret))
  if (k) key.placeholder = k.label
}

function save(patch: Partial<AppState['settings']['chat']>) {
  bridge().invoke('settingsSet', { patch: { chat: { ...chatSettings(), ...patch } } })
}

// Enough Markdown for chat replies: code blocks, inline code and bold, on escaped text.
function markdown(text: string): string {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const parts = esc.split(/```/)
  return parts.map((part, i) => i % 2
    ? `<pre><code>${part.replace(/^[\w+-]*\n/, '')}</code></pre>`
    : part.replace(i ? /^\n+/ : /^$/, '').replace(i < parts.length - 1 ? /\n+$/ : /^$/, '').replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')).join('')
}

function render() {
  if (!messages.length) {
    log.replaceChildren(h('div', { class: 'empty' }, h('b', {}, 'Ask anything'), 'Enter sends · Shift+Enter for a new line · Esc closes', h('br'), 'Win+Alt+Space opens this from anywhere'))
    return
  }
  log.replaceChildren(...messages.map((m) => h('div', { class: `msg ${m.role}`, html: markdown(m.content) })))
}

function scroll() { log.scrollTop = log.scrollHeight }

function send(text: string) {
  text = text.trim()
  if (!text || reply) return
  if (!messages.length) log.replaceChildren()
  messages.push({ role: 'user', content: text })
  log.append(h('div', { class: 'msg user', html: markdown(text) }))
  const el = h('div', { class: 'msg assistant pending' })
  log.append(el)
  scroll()
  reply = { id: `c${Date.now()}`, el, text: '' }
  setBusy(true)
  bridge().invoke('chatSend', { id: reply.id, provider: chosen(), model: model.value.trim(), messages })
  q.value = ''
  grow()
}

function setBusy(busy: boolean) { $('send').textContent = busy ? 'Stop' : 'Send' }

function finish(error?: string) {
  if (!reply) return
  reply.el.classList.remove('pending')
  if (reply.text) messages.push({ role: 'assistant', content: reply.text })
  else reply.el.remove()
  if (error) log.append(h('div', { class: 'msg error' }, error))
  reply = null
  setBusy(false)
  scroll()
}

bridge().on('chat', (e: { id: string; delta?: string; done?: boolean; error?: string }) => {
  if (!reply || e.id !== reply.id) return
  if (e.delta) { reply.text += e.delta; reply.el.innerHTML = markdown(reply.text); scroll() }
  if (e.done || e.error) finish(e.error)
})

function grow() { q.style.height = 'auto'; q.style.height = `${Math.min(140, q.scrollHeight)}px` }

q.addEventListener('input', grow)
q.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(q.value) }
})
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') bridge().invoke('chatHide') })
$('send').addEventListener('click', () => { if (reply) { bridge().invoke('chatStop'); finish() } else send(q.value) })
$('close').addEventListener('click', () => bridge().invoke('chatHide'))
$('clear').addEventListener('click', () => { if (reply) { bridge().invoke('chatStop'); finish() } messages = []; render(); q.focus() })
provider.addEventListener('change', () => { save({ provider: chosen() }); syncHeader() })
model.addEventListener('change', () => save({ models: { ...chatSettings().models, [chosen()]: model.value.trim() } }))
$('savekey').addEventListener('click', () => {
  const k = KEY[chosen()]
  if (!k || !key.value.trim()) return
  bridge().invoke('secretSet', { name: k.secret, value: key.value.trim() })
  key.value = ''
  keyrow.classList.remove('show')
  q.focus()
})

bridge().on('chat-open', (e: { text?: string | null }) => {
  box.classList.remove('opening'); void box.offsetWidth; box.classList.add('opening')
  q.focus()
  if (e?.text) send(e.text)
})
function onState(s: AppState) {
  const first = !state
  state = s
  applyPalette(s)
  if (first) provider.value = chatSettings().provider
  syncHeader()
}
bridge().on('state', onState)
bridge().invoke<AppState>('getState').then((s) => { if (s) onState(s) })
render()
q.focus()
