import { usesOrchard } from '../src/scene.ts'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, watch } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  bundleViewer,
  loadBlockAssets,
  readViewerTemplates,
  renderViewerHtml,
  REPO_ROOT,
  type BundledViewer,
  type ViewerProfile,
} from './bundle.ts'
import { readReview, type Review } from './feedback-record.ts'
import { compileAnatomy, DEFAULT_ANATOMY_DIR } from '../src/anatomy/build-block.ts'
import { encodeAnatomyPack } from '../src/anatomy/mesh-codec.ts'
import type { Block } from '../src/sectors.ts'

const MAX_REVIEW_BYTES = 2 * 1024 * 1024
const WATCH_DEBOUNCE_MS = 120
const PNG_PREFIX = 'data:image/png;base64,'

const MIME_TYPES: Record<string, string> = {
  '.bin': 'application/octet-stream',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
}

/** Accept only exact loopback HTTP origins matching the server's active port. */
export function isLoopbackOrigin(origin: string | undefined, port: number): boolean {
  if (!origin || !Number.isInteger(port) || port <= 0 || port > 65535) return false
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`
}

function resolveCanonical(target: string): string {
  const abs = resolve(target)
  let current = abs
  const tail: string[] = []
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) return abs
    tail.unshift(basename(current))
    current = parent
  }
  const realBase = realpathSync(current)
  return tail.length ? join(realBase, ...tail) : realBase
}

function isSameOrInside(candidate: string, ancestor: string): boolean {
  const prefix = ancestor.endsWith(sep) ? ancestor : ancestor + sep
  return candidate === ancestor || candidate.startsWith(prefix)
}

/** Verify feedback writes stay strictly outside the repo checkout and source block folder. */
export function isAllowedFeedbackDir(dir: string, repoRoot: string, blockDir: string): boolean {
  if (!dir || !dir.trim()) return false
  const candidate = resolveCanonical(dir)
  const repo = resolveCanonical(repoRoot)
  const block = resolveCanonical(blockDir)
  if (isSameOrInside(candidate, repo)) return false
  if (isSameOrInside(candidate, block)) return false
  if (isSameOrInside(repo, candidate)) return false
  return true
}

function parseProfile(value: string): ViewerProfile {
  if (value === 'snekprty' || value === 'automata') return value
  throw new Error(`Invalid --profile "${value}". Expected snekprty or automata.`)
}

function readOptionValue(argv: string[], index: number, flag: string, inline?: string): { value: string; nextIndex: number } {
  const value = inline ?? argv[index + 1]
  if (!value || (!inline && value.startsWith('-'))) {
    throw new Error(`Missing value for ${flag}`)
  }
  return { value, nextIndex: inline !== undefined ? index : index + 1 }
}

function parseDevArgs(argv: string[]) {
  const positional: string[] = []
  let profile: ViewerProfile = 'automata'
  let castDir: string | undefined
  let neutralDir: string | undefined
  let anatomyDir: string | undefined

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--profile' || arg.startsWith('--profile=')) {
      const inline = arg.startsWith('--profile=') ? arg.slice('--profile='.length) : undefined
      const parsed = readOptionValue(argv, i, '--profile', inline)
      profile = parseProfile(parsed.value)
      i = parsed.nextIndex
    } else if (arg === '--cast' || arg.startsWith('--cast=')) {
      const inline = arg.startsWith('--cast=') ? arg.slice('--cast='.length) : undefined
      const parsed = readOptionValue(argv, i, '--cast', inline)
      castDir = parsed.value
      i = parsed.nextIndex
    } else if (arg === '--anatomy' || arg.startsWith('--anatomy=')) {
      const parsed = readOptionValue(argv, i, '--anatomy', arg.startsWith('--anatomy=') ? arg.slice('--anatomy='.length) : undefined)
      anatomyDir = resolve(parsed.value)
      i = parsed.nextIndex
    } else if (arg === '--neutral' || arg.startsWith('--neutral=')) {
      const inline = arg.startsWith('--neutral=') ? arg.slice('--neutral='.length) : undefined
      const parsed = readOptionValue(argv, i, '--neutral', inline)
      neutralDir = parsed.value
      i = parsed.nextIndex
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else {
      positional.push(arg)
    }
  }

  const [blockDir = 'out/orchard-block', portText = '5174', ...extra] = positional
  if (extra.length > 0 || !/^\d+$/.test(portText)) {
    throw new Error('Use node viewer/dev.ts [block-dir=out/orchard-block] [port=5174] [--profile snekprty|automata] [--cast <dir>] [--neutral <dir>]')
  }
  const port = Number(portText)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${portText}`)
  }
  if (castDir && profile !== 'snekprty') {
    throw new Error('--cast requires --profile snekprty')
  }
  return { blockDir, port, profile, castDir, neutralDir, anatomyDir }
}

