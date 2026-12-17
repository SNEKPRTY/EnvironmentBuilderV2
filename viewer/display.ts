import { createMotion } from './motion.ts'

/** Present completed native frames without changing the scene clock or input target. */
export function connectDisplay(source: HTMLCanvasElement, button: HTMLButtonElement, status: HTMLElement) {
  let output = document.getElementById('hybrid-view') as HTMLCanvasElement
  let effect: ReturnType<typeof createMotion> | undefined
  let observer: ResizeObserver | undefined
  let density = 0
  let sequence = 0

  function disable() {
    observer?.disconnect()
    output.removeEventListener('webglcontextlost', failed)
    effect?.dispose()
    effect = undefined
    // A disposed WebGL canvas cannot be reused immediately.
    const fresh = document.createElement('canvas')
    fresh.id = output.id
    fresh.hidden = true
    fresh.setAttribute('aria-hidden', 'true')
    output.replaceWith(fresh)
    output = fresh
    button.setAttribute('aria-pressed', 'false')
  }

  function failed() {
    disable()
    status.textContent = 'Hybrid unavailable. Showing native pixels. Check WebGL 2 or try again.'
  }

  function draw(timeMs?: number, scene = '') {
    if (!effect) return
    try {
      // History counts consecutive paints. Multiple simulation ticks may pass per paint.
      effect.draw(timeMs === undefined ? undefined : {
        tick: ++sequence, timeMs, scene, playing: true, faint: true,
      })
      density = window.devicePixelRatio
    } catch {
      failed()
    }
  }

  function enable() {
    status.textContent = ''
    try {
      effect = createMotion(source, output)
      output.addEventListener('webglcontextlost', failed)
      observer = new ResizeObserver(() => draw())
      observer.observe(source)
      output.hidden = false
      button.setAttribute('aria-pressed', 'true')
      draw()
    } catch {
      failed()
    }
  }

  button.onclick = () => effect ? disable() : enable()
  const hybrid = new URLSearchParams(location.search).get('hybrid')
  if (hybrid !== null && !/^(0|off|false)$/i.test(hybrid)) enable()

  return {
    draw,
    checkDensity() {
      if (effect && density !== window.devicePixelRatio) draw()
    },
  }
}
