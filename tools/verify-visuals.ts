import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { basename, extname, join, resolve, sep } from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { chromium, type Browser, type Page } from 'playwright-core'
import { duelPalette } from '../src/private/duel-palette.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const STUDIO_DIR = join(REPO_ROOT, 'out', 'studio-viewer')
const AUTOMATA_DIR = join(REPO_ROOT, 'out', 'automata-viewer')
const CAPTURES_DIR = join(REPO_ROOT, 'out', 'captures')
const DUEL_SET = new Set(duelPalette)
const CAST_HAIR_OUTLINE = 0x171627

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
}

interface CaptureResult {
  nativePath: string
  upscaledPath: string
  width: number
  height: number
  uniqueColors: number
  bytes: Buffer
}

/** Start a loopback-only static HTTP server on port 0 for a built viewer directory. */
async function startStaticServer(rootDir: string): Promise<{ server: Server; url: string }> {
  const absRoot = resolve(rootDir)
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405).end()
        return
      }
      const reqUrl = (req.url ?? '/').split('?')[0] ?? '/'
      const relPath = reqUrl === '/' ? 'index.html' : decodeURIComponent(reqUrl).replace(/^\/+/, '')
      const target = resolve(absRoot, relPath)
      if (target !== absRoot && !target.startsWith(absRoot + sep)) {
        res.writeHead(403).end()
        return
      }
      const data = await readFile(target)
      const mime = MIME_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream'
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': data.byteLength,
        'Cache-Control': 'no-store',
      })
      if (req.method === 'HEAD') res.end()
      else res.end(data)
    } catch {
      res.writeHead(404).end()
    }
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })

  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    server.close()
    throw new Error(`Failed to bind HTTP server for ${rootDir}`)
  }
  return { server, url: `http://127.0.0.1:${addr.port}/` }
}

/** Close an HTTP server without throwing if already closed. */
async function closeServer(server: Server | undefined): Promise<void> {
  if (!server) return
  await new Promise<void>(resolveClose => {
    server.close(() => resolveClose())
  })
}

/** Pick the first existing Chromium/Chrome binary in priority order. */
function resolveChromiumPath(): string {
  const candidates = [
    '/Users/mcthaydt/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    chromium.executablePath(),
  ]
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate
    }
  }
  throw new Error(`No Chromium executable found. Checked:\n${candidates.join('\n')}`)
}

/** Wait for a specified number of browser animation frames so render() completes. */
async function waitForFrames(page: Page, count = 2): Promise<void> {
  await page.evaluate(
    n =>
      new Promise<void>(resolveFrames => {
        let remaining = n
        const step = () => {
          remaining -= 1
          if (remaining <= 0) resolveFrames()
          else requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }),
    count,
  )
}

/** Collect page console errors and uncaught page errors for assertion. */
function collectPageErrors(page: Page, label: string): string[] {
  const errors: string[] = []
  page.on('console', msg => {
    if (msg.type() === 'error') {
      errors.push(`[${label} console.error] ${msg.text()}`)
    }
  })
  page.on('pageerror', err => {
    errors.push(`[${label} pageerror] ${err.stack || err.message}`)
  })
  return errors
}

/** Wait until the viewer finishes loading assets and renders a non-empty canvas. */
async function waitForViewerReady(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const status = document.getElementById('status')?.textContent?.trim() ?? ''
    if (status === 'Load failed') {
      const report = document.getElementById('report')?.textContent ?? ''
      throw new Error(`Viewer load failed: ${report}`)
    }
    const canvas = document.getElementById('view') as HTMLCanvasElement | null
    const viewName = document.getElementById('view-name')?.textContent?.trim() ?? ''
    return status !== '' && status !== 'Loading block' && Boolean(canvas && canvas.width > 0 && canvas.height > 0 && viewName)
  }, undefined, { timeout: 60_000 })
  await waitForFrames(page, 2)
}

/** Pause live animation if currently running so captures are deterministic. */
async function ensurePaused(page: Page): Promise<void> {
  const btn = page.locator('#pause')
  const label = (await btn.textContent())?.trim()
  if (label === 'Pause') {
    await btn.click()
    await page.waitForFunction(() => document.getElementById('status')?.textContent?.trim() === 'Paused')
  }
  await waitForFrames(page, 2)
}

