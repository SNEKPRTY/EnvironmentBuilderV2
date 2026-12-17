import { verifySkyAsset } from '../src/vertex-light-asset.ts'
import { SKY_ASSET } from '../src/render/gl/vertex-light.ts'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadScene, type Scene } from '@automataframework/splat'
import type { WorldBlock } from '@portable-scene/player'
import { build, type Metafile } from 'esbuild'
import { decodeAnatomyPack } from '../src/anatomy/mesh-codec.ts'
import { scaleReference, stageStudioCast, type StagedCastSpec } from './reference.ts'

export type ViewerProfile = 'snekprty' | 'automata'

export interface BundleHashes {
  world: string
  manifest: string
  surfaces: string
  anatomy?: string
  lighting?: string
}

export interface BundleViewerOptions {
  profile: ViewerProfile
  hashes: BundleHashes
  reference: unknown
  cast?: unknown
  devClient?: string
}

export interface BundledViewer {
  js: string
  html: string
  css: string
  inspectorCss: string
}

export interface LoadedBlockAssets {
  manifest: Buffer
  world: Buffer
  surfacesRaw: Buffer
  anatomyRaw: Buffer | null
  worldData: WorldBlock
  scene: Scene
  resources: Map<string, Buffer>
  hashes: BundleHashes
  reference: Awaited<ReturnType<typeof scaleReference>> | null
  cast: StagedCastSpec | null
}

export const REPO_ROOT = join(import.meta.dirname, '..')

const INSPECTOR_STYLE_MARKER = '<!--INSPECTOR_STYLE-->'
const STUDIO_BEGIN = '<!--STUDIO_BEGIN-->'
const STUDIO_END = '<!--STUDIO_END-->'
const STUDIO_BLOCK_RE = /<!--STUDIO_BEGIN-->([\s\S]*?)<!--STUDIO_END-->/g

const FORBIDDEN_AUTOMATA_INPUTS = [
  /src\/private\//,
  /packages\/studio-render\//,
  /viewer\/inspector/,
  /viewer\/feedback/,
]

const FORBIDDEN_AUTOMATA_TOKENS = [
  'snekprty',
  'duelPalette',
  'DUEL_RAMPS',
  'surfaceAtlas',
  'signAtlas',
  'cast-a',
  'cast-b',
  'shadeStudioActor',
  'frameNotes',
  'data:image/png;base64,',
  'fabricAtlas',
  'wardrobe-raster',
  'drawHairCards',
  'finishStudioFrame',
] as const

