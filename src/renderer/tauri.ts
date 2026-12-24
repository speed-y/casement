// Connects the pages to Casement's Rust side. Loaded first on every page; in a plain browser it does
// nothing and mock.js provides sample data instead.
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import type { Bridge } from './bridge'

if ('__TAURI_INTERNALS__' in window) {
  const bridge: Bridge = {
    invoke: (cmd, args) => invoke('call', { cmd, args: args ?? {} }),
    on: (channel, cb) => {
      if (channel === 'filedrop') {
        // Files dragged over the window, with the pointer position in page pixels.
        getCurrentWebview().onDragDropEvent((e) => {
          const p = e.payload
          const pos = 'position' in p ? { x: p.position.x / devicePixelRatio, y: p.position.y / devicePixelRatio } : null
          cb({ type: p.type, paths: 'paths' in p ? p.paths : [], pos })
        })
        return
      }
      listen(channel, (e) => cb(e.payload))
    },
  }
  window.casement = bridge
}