function buildDevClient(feedbackEnabled: boolean): string {
  return `
window.envLive = true;
window.envFeedback = ${feedbackEnabled};
(() => {
  const stream = new EventSource('/__events');
  const showError = (message) => {
    let el = document.getElementById('env-error');
    if (!el) {
      el = document.createElement('pre');
      el.id = 'env-error';
      el.style.cssText = 'position:fixed;inset:auto 12px 12px;z-index:9999;background:#280f1a;color:#ffced1;padding:12px 16px;border:1px solid #8a344c;border-radius:8px;max-height:35vh;white-space:pre-wrap;overflow:auto;font:12px/1.4 ui-monospace,monospace';
      document.body.append(el);
    }
    el.textContent = message;
  };
  const clearError = () => document.getElementById('env-error')?.remove();
  stream.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.event === 'error') {
      showError(msg.message || 'Build failed');
      return;
    }
    clearError();
    if (msg.event === 'css') {
      const style = document.getElementById('env-style');
      if (style && typeof msg.inspectorCss === 'string') {
        style.textContent = msg.inspectorCss;
      }
      for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
        const href = link.getAttribute('href');
        if (!href) continue;
        const base = href.split('?')[0];
        if (base === 'style.css' || base === './style.css') {
          link.setAttribute('href', base + '?t=' + Date.now());
        }
      }
      return;
    }
    if (msg.event === 'reload') {
      stream.close();
      window.dispatchEvent(new CustomEvent('env:reload'));
      location.reload();
    }
  };
})();
`.trim()
}

function resolveFeedbackFolder(rawDir: string | undefined, repoRoot: string, blockDir: string): string | undefined {
  if (!rawDir) return undefined
  if (!isAllowedFeedbackDir(rawDir, repoRoot, blockDir)) {
    console.warn('Ignoring unsafe ENV_FEEDBACK_DIR (must be outside repo and block dir):', rawDir)
    return undefined
  }
  const target = resolve(rawDir)
  mkdirSync(target, { recursive: true, mode: 0o700 })
  const canonical = realpathSync(target)
  if (!isAllowedFeedbackDir(canonical, repoRoot, blockDir)) {
    console.warn('Ignoring unsafe ENV_FEEDBACK_DIR after realpath:', canonical)
    return undefined
  }
  return canonical
}

async function handleReview(req: IncomingMessage, res: ServerResponse, feedbackDir: string, actualPort: number) {
  const reject = (status: number, error: string) => {
    req.resume()
    const body = JSON.stringify({ ok: false, error })
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })
    res.end(body)
  }

  if (!isLoopbackOrigin(req.headers.origin, actualPort)) {
    return reject(403, 'Origin rejected')
  }
  const contentType = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
  if (contentType !== 'application/json') {
    return reject(415, 'JSON required')
  }
  const declaredLength = req.headers['content-length']
  if (declaredLength !== undefined && Number(declaredLength) > MAX_REVIEW_BYTES) {
    return reject(413, 'Review exceeds 2 MiB')
  }

  let total = 0
  const chunks: Buffer[] = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > MAX_REVIEW_BYTES) {
      return reject(413, 'Review exceeds 2 MiB')
    }
    chunks.push(buf)
  }

  let review: Review
  try {
    const text = new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))
    review = readReview(JSON.parse(text))
  } catch (err) {
    return reject(400, err instanceof Error ? err.message : 'Invalid review')
  }

  if (realpathSync(feedbackDir) !== feedbackDir) {
    return reject(500, 'Feedback folder changed')
  }

  const id = randomUUID()
  const pngBytes = Buffer.from(review.png.slice(PNG_PREFIX.length), 'base64')
  await writeFile(join(feedbackDir, `${id}.png`), pngBytes, { flag: 'wx', mode: 0o600 })
  await writeFile(join(feedbackDir, `${id}.json`), JSON.stringify(review), { flag: 'wx', mode: 0o600 })
  console.log('Saved review', `${id}.json`, `${id}.png`)

  const okBody = JSON.stringify({ ok: true, id })
  res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(okBody) })
  res.end(okBody)
}