export const sha256 = (bytes: string | Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex')

/** Verify an Automata viewer bundle excludes private studio code, data, and UI. */
export function checkViewer(profile: ViewerProfile, js: string, metafile?: Metafile): void {
  if (profile !== 'automata') return
  if (metafile) {
    for (const inputPath of Object.keys(metafile.inputs)) {
      const normalized = inputPath.replaceAll('\\', '/')
      if (FORBIDDEN_AUTOMATA_INPUTS.some(pattern => pattern.test(normalized))) {
        throw new Error(`Forbidden studio/private input in automata viewer bundle: ${inputPath}`)
      }
    }
  }
  for (const token of FORBIDDEN_AUTOMATA_TOKENS) {
    if (js.includes(token)) {
      throw new Error(`Forbidden studio/private token "${token}" in automata viewer bundle`)
    }
  }
}

/** Transform viewer/index.html for the target profile and optionally inject a live dev client. */
export function renderViewerHtml(
  rawHtml: string,
  profile: ViewerProfile,
  inspectorCss: string,
  devClient?: string,
): string {
  if (profile === 'snekprty') {
    if (/<\/style/i.test(inspectorCss)) {
      throw new Error('Invalid viewer/inspector.css: unexpected </style> tag')
    }
    if (!rawHtml.includes(INSPECTOR_STYLE_MARKER)) {
      throw new Error('Missing <!--INSPECTOR_STYLE--> marker in viewer/index.html')
    }
  }
  const styleTag = profile === 'snekprty' ? `<style id="env-style">${inspectorCss}</style>` : ''
  let html = rawHtml.replace(INSPECTOR_STYLE_MARKER, () => styleTag)
  html = html.replace(STUDIO_BLOCK_RE, (_, content: string) => (profile === 'snekprty' ? content : ''))
  if (html.includes(STUDIO_BEGIN) || html.includes(STUDIO_END)) {
    throw new Error('Unmatched studio markup in viewer/index.html')
  }
  if (devClient) {
    if (/<\/script/i.test(devClient)) {
      throw new Error('Invalid devClient: unexpected </script> tag')
    }
    if (!html.includes('</head>')) {
      throw new Error('Missing </head> tag in viewer/index.html')
    }
    html = html.replace('</head>', () => `<script type="module">${devClient}</script>\n</head>`)
  }
  return html
}

/** Validate and load a compiled block directory, optional scale reference, and optional studio cast. */
export async function loadBlockAssets(options: {
  blockDir: string
  profile: ViewerProfile
  pairDir?: string
  castDir?: string
}): Promise<LoadedBlockAssets> {
  if (options.castDir && options.profile !== 'snekprty') {
    throw new Error('--cast requires --profile snekprty')
  }
  const manifest = await readFile(join(options.blockDir, 'manifest.json'))
  const world = await readFile(join(options.blockDir, 'world.json'))
  const surfacesRaw = await readFile(join(options.blockDir, 'surfaces.json'))

  let anatomyRaw: Buffer | null = null
  try {
    anatomyRaw = await readFile(join(options.blockDir, 'anatomy.bin'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
  }
  if (anatomyRaw) {
    decodeAnatomyPack(anatomyRaw)
  }

  const worldData = JSON.parse(world.toString()) as WorldBlock & { revision: string }
  const { revision, ...body } = worldData
  if (revision !== sha256(JSON.stringify(body))) {
    throw new Error('World revision hash mismatch')
  }

  const surfaces: unknown = JSON.parse(surfacesRaw.toString())
  if (!surfaces || typeof surfaces !== 'object' || Array.isArray(surfaces)) {
    throw new Error('Invalid surfaces.json')
  }

  const resources = new Map<string, Buffer>()
  const scene = await loadScene(manifest, async file => {
    const bytes = await readFile(join(options.blockDir, file))
    resources.set(file, bytes)
    return bytes
  })

  for (const r of worldData.regions) {
    if (!scene.manifest.regions.some(v => v.id === r.id)) {
      throw new Error('Unlisted world region ' + r.id)
    }
  }

  // Older blocks have no bake. They still use the identical live sampler.
  let lighting = ''
  try {
    const bytes = await readFile(join(options.blockDir, SKY_ASSET))
    verifySkyAsset(world, surfacesRaw, anatomyRaw, bytes)
    resources.set(SKY_ASSET, bytes)
    lighting = sha256(bytes)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
  }
  const reference = options.pairDir ? await scaleReference(options.pairDir, resources) : null
  const cast = options.castDir ? await stageStudioCast(options.castDir, resources) : null
  const hashes: BundleHashes = {
    lighting,
    world: sha256(world),
    manifest: sha256(manifest),
    surfaces: sha256(surfacesRaw),
    anatomy: anatomyRaw ? sha256(anatomyRaw) : '',
  }

  return { manifest, world, surfacesRaw, anatomyRaw, worldData, scene, resources, hashes, reference, cast }
}

/** Read raw HTML and CSS viewer templates from the repository viewer/ folder. */
export async function readViewerTemplates(): Promise<{ rawHtml: string; css: string; inspectorCss: string }> {
  const [rawHtml, css, inspectorCss] = await Promise.all([
    readFile(join(REPO_ROOT, 'viewer', 'index.html'), 'utf8'),
    readFile(join(REPO_ROOT, 'viewer', 'style.css'), 'utf8'),
    readFile(join(REPO_ROOT, 'viewer', 'inspector.css'), 'utf8'),
  ])
  return { rawHtml, css, inspectorCss }
}

/** Bundle the browser viewer JS and transform HTML/CSS for the requested profile. */
export async function bundleViewer(options: BundleViewerOptions): Promise<BundledViewer> {
  const entry = join(REPO_ROOT, 'viewer', options.profile === 'snekprty' ? 'app.ts' : 'app-automata.ts')
  const define: Record<string, string> = {
    WORLD_HASH: JSON.stringify(options.hashes.world),
    MANIFEST_HASH: JSON.stringify(options.hashes.manifest),
    SURFACES_HASH: JSON.stringify(options.hashes.surfaces),
    LIGHTING_HASH: JSON.stringify(options.hashes.lighting ?? ''),
    ANATOMY_HASH: JSON.stringify(options.hashes.anatomy ?? ''),
    REFERENCE: JSON.stringify(options.reference ?? null),
  }
  if (options.profile === 'snekprty') {
    define.STUDIO_CAST = JSON.stringify(options.cast ?? null)
  }

  const result = await build({
    entryPoints: [entry],
    absWorkingDir: REPO_ROOT,
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    metafile: true,
    define,
  })

  const js = result.outputFiles[0]?.text ?? ''
  checkViewer(options.profile, js, result.metafile)

  const { rawHtml, css, inspectorCss } = await readViewerTemplates()
  const html = renderViewerHtml(rawHtml, options.profile, inspectorCss, options.devClient)
  return { js, html, css, inspectorCss }
}
