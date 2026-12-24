// Frosted glass. A transparent window cannot blur the desktop behind it, so each glass surface
// draws the wallpaper itself, blurred, lined up with where the wallpaper really is on screen.
// CSS does the drawing (see .surface::before): this sets the image, its "Fill" size on the screen,
// and the offset of this window on that screen.
import { bridge } from './bridge'

interface Desk { x: number; y: number; w: number; h: number }

function desk(): Desk {
  const mock = (window as { __desk?: Desk }).__desk
  return mock ?? { x: window.screenX, y: window.screenY, w: screen.width, h: screen.height }
}

let image: HTMLImageElement | null = null
let lastKey = ''

function fit() {
  if (!image?.naturalWidth) return
  const d = desk()
  const key = `${image.src.length}:${d.x}:${d.y}:${d.w}:${d.h}`
  if (key === lastKey) return
  lastKey = key
  // Windows' default "Fill" scales the picture to cover the screen and centres it.
  const scale = Math.max(d.w / image.naturalWidth, d.h / image.naturalHeight)
  const w = image.naturalWidth * scale
  const h = image.naturalHeight * scale
  const r = document.documentElement.style
  r.setProperty('--wall-w', `${w}px`)
  r.setProperty('--wall-h', `${h}px`)
  r.setProperty('--wx', `${(d.w - w) / 2 - d.x}px`)
  r.setProperty('--wy', `${(d.h - h) / 2 - d.y}px`)
}

async function setWallpaper(url: string | null) {
  if (!url) return
  const img = new Image()
  img.src = url
  try { await img.decode() } catch { return }
  image = img
  lastKey = ''
  document.documentElement.style.setProperty('--wall', `url("${url}")`)
  fit()
}

export function initGlass() {
  bridge().on('wallpaper', setWallpaper)
  bridge().invoke<string | null>('wallpaper').then(setWallpaper)
  window.addEventListener('resize', fit)
  // The launcher and the bar move when settings or screens change; follow them.
  setInterval(fit, 1500)
}