async function main() {
  const { blockDir, port, profile, castDir, neutralDir, anatomyDir: customAnatomy } = parseDevArgs(process.argv.slice(2))
  const resolvedBlockDir = realpathSync(resolve(blockDir))
  const repoRoot = realpathSync(REPO_ROOT)
  const feedbackDir = resolveFeedbackFolder(process.env.ENV_FEEDBACK_DIR, repoRoot, resolvedBlockDir)
  const devClient = buildDevClient(Boolean(feedbackDir))

  const loaded = await loadBlockAssets({
    blockDir: resolvedBlockDir,
    profile,
    pairDir: neutralDir,
    castDir,
  })
  const block = loaded.worldData as unknown as Block
  const sceneFiles = new Map(loaded.resources)
  sceneFiles.set('manifest.json', loaded.manifest)
  sceneFiles.set('world.json', loaded.world)
  sceneFiles.set('surfaces.json', loaded.surfacesRaw)

  const anatomyDir = customAnatomy ?? (usesOrchard(block) ? DEFAULT_ANATOMY_DIR : undefined)
  if (loaded.anatomyRaw) sceneFiles.set('anatomy.bin', loaded.anatomyRaw)
  const recompileAnatomy = () => {
    if (!anatomyDir) return
    const pack = compileAnatomy(block, anatomyDir)
    const bytes = Buffer.from(encodeAnatomyPack(pack))
    sceneFiles.set('anatomy.bin', bytes)
    const triCount = Math.floor(pack.indices.length / 3)
    console.log(
      `Compiled anatomy.bin (${triCount} tris, ${pack.parts.length} parts, ${pack.groups.length} groups, ${bytes.byteLength} bytes)`,
    )
  }
  recompileAnatomy()

  // Live blueprints can change vertex order without changing the world.
  // Use the same runtime bake until the next full scene build.
  const devHashes = anatomyDir ? { ...loaded.hashes, anatomy: 'live', lighting: '' } : loaded.hashes

  let currentBundle: BundledViewer = await bundleViewer({
    profile,
    hashes: devHashes,
    reference: loaded.reference,
    cast: loaded.cast,
    devClient,
  })
  let lastError = ''

  const clients = new Set<ServerResponse>()
  const broadcast = (payload: object) => {
    const frame = `data: ${JSON.stringify(payload)}\n\n`
    for (const client of clients) {
      client.write(frame)
    }
  }

  let busy = false
  let pendingFull = false
  let pendingCss = false
  let pendingAnatomy = false
  let timer: NodeJS.Timeout | undefined

  const runRefresh = async () => {
    if (busy) return
    busy = true
    try {
      while (pendingFull || pendingCss || pendingAnatomy) {
        const doFull = pendingFull
        const doAnatomy = pendingAnatomy
        pendingFull = false
        pendingCss = false
        pendingAnatomy = false
        try {
          if (doAnatomy) {
            recompileAnatomy()
          }
          if (doFull) {
            currentBundle = await bundleViewer({
              profile,
              hashes: devHashes,
              reference: loaded.reference,
              cast: loaded.cast,
              devClient,
            })
            lastError = ''
            broadcast({ event: 'reload' })
            console.log('Rebundled viewer', profile)
          } else if (doAnatomy) {
            lastError = ''
            broadcast({ event: 'reload' })
          } else {
            const { rawHtml, css, inspectorCss } = await readViewerTemplates()
            const html = renderViewerHtml(rawHtml, profile, inspectorCss, devClient)
            currentBundle = { ...currentBundle, css, inspectorCss, html }
            lastError = ''
            broadcast({ event: 'css', inspectorCss: profile === 'snekprty' ? inspectorCss : '' })
            console.log('Updated CSS')
          }
        } catch (err) {
          lastError = (err instanceof Error ? err.message : String(err)).slice(0, 2000)
          console.error('Dev refresh error:', lastError)
          broadcast({ event: 'error', message: lastError })
        }
      }
    } finally {
      busy = false
    }
  }

  const scheduleRefresh = (kind: 'full' | 'css' | 'anatomy') => {
    if (kind === 'full') pendingFull = true
    else if (kind === 'anatomy') pendingAnatomy = true
    else pendingCss = true
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      void runRefresh()
    }, WATCH_DEBOUNCE_MS)
  }

  const watchDir = (dir: string, onAnatomyChange = false) => {
    watch(dir, { recursive: true }, (_, filename) => {
      const name = filename ? String(filename).replaceAll('\\', '/') : ''
      if (!name) {
        scheduleRefresh('full')
      } else if (name.endsWith('.css')) {
        scheduleRefresh('css')
      } else if (name.endsWith('.ts') || name.endsWith('.html')) {
        if (anatomyDir && onAnatomyChange && name.startsWith('anatomy/')) {
          pendingAnatomy = true
        }
        scheduleRefresh('full')
      }
    })
  }
  watchDir(join(repoRoot, 'viewer'))
  watchDir(join(repoRoot, 'src'), true)
  if (anatomyDir && existsSync(anatomyDir)) {
    watch(anatomyDir, (_, filename) => {
      const name = filename ? String(filename).replaceAll('\\', '/') : ''
      if (!name || name.endsWith('.json')) {
        scheduleRefresh('anatomy')
      }
    })
  }

  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Frame-Options', 'DENY')

    const addr = server.address()
    const actualPort = addr && typeof addr !== 'string' ? addr.port : req.socket.localPort
    const host = req.headers.host
    if (!host || !actualPort || !['localhost', '127.0.0.1'].some(h => host === `${h}:${actualPort}`)) {
      res.writeHead(403).end()
      return
    }

    const reqPath = (req.url ?? '/').split('?')[0] ?? '/'

    if (req.method === 'POST' && reqPath === '/__review' && feedbackDir) {
      handleReview(req, res, feedbackDir, actualPort).catch(err => {
        console.error('Review write failed', err)
        const errBody = JSON.stringify({ ok: false, error: 'Saving failed' })
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(errBody) })
        res.end(errBody)
      })
      return
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(reqPath === '/__review' && !feedbackDir ? 404 : 405).end()
      return
    }

    if (reqPath === '/__events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.write(`data: ${JSON.stringify({ event: 'hello' })}\n\n`)
      if (lastError) {
        res.write(`data: ${JSON.stringify({ event: 'error', message: lastError })}\n\n`)
      }
      clients.add(res)
      res.on('close', () => clients.delete(res))
      return
    }

    const send = (contentType: string, data: string | Buffer) => {
      res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(data) })
      if (req.method === 'HEAD') res.end()
      else res.end(data)
    }

    if (reqPath === '/' || reqPath === '/index.html') {
      return send('text/html; charset=utf-8', currentBundle.html)
    }
    if (reqPath === '/viewer.js') {
      return send('text/javascript; charset=utf-8', currentBundle.js)
    }
    if (reqPath === '/style.css') {
      return send('text/css; charset=utf-8', currentBundle.css)
    }
    if (reqPath.startsWith('/scene/')) {
      const file = reqPath.slice('/scene/'.length)
      const bytes = sceneFiles.get(file)
      if (bytes) {
        return send(MIME_TYPES[extname(file)] ?? 'application/octet-stream', bytes)
      }
    }

    res.writeHead(404).end()
  })

  setInterval(() => {
    for (const client of clients) {
      client.write(': heartbeat\n\n')
    }
  }, 15_000).unref()

  server.listen(port, '127.0.0.1', () => {
    const bound = server.address()
    if (bound && typeof bound !== 'string') {
      console.log(`Environment dev server (${profile}) http://127.0.0.1:${bound.port}`)
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main()
}