/** Select a camera preset button by exact label and wait for expected canvas dimensions. */
async function selectCamera(
  page: Page,
  label: string,
  expectedWidth: number,
  expectedHeight: number,
): Promise<void> {
  await page.locator('#cameras button', { hasText: new RegExp(`^${escapeRegExp(label)}$`) }).click()
  await page.waitForFunction(
    ({ name, w, h }) => {
      const viewName = document.getElementById('view-name')?.textContent?.trim()
      const canvas = document.getElementById('view') as HTMLCanvasElement | null
      return viewName === name && canvas?.width === w && canvas?.height === h
    },
    { name: label, w: expectedWidth, h: expectedHeight },
  )
  await waitForFrames(page, 2)
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Read the native PNG bytes from #view without writing to disk. */
async function readCanvasPngBytes(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.getElementById('view') as HTMLCanvasElement | null
    if (!canvas) throw new Error('Missing #view canvas')
    return canvas.toDataURL('image/png')
  })
  const prefix = 'data:image/png;base64,'
  assert.ok(dataUrl.startsWith(prefix), 'Expected PNG data URL from #view')
  return Buffer.from(dataUrl.slice(prefix.length), 'base64')
}

/** Count unique RGB colors inside a decoded PNG image buffer. */
async function inspectImage(bytes: Buffer): Promise<{ width: number; height: number; uniqueColors: number }> {
  const img = await loadImage(bytes)
  const canvas = createCanvas(img.width, img.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const { data } = ctx.getImageData(0, 0, img.width, img.height)
  const colors = new Set<number>()
  for (let i = 0; i < data.length; i += 4) {
    colors.add((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!)
  }
  return { width: img.width, height: img.height, uniqueColors: colors.size }
}

/** Save native PNG and crisp 2x nearest-neighbor upscaled PNG to out/captures/. */
async function captureView(page: Page, filename: string): Promise<CaptureResult> {
  const bytes = await readCanvasPngBytes(page)
  const domSize = await page.evaluate(() => {
    const c = document.getElementById('view') as HTMLCanvasElement
    return { width: c.width, height: c.height }
  })

  const img = await loadImage(bytes)
  assert.equal(img.width, domSize.width, `${filename}: PNG width mismatch`)
  assert.equal(img.height, domSize.height, `${filename}: PNG height mismatch`)

  const { uniqueColors } = await inspectImage(bytes)
  assert.ok(uniqueColors > 1, `${filename}: expected non-blank render`)

  const nativePath = join(CAPTURES_DIR, filename)
  await writeFile(nativePath, bytes)

  const stem = basename(filename, extname(filename))
  const upscaledPath = join(CAPTURES_DIR, `${stem}-2x.png`)
  const upCanvas = createCanvas(img.width * 2, img.height * 2)
  const upCtx = upCanvas.getContext('2d')
  upCtx.imageSmoothingEnabled = false
  upCtx.drawImage(img, 0, 0, img.width * 2, img.height * 2)
  await writeFile(upscaledPath, upCanvas.toBuffer('image/png'))

  console.log(`Captured ${filename} (${img.width}x${img.height}, ${uniqueColors} unique RGB colors) -> ${stem}-2x.png`)
  return {
    nativePath,
    upscaledPath,
    width: img.width,
    height: img.height,
    uniqueColors,
    bytes,
  }
}

/** Advance simulation by count ticks using the inspector step button. */
async function stepTicks(page: Page, count: number): Promise<void> {
  const stepBtn = page.locator('#insp-step')
  for (let i = 0; i < count; i++) {
    await stepBtn.click()
  }
  await waitForFrames(page, 2)
}

/** Verify every pixel in a SNEKPRTY capture belongs to duelPalette (optionally excluding Cast hair-card outline 0x171627). */
async function checkDuelCapture(
  bytes: Buffer,
  filename: string,
  allowCastOutline = false,
): Promise<void> {
  const img = await loadImage(bytes)
  const canvas = createCanvas(img.width, img.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const { data } = ctx.getImageData(0, 0, img.width, img.height)
  const bad = new Map<number, number>()
  let badPixels = 0
  for (let i = 0; i < data.length; i += 4) {
    const rgb = (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!
    if (DUEL_SET.has(rgb)) continue
    if (allowCastOutline && rgb === CAST_HAIR_OUTLINE) continue
    badPixels++
    bad.set(rgb, (bad.get(rgb) ?? 0) + 1)
  }
  if (badPixels > 0) {
    const summary = [...bad.entries()]
      .slice(0, 8)
      .map(([c, n]) => `0x${c.toString(16).padStart(6, '0')}:${n}`)
      .join(', ')
    assert.fail(`${filename}: expected 0 non-DUEL pixels, found ${badPixels} (${summary})`)
  }
}

/** Verify both viewers visually, capture 14 native+2x shots, and test interactive controls. */
async function main(): Promise<void> {
  for (const dir of [STUDIO_DIR, AUTOMATA_DIR]) {
    if (!existsSync(join(dir, 'index.html'))) {
      throw new Error(`Missing built viewer at ${dir}. Build viewers before running verify:visual.`)
    }
  }

  await rm(CAPTURES_DIR, { recursive: true, force: true })
  await mkdir(CAPTURES_DIR, { recursive: true })

  let studioServer: Server | undefined
  let automataServer: Server | undefined
  let browser: Browser | undefined

  try {
    const studioSrv = await startStaticServer(STUDIO_DIR)
    studioServer = studioSrv.server
    const automataSrv = await startStaticServer(AUTOMATA_DIR)
    automataServer = automataSrv.server

    const executablePath = resolveChromiumPath()
    console.log(`Launching Chromium: ${executablePath}`)
    browser = await chromium.launch({ executablePath, headless: true })

    const studioPage = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    const automataPage = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    const studioErrors = collectPageErrors(studioPage, 'studio')
    const automataErrors = collectPageErrors(automataPage, 'automata')

    // 1. Studio viewer initial Street capture (default kof288, SNEKPRTY, Cast sidewalk, Day).
    await studioPage.goto(studioSrv.url, { waitUntil: 'domcontentloaded' })
    await waitForViewerReady(studioPage)
    const studioRenderer = await studioPage.evaluate(() => (window as unknown as { __envPerf?: { renderer?: string } }).__envPerf?.renderer)
    assert.equal(studioRenderer, 'webgl2', `Expected studio renderer to be webgl2, got ${studioRenderer}`)
    await ensurePaused(studioPage)
    assert.equal(await studioPage.locator('#insp-res').inputValue(), 'kof288')

    const streetShot = await captureView(studioPage, 'street-snekprty-kof288.png')
    assert.equal(streetShot.width, 512, 'Street preset width must be 512')
    assert.equal(streetShot.height, 288, 'Street preset height must be 288')
    assert.ok(streetShot.uniqueColors > 15, `Expected > 15 RGB colors on Street SNEKPRTY, got ${streetShot.uniqueColors}`)
    await checkDuelCapture(streetShot.bytes, 'street-snekprty-kof288.png', true)

    // Compare identical paused native frames. Presentation must never enter pin captures.
    const lighting = studioPage.locator('#insp-vertex')
    assert.ok(await lighting.isChecked())
    await lighting.uncheck()
    const unlit = await captureView(studioPage, 'street-vertex-off.png')
    assert.ok(!unlit.bytes.equals(streetShot.bytes), 'Vertex lighting had no visible effect')
    await lighting.check()
    assert.ok((await readCanvasPngBytes(studioPage)).equals(streetShot.bytes))
    await studioPage.click('#hybrid')
    const overlay = studioPage.locator('#hybrid-view')
    await overlay.waitFor({ state: 'visible' })
    const displayShot = await overlay.screenshot({ path: join(CAPTURES_DIR, 'street-hybrid.png') })
    assert.ok((await inspectImage(displayShot)).uniqueColors > 100, 'Hybrid display is blank')
    assert.ok((await readCanvasPngBytes(studioPage)).equals(streetShot.bytes))
    await studioPage.click('#hybrid')
    assert.ok(await overlay.isHidden())

    // 2. Automata viewer Street capture (default kof288, Resurrect 64, Day).
    await automataPage.goto(automataSrv.url, { waitUntil: 'domcontentloaded' })
    await waitForViewerReady(automataPage)
    const automataRenderer = await automataPage.evaluate(() => (window as unknown as { __envPerf?: { renderer?: string } }).__envPerf?.renderer)
    assert.equal(automataRenderer, 'webgl2', `Expected automata renderer to be webgl2, got ${automataRenderer}`)
    await ensurePaused(automataPage)

    const automataShot = await captureView(automataPage, 'street-automata-r64.png')
    assert.equal(automataShot.width, 512, 'Automata Street width must be 512')
    assert.equal(automataShot.height, 288, 'Automata Street height must be 288')
    assert.ok(automataShot.uniqueColors > 8, `Expected > 8 RGB colors on Street Automata, got ${automataShot.uniqueColors}`)

    // 3. Cast Close (kof288, 512x288, Cast sidewalk, Day) -> then select 'auto' for close-up pixel128 captures.
    if ((await studioPage.locator('#insp-res').inputValue()) !== 'kof288') {
      await studioPage.selectOption('#insp-res', 'kof288')
    }
    if ((await studioPage.locator('#insp-cast').inputValue()) !== 'sidewalk') {
      await studioPage.selectOption('#insp-cast', 'sidewalk')
    }
    if ((await studioPage.locator('#insp-weather').inputValue()) !== 'Day') {
      await studioPage.selectOption('#insp-weather', 'Day')
    }
    await selectCamera(studioPage, 'Cast Close', 512, 288)
    assert.equal(await studioPage.locator('#insp-res').inputValue(), 'kof288')
    assert.equal(await studioPage.locator('#insp-cast').inputValue(), 'sidewalk')
    assert.equal(await studioPage.locator('#insp-weather').inputValue(), 'Day')
    const castShot = await captureView(studioPage, 'cast-closeup-kof288.png')
    assert.equal(castShot.width, 512, 'Cast Close width must be 512')
    assert.equal(castShot.height, 288, 'Cast Close height must be 288')
    assert.ok(castShot.uniqueColors > 20, `Expected > 20 RGB colors on Cast Close, got ${castShot.uniqueColors}`)
    await checkDuelCapture(castShot.bytes, 'cast-closeup-kof288.png', true)

    // 3b. Rotated Cast Close angle looking across Orchard Avenue into the Diet AAA horizon buildings & viaduct.
    const viewBox = await studioPage.locator('#view').boundingBox()
    assert.ok(viewBox, 'Missing #view boundingBox')
    const dragStartX = viewBox.x + viewBox.width * 0.2
    const dragY = viewBox.y + viewBox.height * 0.5
    await studioPage.mouse.move(dragStartX, dragY)
    await studioPage.mouse.down()
    await studioPage.mouse.move(dragStartX + 330, dragY, { steps: 10 })
    await studioPage.mouse.up()
    await waitForFrames(studioPage, 2)
    const castHorizonShot = await captureView(studioPage, 'cast-close-horizon.png')
    assert.equal(castHorizonShot.width, 512, 'Cast Close Horizon width must be 512')
    assert.equal(castHorizonShot.height, 288, 'Cast Close Horizon height must be 288')
    assert.ok(castHorizonShot.uniqueColors > 20, `Expected > 20 RGB colors on Cast Close Horizon, got ${castHorizonShot.uniqueColors}`)
    await checkDuelCapture(castHorizonShot.bytes, 'cast-close-horizon.png', true)
    await studioPage.click('#reframe')
    await waitForFrames(studioPage, 2)

    await studioPage.selectOption('#insp-res', 'auto')
    assert.equal(await studioPage.locator('#insp-res').inputValue(), 'auto')
    await waitForFrames(studioPage, 2)

    // 4. Grocery Close (auto resolution -> pixel128, 228x128).
    await selectCamera(studioPage, 'Grocery Close', 228, 128)
    const groceryShot = await captureView(studioPage, 'grocery-closeup-pixel128.png')
    assert.equal(groceryShot.width, 228, 'Grocery Close width must be 228')
    assert.equal(groceryShot.height, 128, 'Grocery Close height must be 128')
    await checkDuelCapture(groceryShot.bytes, 'grocery-closeup-pixel128.png', false)

    // 5. Washer Close (auto resolution -> pixel128, 228x128) with 1 tick stepped for drum glow.
    await selectCamera(studioPage, 'Washer Close', 228, 128)
    await stepTicks(studioPage, 1)
    const washerShot = await captureView(studioPage, 'washer-anatomy-pixel128.png')
    assert.equal(washerShot.width, 228, 'Washer Close width must be 228')
    assert.equal(washerShot.height, 128, 'Washer Close height must be 128')
    await checkDuelCapture(washerShot.bytes, 'washer-anatomy-pixel128.png', false)

    // 6. Apartment preset (kof288, 512x288).
    await selectCamera(studioPage, 'Apartment', 512, 288)
    const apartmentShot = await captureView(studioPage, 'apartment-window-kof288.png')
    assert.equal(apartmentShot.width, 512, 'Apartment width must be 512')
    assert.equal(apartmentShot.height, 288, 'Apartment height must be 288')
    await checkDuelCapture(apartmentShot.bytes, 'apartment-window-kof288.png', false)

    // 7. Street Rain (~15 stepped ticks so rain streaks fall across the street).
    await selectCamera(studioPage, 'Street', 512, 288)
    await studioPage.selectOption('#insp-weather', 'Rain')
    await stepTicks(studioPage, 15)
    const rainShot = await captureView(studioPage, 'street-dusk-rain.png')
    await checkDuelCapture(rainShot.bytes, 'street-dusk-rain.png', true)

    // 8. Street Night with Storefront Spill checked.
    if (!(await studioPage.locator('#insp-spill').isChecked())) {
      await studioPage.locator('#insp-spill').check()
    }
    await studioPage.selectOption('#insp-weather', 'Night')
    await waitForFrames(studioPage, 2)
    const nightShot = await captureView(studioPage, 'street-night.png')
    await checkDuelCapture(nightShot.bytes, 'street-night.png', true)

    // 8b. Street Night with hinged double storefront doors open.
    await studioPage.click('#doors')
    await studioPage.waitForFunction(() => document.getElementById('doors')?.textContent?.trim() === 'Close doors')
    await ensurePaused(studioPage)
    await stepTicks(studioPage, 25)
    const nightDoorsShot = await captureView(studioPage, 'street-night-doors-open.png')
    assert.equal(nightDoorsShot.width, 512, 'Street Night Doors Open width must be 512')
    assert.equal(nightDoorsShot.height, 288, 'Street Night Doors Open height must be 288')
    await checkDuelCapture(nightDoorsShot.bytes, 'street-night-doors-open.png', true)

    // 8c. Cast Close in Night weather with hinged doors open (directional scene lights + normal relief).
    await selectCamera(studioPage, 'Cast Close', 512, 288)
    await waitForFrames(studioPage, 2)
    const castNightShot = await captureView(studioPage, 'cast-close-night-doors-open.png')
    assert.equal(castNightShot.width, 512, 'Cast Close Night Doors Open width must be 512')
    assert.equal(castNightShot.height, 288, 'Cast Close Night Doors Open height must be 288')
    assert.ok(castNightShot.uniqueColors > 15, `Expected > 15 RGB colors on Cast Close Night, got ${castNightShot.uniqueColors}`)
    await checkDuelCapture(castNightShot.bytes, 'cast-close-night-doors-open.png', true)

    await selectCamera(studioPage, 'Street', 512, 288)
    await studioPage.click('#doors')
    await studioPage.waitForFunction(() => document.getElementById('doors')?.textContent?.trim() === 'Open doors')
    await ensurePaused(studioPage)
    await stepTicks(studioPage, 25)

    // 9. Damage fracture sequence -> capture after completion -> reset back to intact block.
    await studioPage.selectOption('#insp-weather', 'Day')
    await waitForFrames(studioPage, 1)
    await studioPage.click('#damage')
    await studioPage.waitForFunction(
      () => {
        const restore = document.getElementById('restore') as HTMLButtonElement | null
        const damage = document.getElementById('damage') as HTMLButtonElement | null
        return Boolean(restore && !restore.hidden && damage && !damage.disabled && damage.textContent?.includes('Replay'))
      },
      undefined,
      { timeout: 45_000 },
    )
    await ensurePaused(studioPage)
    const damageShot = await captureView(studioPage, 'damage-after-fracture.png')
    await checkDuelCapture(damageShot.bytes, 'damage-after-fracture.png', false)

    await studioPage.click('#reset')
    await studioPage.waitForFunction(() => (document.getElementById('report')?.textContent ?? '').includes('Intact'))
    await ensurePaused(studioPage)

    // Interactive assertion A: textureScale 0.5 -> 1.5 -> Reset 0.5 changes rendered native bytes.
    await selectCamera(studioPage, 'Grocery Close', 228, 128)
    assert.equal(await studioPage.locator('#insp-weather').inputValue(), 'Day')
    assert.equal(await studioPage.locator('#insp-scale').inputValue(), '0.5')
    const texBefore = await readCanvasPngBytes(studioPage)

    await studioPage.locator('#insp-scale').evaluate((input: HTMLInputElement) => {
      input.value = '1.5'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await studioPage.waitForFunction(() => document.getElementById('insp-scale-v')?.textContent?.trim() === '1.50')
    await waitForFrames(studioPage, 2)
    const texAfter = await readCanvasPngBytes(studioPage)
    assert.ok(!texBefore.equals(texAfter), 'Expected textureScale 0.5 -> 1.5 to change rendered PNG bytes')

    await studioPage.click('#insp-reset-tex')
    await studioPage.waitForFunction(() => document.getElementById('insp-scale-v')?.textContent?.trim() === '0.50')
    assert.equal(await studioPage.locator('#insp-scale').inputValue(), '0.5')
    await waitForFrames(studioPage, 2)
    console.log('Verified interactive textureScale reactivity (0.5 -> 1.5 -> Reset 0.5)')

    // Interactive assertion B: Pin Feedback & Zero-Diff Recall.
    await selectCamera(studioPage, 'Street', 512, 288)
    await studioPage.selectOption('#insp-weather', 'Day')
    await waitForFrames(studioPage, 2)

    await studioPage.click('#pin-btn')
    await studioPage.waitForSelector('#frameNotes[open]')
    await studioPage.click('#pinFrame')
    await studioPage.fill('#noteText', 'Visual check pin')
    await studioPage.click('#saveNote')
    await studioPage.waitForSelector('#noteList .card')
    await studioPage.click('#doneNotes')
    await studioPage.waitForFunction(() => !document.querySelector('#frameNotes[open]'))

    // Switch away to Apartment + Dusk, then recall the saved Street Day pin note.
    await selectCamera(studioPage, 'Apartment', 512, 288)
    await studioPage.selectOption('#insp-weather', 'Dusk')
    await waitForFrames(studioPage, 2)

    await studioPage.click('#pin-btn')
    await studioPage.waitForSelector('#frameNotes[open]')
    await studioPage.click('#noteList .card')
    await studioPage.click('#recallNote')
    await studioPage.waitForFunction(() => !document.querySelector('#frameNotes[open]'))

    const recalledView = (await studioPage.textContent('#view-name'))?.trim()
    const recalledSector = (await studioPage.textContent('#sector-name'))?.trim()
    const recalledWeather = await studioPage.locator('#insp-weather').inputValue()
    assert.equal(recalledView, 'Street', `Expected recalled view-name to be Street, got ${recalledView}`)
    assert.equal(recalledSector, 'Street', `Expected recalled sector-name to be Street, got ${recalledSector}`)
    assert.equal(recalledWeather, 'Day', `Expected recalled weather to be Day, got ${recalledWeather}`)

    // Reopen feedback and select the saved card to inspect native pixel diff & pin neighborhood diff.
    await studioPage.click('#pin-btn')
    await studioPage.waitForSelector('#frameNotes[open]')
    await studioPage.click('#noteList .card')
    await studioPage.waitForFunction(() => {
      const noteDiff = document.getElementById('noteDifference')?.textContent ?? ''
      const pinDiff = document.getElementById('pinDifference')
      return (
        noteDiff.includes('pixels changed') &&
        !noteDiff.includes('Comparing') &&
        Boolean(pinDiff && !pinDiff.hidden && (pinDiff.textContent ?? '').includes('pixels changed'))
      )
    })

    const noteDiffText = (await studioPage.textContent('#noteDifference'))?.trim() ?? ''
    const pinDiffText = (await studioPage.textContent('#pinDifference'))?.trim() ?? ''
    assert.match(noteDiffText, /^0 of [\d,]+ pixels changed$/, `Unexpected full-frame recall diff: ${noteDiffText}`)
    assert.match(pinDiffText, /\b0 pixels changed$/, `Unexpected #pinDifference recall diff: ${pinDiffText}`)
    await studioPage.click('#doneNotes')
    await studioPage.waitForFunction(() => !document.querySelector('#frameNotes[open]'))
    console.log(`Verified Pin Feedback & Zero-Diff Recall (${noteDiffText}; pin: ${pinDiffText})`)

    // Hero kof288 captures (10..13): select kof288 resolution and retain default kof288 afterward.
    if ((await studioPage.locator('#insp-res').inputValue()) !== 'kof288') {
      await studioPage.selectOption('#insp-res', 'kof288')
    }
    if ((await studioPage.locator('#insp-cast').inputValue()) !== 'sidewalk') {
      await studioPage.selectOption('#insp-cast', 'sidewalk')
    }
    if ((await studioPage.locator('#insp-weather').inputValue()) !== 'Day') {
      await studioPage.selectOption('#insp-weather', 'Day')
    }
    await ensurePaused(studioPage)

    // 10. Rail Transit (kof288, Day, Cast sidewalk).
    await selectCamera(studioPage, 'Rail', 512, 288)
    const railShot = await captureView(studioPage, 'rail-transit-kof288.png')
    assert.equal(railShot.width, 512, 'Rail width must be 512')
    assert.equal(railShot.height, 288, 'Rail height must be 288')
    assert.ok(railShot.uniqueColors > 15, `Expected > 15 RGB colors on Rail, got ${railShot.uniqueColors}`)
    await checkDuelCapture(railShot.bytes, 'rail-transit-kof288.png', true)

    // 11. Grocery Interior (kof288, Day).
    await selectCamera(studioPage, 'Grocery', 512, 288)
    const groceryWideShot = await captureView(studioPage, 'grocery-interior-kof288.png')
    assert.equal(groceryWideShot.width, 512, 'Grocery width must be 512')
    assert.equal(groceryWideShot.height, 288, 'Grocery height must be 288')
    assert.ok(groceryWideShot.uniqueColors > 15, `Expected > 15 RGB colors on Grocery, got ${groceryWideShot.uniqueColors}`)
    await checkDuelCapture(groceryWideShot.bytes, 'grocery-interior-kof288.png', false)

    // 12. Laundry Wide (Washer preset, kof288, Day, after stepping 1 tick cleanly).
    await selectCamera(studioPage, 'Washer', 512, 288)
    await stepTicks(studioPage, 1)
    const laundryWideShot = await captureView(studioPage, 'laundry-wide-kof288.png')
    assert.equal(laundryWideShot.width, 512, 'Washer width must be 512')
    assert.equal(laundryWideShot.height, 288, 'Washer height must be 288')
    assert.ok(laundryWideShot.uniqueColors > 15, `Expected > 15 RGB colors on Washer, got ${laundryWideShot.uniqueColors}`)
    await checkDuelCapture(laundryWideShot.bytes, 'laundry-wide-kof288.png', false)

    // 12b. Laundry West Wall & Window Sill (orbited inside laundry facing x=2 tiled wall + south sill).
    await studioPage.locator('#view').focus()
    for (let k = 0; k < 24; k++) {
      await studioPage.keyboard.press('ArrowRight')
    }
    await waitForFrames(studioPage, 2)
    const laundryWestShot = await captureView(studioPage, 'laundry-west-wall.png')
    assert.equal(laundryWestShot.width, 512, 'Laundry West Wall width must be 512')
    assert.equal(laundryWestShot.height, 288, 'Laundry West Wall height must be 288')
    assert.ok(laundryWestShot.uniqueColors > 15, `Expected > 15 RGB colors on Laundry West Wall, got ${laundryWestShot.uniqueColors}`)
    await checkDuelCapture(laundryWestShot.bytes, 'laundry-west-wall.png', false)
    await studioPage.click('#reframe')
    await waitForFrames(studioPage, 2)

    // 13. Courtyard Overview (kof288, Day).
    await selectCamera(studioPage, 'Courtyard', 512, 288)
    const courtyardShot = await captureView(studioPage, 'courtyard-overview-kof288.png')
    assert.equal(courtyardShot.width, 512, 'Courtyard width must be 512')
    assert.equal(courtyardShot.height, 288, 'Courtyard height must be 288')
    assert.ok(courtyardShot.uniqueColors > 15, `Expected > 15 RGB colors on Courtyard, got ${courtyardShot.uniqueColors}`)
    await checkDuelCapture(courtyardShot.bytes, 'courtyard-overview-kof288.png', true)

    assert.equal(await studioPage.locator('#insp-res').inputValue(), 'kof288')

    // Perf benchmarks (512x288 kof288, Day, Cast sidewalk): 30-frame live & continuous orbit checks (<= 14.0 ms median).
    const summarizeSamples = (label: string, samples: number[]) => {
      assert.ok(samples.length >= 20, `${label}: expected >= 20 samples, got ${samples.length}`)
      const sorted = [...samples].sort((a, b) => a - b)
      const median = sorted[Math.floor(sorted.length / 2)]!
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!
      console.log(`[perf] ${label}: CPU submission median ${median.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms (${samples.length} frames)`)
      assert.ok(median <= 14.0, `${label} median render time ${median.toFixed(2)} ms exceeded 14.0 ms (60 FPS budget)`)
    }

    const ensureLive = async () => {
      const text = (await studioPage.locator('#pause').textContent())?.trim()
      if (text === 'Play') {
        await studioPage.click('#pause')
        await studioPage.waitForFunction(() => document.getElementById('status')?.textContent?.trim() === 'Live preview')
      }
      await waitForFrames(studioPage, 2)
    }

    const collectLiveSamples = async (frameCount: number): Promise<number[]> => {
      return studioPage.evaluate(count => {
        return new Promise<number[]>(resolve => {
          const perf = (window as unknown as { __envPerf: { samples: number[] } }).__envPerf
          perf.samples.length = 0
          let rafs = 0
          const poll = () => {
            rafs++
            if (perf.samples.length >= count || rafs >= count + 60) {
              resolve(perf.samples.slice(0, count))
              return
            }
            requestAnimationFrame(poll)
          }
          requestAnimationFrame(poll)
        })
      }, frameCount)
    }

    // Submission times do not include all queued GPU work. Report browser
    // cadence separately since the host display and compositor affect it.
    async function measureCadence(label: string) {
      await waitForFrames(studioPage, 12)
      const elapsed = await studioPage.evaluate(async () => {
        const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve))
        const start = await frame()
        let end = start
        for (let i = 0; i < 60; i++) end = await frame()
        return end - start
      })
      console.log(`[cadence] ${label}: ${(60000 / elapsed).toFixed(1)} FPS across 60 animation frames`)
    }

    // Benchmark 1: Street live
    await selectCamera(studioPage, 'Street', 512, 288)
    await ensureLive()
    const streetLiveSamples = await collectLiveSamples(30)
    summarizeSamples('Street live (512x288)', streetLiveSamples)

    await measureCadence('Street')
    await studioPage.click('#hybrid')
    await measureCadence('Street Hybrid')
    await studioPage.click('#hybrid')

    // Benchmark 2: Street continuous orbit (live + 30 per-frame pointer sweeps)
    await ensurePaused(studioPage)
    await ensureLive()
    const box = await studioPage.locator('#view').boundingBox()
    assert.ok(box, 'Missing #view box for orbit benchmark')
    const startX = box.x + box.width * 0.35
    const midY = box.y + box.height * 0.5
    await studioPage.mouse.move(startX, midY)
    await studioPage.mouse.down()
    await studioPage.evaluate(() => {
      ;(window as unknown as { __envPerf: { samples: number[] } }).__envPerf.samples.length = 0
    })
    for (let i = 1; i <= 30; i++) {
      await studioPage.mouse.move(startX + i * 4, midY)
      await waitForFrames(studioPage, 1)
    }
    await studioPage.mouse.up()
    const streetOrbitSamples = await studioPage.evaluate(
      () => (window as unknown as { __envPerf: { samples: number[] } }).__envPerf.samples.slice(0, 30),
    )
    summarizeSamples('Street continuous orbit (512x288)', streetOrbitSamples)

    // Benchmark 3: Cast Close live
    await selectCamera(studioPage, 'Cast Close', 512, 288)
    await ensureLive()
    const castLiveSamples = await collectLiveSamples(30)
    summarizeSamples('Cast Close live (512x288)', castLiveSamples)
    await measureCadence('Cast Close')
    await ensurePaused(studioPage)

    assert.deepEqual(studioErrors, [], `Studio console/page errors detected:\n${studioErrors.join('\n')}`)
    assert.deepEqual(automataErrors, [], `Automata console/page errors detected:\n${automataErrors.join('\n')}`)
    console.log('All visual verification captures, CPU timing checks, & interactive assertions passed with 0 console/page errors.')
  } finally {
    await browser?.close()
    await closeServer(studioServer)
    await closeServer(automataServer)
  }
}

await main()
