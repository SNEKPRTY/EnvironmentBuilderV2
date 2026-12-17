import { SKY_ASSET, SKY_HEADER_BYTES } from '../src/render/gl/vertex-light.ts'
import { usesOrchard, sectorLayer, sceneMotion } from '../src/scene.ts'
import { displayName, sectorCamera, sectorLayout } from './scene-layout.ts'
import { damageEffects } from './damage.ts'
import { connectDisplay } from './display.ts'
import { advanceInspector, walkActor } from './walk.ts'
import { sampleWalkTour, type CastMode } from './tour.ts'
import { weather } from '../src/weather.ts'
import { finishFrame, resolveResolution, type ResolutionPreset, type VisualProfile } from '../src/render/profile.ts'
import {
  applyPropContactShadows,
  applyScreenSpaceAo,
  bakeSunShadowMap,
  extractPropShadowPools,
  type PropShadowPool,
  type SunShadowMap,
} from '../src/render/shadows.ts'
import { buildSceneLights, type ScenePointLight } from '../src/render/scene-lights.ts'
import { buildSectorOcclusion, doorHingeOffsets, syncDoorOccluders, type SectorOcclusionIndex } from '../src/render/sector-occlusion.ts'
import { renderAtmospherePass } from '../src/render/atmosphere.ts'
import { renderBackdrop, renderGlassPass, type BackdropBuffer, type SurfaceDebugMode, type SurfaceRenderOptions } from '../src/render/surfaces.ts'
import { renderAnatomySolids } from '../src/render/anatomy-raster.ts'
import { decodeAnatomyPack, type AnatomyPack } from '../src/anatomy/mesh-codec.ts'
import { createGlSceneRenderer, type GlSceneRenderer } from '../src/render/gl/renderer.ts'
import type { GlActorInput, GlCastBridge, GlSurfaceAtlasData } from '../src/render/gl/types.ts'
import type { MaterialProvider } from '../src/automata/materials.ts'
import type { CompiledSurfaces } from '../src/surfaces.ts'
import { loadScene, type Instance } from '@automataframework/splat'
import { render3d, type Draw3d, type View3d } from '@automataframework/splat/browser'
import { World, shadow, skinCloud, solvePose, type Cloud, type Pose, type Rig, type Vec3, type WorldBlock } from '@portable-scene/player'

export interface ViewerCamera {
  label: string
  id: string
  eye: Vec3
  target: Vec3
  fov: number
}

export interface ViewerSettings {
  profile: VisualProfile
  resolution: ResolutionPreset
  renderMode: SurfaceDebugMode
  vertexLighting: boolean
  outline: boolean
  bloomMode: 'duel' | 'optical' | 'off'
  textureScale: number
  reliefStrength: number
  rgbSigns: boolean
  weather: 'Day' | 'Dusk' | 'Night' | 'Rain' | 'Fog'
  spillEnabled: boolean
  sunAzimuth: number
  sunElevation: number
  sunKey: number
  sunFill: number
  useSunOverride: boolean
  cutawayLayer: number
  hideCeilings: boolean
  castMode: CastMode
}

export type ViewerStateSnapshot = {
  sector: string
  tick: number
  profile: VisualProfile
  resolution: ResolutionPreset
  tier: 'pixel128' | 'kof288'
  weather: ViewerSettings['weather']
  renderMode: SurfaceDebugMode
  vertexLighting: boolean
  outline: boolean
  bloomMode: ViewerSettings['bloomMode']
  textureScale: number
  reliefStrength: number
  rgbSigns: boolean
  spillEnabled: boolean
  cutawayLayer: number
  hideCeilings: boolean
  castMode: CastMode
  opened: boolean
  width: number
  height: number
  paused: boolean
  camera: ViewerCamera
  sunOverride: {
    enabled: boolean
    azimuth: number
    elevation: number
    key: number
    fill: number
  }
  snapshot: ReturnType<World['snapshot']>
}

export interface StagedCastStudioActor {
  id: string
  base: 'studio-m' | 'studio-f'
  headJointIndex: number
  wardrobeFile: string
  wardrobeSha256: string
  cardsFile: string
  cardsSha256: string
  lashesFile?: string
  lashesSha256?: string
}

export interface StudioActorRenderInput {
  id: string
  ownerId: number
  pose: Pose
  groundY: number
  height: number
  baseCloud: Cloud
  posedCloud: Cloud
}

export interface StudioPipelineHook {
  prepareBodyDraw(
    actor: StudioActorRenderInput,
    view: View3d,
    weather: string,
    overrides?: {
      key?: number
      fill?: number
      sceneLights?: readonly ScenePointLight[]
      occlusion?: SectorOcclusionIndex
    },
  ): Draw3d
  renderWardrobe(
    actor: StudioActorRenderInput,
    view: View3d,
    weather: string,
    frame: { data: Uint8ClampedArray; depth: Float32Array; owner: Int32Array },
    overrides?: {
      key?: number
      fill?: number
      sceneLights?: readonly ScenePointLight[]
      occlusion?: SectorOcclusionIndex
    },
  ): void
  finishAndCards(
    actors: readonly StudioActorRenderInput[],
    view: View3d,
    weather: string,
    frame: { data: Uint8ClampedArray; depth: Float32Array; owner: Int32Array },
    options: {
      outline: boolean
      key?: number
      fill?: number
      sceneLights?: readonly ScenePointLight[]
      bloomMode?: 'duel' | 'optical' | 'off'
      occlusion?: SectorOcclusionIndex
      closeUp?: boolean
    },
  ): void
}

export interface ViewerProfileConfig {
  materials: MaterialProvider
  palette: number[]
  gpuAtlas?: GlSurfaceAtlasData
  shadeActor?: (cloud: Cloud, light: readonly number[]) => Uint8Array
  useStudioHook?: boolean
}

export interface ViewerRuntimeConfig {
  defaultProfile: VisualProfile
  profiles: Partial<Record<VisualProfile, ViewerProfileConfig>>
  hashes: {
    world: string
    manifest: string
    surfaces: string
    anatomy?: string
    lighting?: string
  }
  anatomyHash?: string
  reference?: { manifest: unknown; rig: Rig } | null
  cast?: {
    actors: { id: string; rig: Rig }[]
    manifest: unknown
    studio?: { version: 1; actors: StagedCastStudioActor[] }
  } | null
  studioHook?: StudioPipelineHook
  glCastBridge?: GlCastBridge
  initialState?: Partial<ViewerSettings>
  onStateChange?: (next: ViewerSettings) => void
}

export interface ViewerController {
  hasWasher: boolean
  hasTour: boolean
  canvas: HTMLCanvasElement
  getSettings(): ViewerSettings
  applySettings(patch: Partial<ViewerSettings>): void
  captureState(): ViewerStateSnapshot
  restoreState(raw: unknown): void
  stepTick(): void
  triggerWashCycle(): void
  pause(v: boolean): void
  isPaused(): boolean
  renderNow(): void
}

export const cameras: ViewerCamera[] = [
  { label: 'Street', id: 'street', eye: [-7.5, 1.8, -6], target: [-1.8, 2.35, 4], fov: 0.88 },
  { label: 'Canopy', id: 'sidewalk', eye: [-5.5, 1.7, -2], target: [-6, 1.85, 4], fov: 0.86 },
  { label: 'Grocery', id: 'grocery', eye: [-3, 1.8, 4.9], target: [-5.1, 1.33, 9.24], fov: 1.2 },
  { label: 'Apartment', id: 'apartment', eye: [-1.2, 4.85, 10], target: [-5.5, 4.1, 7.7], fov: 1.05 },
  { label: 'Washer', id: 'laundry', eye: [5.5, 1.55, 5.3], target: [6.2, 1.03, 10.5], fov: 0.99 },
  { label: 'Passage', id: 'passage', eye: [12, 1.75, 0.4], target: [13.5, 1.32, 4], fov: 1.07 },
  { label: 'Rail', id: 'rail', eye: [11, 9.8, 1], target: [-3, 6.1, -4.5], fov: 0.96 },
  { label: 'Courtyard', id: 'courtyard', eye: [-9, 22, -8], target: [5, 1, 9], fov: 0.95 },
  { label: 'Grocery Close', id: 'grocery', eye: [-4.4, 1.45, 1.4], target: [-4.8, 1.8, 4.0], fov: 0.62 },
  { label: 'Washer Close', id: 'laundry', eye: [4.5, 1.0, 8.6], target: [5.0, 0.78, 10.4], fov: 0.68 },
  { id: 'sidewalk', label: 'Cast Close', eye: [-0.25, 1.30, -2.35], target: [-0.25, 0.98, 1.60], fov: 0.48 },
  { label: 'Walk', id: 'sidewalk', eye: [-3.4, 1.62, 1.8], target: [-3.4, 1.56, 5.2], fov: 0.85 },
]

const canopy = cameras[1]!
const WALK_EYE_HEIGHT = 1.62
const INSTANCE_PREFIXES = ['floor-', 'trim-', 'face-', 'shell-']
const EMPTY_MATERIAL_IDS = new Int16Array(0)

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T
}

function defaultSettings(profile: VisualProfile): ViewerSettings {
  return {
    profile,
    resolution: 'kof288',
    renderMode: 'hybrid',
    vertexLighting: true,
    outline: true,
    bloomMode: 'duel',
    textureScale: 0.5,
    reliefStrength: 1.0,
    rgbSigns: true,
    weather: 'Day',
    spillEnabled: true,
    sunAzimuth: -32,
    sunElevation: 42,
    sunKey: 100,
    sunFill: 75,
    useSunOverride: false,
    cutawayLayer: 99,
    hideCeilings: false,
    castMode: 'sidewalk',
  }
}

async function fetchBytes(url: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(url)
  if (!response.ok) throw new Error('Missing scene resource ' + url)
  return new Uint8Array(await response.arrayBuffer())
}

function applyAnatomySeamInk(
  data: Uint8ClampedArray,
  owner: Int32Array,
  depth: Float32Array,
  width: number,
  height: number,
): void {
  const inkR = 0x22
  const inkG = 0x23
  const inkB = 0x23
  const alpha = 0.3
  const inv = 1 - alpha
  for (let y = 0; y < height; y++) {
    const rowOff = y * width
    for (let x = 0; x < width; x++) {
      const i = rowOff + x
      const o = owner[i]!
      if (o < 2000) continue
      const z = depth[i]!
      if (!Number.isFinite(z)) continue
      const frameFar = z + Math.max(0.20, z * 0.14)
      const silEdge =
        (x > 0 && depth[i - 1]! > frameFar) ||
        (x < width - 1 && depth[i + 1]! > frameFar) ||
        (y > 0 && depth[i - width]! > frameFar) ||
        (y < height - 1 && depth[i + width]! > frameFar)
      if (silEdge) continue
      const seamMinZ = z - 0.015
      const seamEdge =
        (x < width - 1 && owner[i + 1]! >= 2000 && owner[i + 1] !== o && depth[i + 1]! >= seamMinZ) ||
        (y < height - 1 && owner[i + width]! >= 2000 && owner[i + width] !== o && depth[i + width]! >= seamMinZ)
      if (seamEdge) {
        const p = i * 4
        data[p] = Math.round(data[p]! * inv + inkR * alpha)
        data[p + 1] = Math.round(data[p + 1]! * inv + inkG * alpha)
        data[p + 2] = Math.round(data[p + 2]! * inv + inkB * alpha)
      }
    }
  }
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, n => n.toString(16).padStart(2, '0')).join('')
}

function decodeJson<T>(bytes: Uint8Array): T {
  return JSON.parse(new TextDecoder().decode(bytes)) as T
}

function buildLayerLookup(block: WorldBlock, surfaces: CompiledSurfaces) {
  const orchard = usesOrchard(block)
  const sectorLayers = new Map<string, number>()
  const regionLayer = new Map<string, number>()
  for (const s of block.sectors) {
    const layer = sectorLayer(s, orchard)
    sectorLayers.set(s.id, layer)
    const prev = regionLayer.get(s.region)
    if (s.id === s.region || prev === undefined) regionLayer.set(s.region, layer)
    else regionLayer.set(s.region, Math.min(prev, layer))
  }
  const assemblyLayer = new Map(surfaces.sectorAssemblies?.map((id, i) => [id, sectorLayers.get(block.sectors[i].id)!]))
  const pieceLayer = new Map<string, number>()
  for (const piece of block.pieces) {
    const pieceSector = (piece as { sector?: string }).sector
    const layer = (pieceSector ? sectorLayers.get(pieceSector) : undefined) ?? regionLayer.get(piece.region) ?? 0
    pieceLayer.set(piece.id, layer)
  }
  return (instance: Instance): number => {
    if (!orchard) return assemblyLayer.get(instance.id) ?? pieceLayer.get(instance.id) ?? regionLayer.get(instance.region) ?? 0
    if (instance.id === 'train') return 2
    const directSector = sectorLayers.get(instance.id)
    if (directSector !== undefined) return directSector
    for (const prefix of INSTANCE_PREFIXES) {
      if (instance.id.startsWith(prefix)) {
        const suffix = instance.id.slice(prefix.length)
        const sLayer = sectorLayers.get(suffix)
        if (sLayer !== undefined) return sLayer
      }
    }
    const pLayer = pieceLayer.get(instance.id)
    if (pLayer !== undefined) return pLayer
    return sectorLayers.get(instance.region) ?? regionLayer.get(instance.region) ?? 0
  }
}

export async function initSceneViewer(config: ViewerRuntimeConfig): Promise<ViewerController> {
  let view = el<HTMLCanvasElement>('view')
  const status = el('status')
  const light = el<HTMLSelectElement>('light')
  const damage = el<HTMLButtonElement>('damage')
  const doors = el('doors')
  const restore = el<HTMLButtonElement>('restore')
  const actor = el<HTMLInputElement>('actor')
  const actorControl = el('actor-control')
  const svg = document.querySelector<SVGSVGElement>('#map')!
  const camerasNav = el('cameras')

  const label = (id: string) => id[0]!.toUpperCase() + id.slice(1).replaceAll('-', ' ')
  const format = (n: number) => n.toLocaleString('en-US')
  const orchardProjection = ([x, z]: number[]): [number, number] => [42 - x!, 36 - z!]
  const projection = (p: Vec3) => xy([p[0], p[2]])

  function shape(name: string, values: Record<string, string | number>) {
    const node = document.createElementNS(svg.namespaceURI, name)
    for (const [key, value] of Object.entries(values)) node.setAttribute(key, String(value))
    svg.append(node)
    return node
  }

  const expectedAnatomyHash = config.anatomyHash ?? config.hashes.anatomy ?? ''
  const [worldRaw, manifestRaw, surfacesRaw, anatomyRaw, lightingRaw] = await Promise.all([
    fetchBytes('scene/world.json'),
    fetchBytes('scene/manifest.json'),
    fetchBytes('scene/surfaces.json'),
    expectedAnatomyHash ? fetchBytes('scene/anatomy.bin') : null,
    config.hashes.lighting ? fetchBytes('scene/' + SKY_ASSET) : null,
  ])

  const [worldSha, manifestSha, surfacesSha] = await Promise.all([
    sha256Hex(worldRaw),
    sha256Hex(manifestRaw),
    sha256Hex(surfacesRaw),
  ])
  if (worldSha !== config.hashes.world) throw new Error('World hash mismatch')
  if (manifestSha !== config.hashes.manifest) throw new Error('Manifest hash mismatch')
  if (surfacesSha !== config.hashes.surfaces) throw new Error('Surfaces hash mismatch')

  if (lightingRaw && await sha256Hex(lightingRaw) !== config.hashes.lighting) throw Error('Vertex light hash mismatch')

  let anatomy: AnatomyPack | null = null
  if (anatomyRaw) {
    if (expectedAnatomyHash !== 'live') {
      const anatomySha = await sha256Hex(anatomyRaw)
      if (anatomySha !== expectedAnatomyHash) throw new Error('Anatomy hash mismatch')
    }
    anatomy = decodeAnatomyPack(anatomyRaw)
  } else if (expectedAnatomyHash) {
    throw new Error('Missing scene resource scene/anatomy.bin')
  }
  const propShadowPools: readonly PropShadowPool[] = anatomy ? extractPropShadowPools(anatomy) : []

  const block = decodeJson<WorldBlock>(worldRaw)
  const orchard = usesOrchard(block)
  const motion = sceneMotion(block)
  const layout = orchard ? null : sectorLayout(block)
  const xy = layout?.project ?? orchardProjection
  const presets = layout?.cameras ?? cameras
  const washer = block.pieces.find(p => p.kind === 'washer')
  const doorIds = block.pieces.filter(p => p.kind === 'door').map(p => p.id)
  doors.hidden = !doorIds.length
  damage.hidden = !orchard
  if (layout) {
    const title = displayName(block.id)
    document.title = title + ' · Block inspector'
    document.querySelector('.brand h1')!.textContent = title
    document.querySelector('.brand p')!.textContent = 'Sector inspector'
    document.querySelector('.proof h2')!.textContent = 'Walkable route'
    el('level').hidden = true
  }
  const sectorOcclusion = buildSectorOcclusion(block)
  const manifest = decodeJson<unknown>(manifestRaw)
  const surfaces = decodeJson<CompiledSurfaces>(surfacesRaw)
  const fallbackSet = new Set(surfaces.fallbackAssemblyIds)
  const replacedSet = new Set(anatomy?.replacedAssemblyIds ?? [])
  const surfacesWithoutReplaced: CompiledSurfaces = anatomy
    ? {
        ...surfaces,
        quads: surfaces.quads.filter(q => !q.pieceId || !replacedSet.has(q.pieceId)),
      }
    : surfaces
  const glRenderer: GlSceneRenderer | null = createGlSceneRenderer(view, {
    block,
    surfaces: anatomy ? surfacesWithoutReplaced : surfaces,
    anatomy,
    sectorOcclusion,
    skySamples: lightingRaw?.subarray(SKY_HEADER_BYTES),
    propShadowPools,
  })
  let ctx = glRenderer ? null : view.getContext('2d', { alpha: false })
  if (!glRenderer && !ctx) {
    const fresh = view.cloneNode(false) as HTMLCanvasElement
    view.replaceWith(fresh)
    view = fresh
    ctx = view.getContext('2d', { alpha: false })!
  }
  const layerOfInstance = buildLayerLookup(block, surfaces)

  const scene = await loadScene(manifest, url => fetchBytes('scene/' + url))
  const reference = config.reference ? await loadScene(config.reference.manifest, url => fetchBytes('scene/' + url)) : null
  const referenceModel = reference?.clouds.get('scale')
  if (referenceModel && config.reference) {
    actorControl.hidden = false
    el('actor-size').textContent = config.reference.rig.height.toFixed(2) + ' m'
  } else {
    actorControl.hidden = true
  }

  const castScene = config.cast ? await loadScene(config.cast.manifest, url => fetchBytes('scene/' + url)) : null
  const castClouds = config.cast && castScene
    ? config.cast.actors.map(a => castScene.clouds.get(a.id)).filter((c): c is Cloud => Boolean(c))
    : []
  const hasCastReady = Boolean(config.cast && castScene && castClouds.length === config.cast.actors.length && castClouds.length > 0)

  const { instances, resources } = scene.manifest
  const total = resources.reduce((n, r) => n + r.count, 0)
  el('totals').textContent = block.sectors.length + ' sectors  ·  ' + format(total) + ' splats'
  el('revision').textContent =
    'Block ' + block.revision.slice(0, 8) + '  ·  ' + instances.length + ' assemblies  ·  ' +
    (surfaces.quads.length + surfaces.tris.length) + ' surfaces' +
    (anatomy ? '  ·  ' + format(Math.floor(anatomy.indices.length / 3)) + ' solid tris' : '')

  let settings: ViewerSettings = {
    ...defaultSettings(config.defaultProfile),
    ...config.initialState,
  }
  light.value = settings.weather

  let world = new World(block)
  let camera: ViewerCamera = structuredClone(presets[0]!)
  let home: ViewerCamera = presets[0]!
  let upper = false
  let paused = false
  let display: ReturnType<typeof connectDisplay> | undefined
  let opened = false
  let proof = -1
  let dirty = true
  let dragging: [number, number] | null = null
  let marker: Element
  let actorMarkers: SVGElement[] = []
  let refPosed: Cloud | undefined
  const castPosed: (Cloud | undefined)[] = []
  let frameOwner = new Int32Array(0)
  let completed: { state: ReturnType<World['snapshot']>; opened: boolean } | undefined
  let cachedShadowMap: SunShadowMap | undefined
  let cachedShadowKey = ''
  let cachedShadowWorld: World | undefined
  let staticCacheKey = ''
  let staticCacheWorld: World | undefined
  let staticData = new Uint8ClampedArray(0)
  let staticDepth = new Float32Array(0)
  let staticOwner = new Int32Array(0)
  let workData = new Uint8ClampedArray(0)
  let workDepth = new Float32Array(0)
  const glShadeCache = new Map<string, { key: string; colors: Uint8Array }>()
  const perfSamples: number[] = []

  function recordPerf(renderer: 'webgl2' | 'cpu', renderMs: number) {
    perfSamples.push(renderMs)
    if (perfSamples.length > 120) perfSamples.shift()
    const w = window as unknown as {
      __envPerf?: { renderer: 'webgl2' | 'cpu'; lastRenderMs: number; samples: number[] }
    }
    w.__envPerf = { renderer, lastRenderMs: renderMs, samples: perfSamples }
  }

  const sector = () => block.sectors.find(s => s.id === camera.id) ?? block.sectors[0]!
  const groundAt = (x: number, yHint: number, z: number) => {
    const h = world.query([x, yHint, z])
    return h.status === 'hit' ? h.height : 0.12
  }

  function map() {
    svg.replaceChildren()
    el('level').textContent = upper ? 'Upper ↕' : 'Ground ↕'
    for (const s of block.sectors) {
      if (orchard && !upper && ['apartment', 'rail', 'landing'].includes(s.id)) continue
      if (orchard && upper && ['street', 'grocery', 'laundry'].includes(s.id)) continue
      const polygon = shape('polygon', {
        points: s.loop.map(p => xy(p).join(',')).join(' '),
        'data-kind': s.kind,
        'data-selected': String(camera.id === s.id),
        'aria-label': label(s.id),
      })
      polygon.addEventListener('click', () => select(s.id))
      if (!orchard || ['grocery', 'laundry', 'apartment', 'courtyard', 'rail', 'rear', 'street', 'shops', 'backshops'].includes(s.id)) {
        const pts = s.loop.map(xy)
        const [cx, cy] = [0, 1].map(k => pts.reduce((sum, p) => sum + p[k]!, 0) / pts.length) as [number, number]
        shape('text', { x: cx, y: cy + 0.6 }).textContent = orchard && s.id === 'backshops' ? 'Shops' : label(s.id)
      }
    }
    for (const p of block.portals) {
      if (p.kind === 'open' || p.kind === 'step' || p.kind === 'window' || (orchard && (p.bottom > 3) !== upper)) continue
      const [x1, y1] = xy(p.a), [x2, y2] = xy(p.b)
      const blocked = p.kind === 'partition' && p.piece && world.transform(p.piece)
      shape('line', { x1, x2, y1, y2, stroke: blocked ? '#e67b63' : '#79d9c3', 'stroke-width': 0.8 })
    }
    actorMarkers = [
      shape('circle', { id: 'actor-marker', r: 0.68, fill: '#ffc170', stroke: '#152536', 'stroke-width': 0.22, display: 'none' }) as SVGElement,
      shape('circle', { r: 0.68, fill: '#79d9c3', stroke: '#152536', 'stroke-width': 0.22, display: 'none' }) as SVGElement,
    ]
    marker = shape('path', { d: 'M0 -1.6 1.05 1.2 0 .75 -1.05 1.2 Z', fill: '#fff', stroke: '#152536', 'stroke-width': 0.22 })
    const s = sector()
    const names = new Set(instances.filter(i => i.region === s.region).map(i => i.resource))
    const rows = resources.filter(r => names.has(r.id))
    el('sector-name').textContent = label(s.id)
    el('state').textContent = s.walkable ? 'Walkable' : 'Scenery'
    el('floor').textContent = s.floor.toFixed(2) + ' m'
    el('material').textContent = s.material
    el('samples').textContent = format(rows.reduce((n, r) => n + r.count, 0))
    el('memory').textContent = format(Math.round(rows.reduce((n, r) => n + r.bytes, 0) / 1024)) + ' KiB'
    el('groups').textContent = String(rows.length)
    const links = block.portals.filter(p => p.from === s.id || p.to === s.id)
    el('links').textContent = String(links.length)
    const adjacent = new Set(links.filter(p => p.kind !== 'window').map(p => label(p.from === s.id ? p.to : p.from)))
    el('connections').textContent = adjacent.size ? 'Links to ' + [...adjacent].join(', ') : 'No walking links'
    const route = layout ? world.route(layout.start.id, s.id) : world.route('sidewalk', 'passage')
    el('route').textContent = route.length ? route.map(label).join('  →  ') : 'No walking route'
  }

  function select(id: string) {
    const s = block.sectors.find(v => v.id === id)!
    if (layout) return choose(presets.find(c => c.id === id) ?? sectorCamera(block, s))
    const x = s.loop.reduce((sum, p) => sum + p[0], 0) / s.loop.length
    const z = s.loop.reduce((sum, p) => sum + p[1], 0) / s.loop.length
    choose(cameras.find(c => c.id === id) ?? { label: label(id), id, eye: [x - 4, s.floor + 4, z - 5], target: [x, s.floor + 1, z], fov: 1 })
  }

  function choose(next: ViewerCamera) {
    home = next
    camera = structuredClone(next)
    upper = ['apartment', 'landing', 'rail'].includes(next.id)
    el('view-name').textContent = next.label
    el('hint').textContent = next.label === 'Walk' ? 'WASD to step · Drag to look' : 'Drag to orbit · Scroll to zoom'
    if (next.label === 'Walk') view.focus({ preventScroll: true })
    for (const button of camerasNav.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.textContent === next.label))
    }
    map()
    dirty = true
  }

  camerasNav.replaceChildren()
  for (const preset of presets) {
    const button = document.createElement('button')
    button.textContent = preset.label
    button.onclick = () => choose(preset)
    camerasNav.append(button)
  }

  function orbit(yaw: number, pitch: number) {
    const walk = camera.label === 'Walk'
    const eye = walk ? camera.target : camera.eye
    const target = walk ? camera.eye : camera.target
    const [x, y, z] = eye.map((n, k) => n - target[k]!) as [number, number, number]
    const r = Math.hypot(x, y, z)
    const tilt = Math.max(-0.8, Math.min(1.54, Math.asin(y / r) + pitch))
    const turn = Math.atan2(x, z) + yaw
    eye[0] = target[0] + r * Math.cos(tilt) * Math.sin(turn)
    eye[1] = target[1] + r * Math.sin(tilt)
    eye[2] = target[2] + r * Math.cos(tilt) * Math.cos(turn)
    dirty = true
  }

  function move(key: string) {
    const { eye, target } = camera
    const forward = key === 'w' ? 1 : key === 's' ? -1 : 0
    const right = key === 'd' ? 1 : key === 'a' ? -1 : 0
    const angle = Math.atan2(target[0] - eye[0], target[2] - eye[2])
    const dx = (Math.sin(angle) * forward - Math.cos(angle) * right) * 0.16
    const dz = (Math.cos(angle) * forward + Math.sin(angle) * right) * 0.16
    const [x, y, z] = eye
    const visitor = walkActor(eye)
    const ground = world.query([x + dx, visitor.position[1] + 0.22, z + dz])
    if (ground.status !== 'hit' || Math.abs(ground.height - visitor.position[1]) > 0.221) return
    const end: Vec3 = [x + dx, ground.height, z + dz]
    if (world.sweep(visitor.position, end, visitor.radius, visitor.height).status !== 'clear') return
    const prior = camera.id
    if (block.sectors.some(s => s.id === ground.surface)) camera.id = ground.surface
    const dy = ground.height + WALK_EYE_HEIGHT - y
    for (const v of [eye, target]) {
      v[0] += dx
      v[1] += dy
      v[2] += dz
    }
    if (prior !== camera.id) {
      upper = ground.height >= 3.2
      map()
    }
    dirty = true
  }

  view.onpointerdown = e => {
    view.setPointerCapture(e.pointerId)
    dragging = [e.clientX, e.clientY]
  }
  view.onpointermove = e => {
    if (!dragging) return
    orbit((dragging[0] - e.clientX) * 0.006, (e.clientY - dragging[1]) * 0.005)
    dragging = [e.clientX, e.clientY]
  }
  view.onlostpointercapture = () => {
    dragging = null
  }
  view.onwheel = e => {
    e.preventDefault()
    camera.fov = Math.max(0.33, Math.min(1.5, camera.fov + e.deltaY * 0.001))
    dirty = true
  }
  view.onkeydown = e => {
    if (camera.label === 'Walk' && /^[wasd]$/i.test(e.key)) {
      e.preventDefault()
      move(e.key.toLowerCase())
      return
    }
    if (!e.key.startsWith('Arrow')) return
    e.preventDefault()
    orbit(
      e.key === 'ArrowLeft' ? 0.08 : e.key === 'ArrowRight' ? -0.08 : 0,
      e.key === 'ArrowUp' ? 0.07 : e.key === 'ArrowDown' ? -0.07 : 0,
    )
  }

  function pause(value: boolean) {
    if (value !== paused) display?.draw()
    paused = value
    status.textContent = value ? 'Paused' : 'Live preview'
    el('pause').textContent = value ? 'Play' : 'Pause'
  }

  el('pause').onclick = () => pause(!paused)
  el('reframe').onclick = () => choose(home)
  el('level').onclick = () => {
    upper = !upper
    map()
    dirty = true
  }
  actor.onchange = () => {
    dirty = true
  }
  light.onchange = () => {
    settings = { ...settings, weather: light.value as ViewerSettings['weather'] }
    config.onStateChange?.(structuredClone(settings))
    dirty = true
  }

  doors.onclick = () => {
    opened = !opened
    for (const part of doorIds) {
      world.apply({ id: 'door-' + world.revision, part, seed: 0, kind: opened ? 'open' : 'close' })
    }
    doors.textContent = opened ? 'Close doors' : 'Open doors'
    pause(false)
  }

  restore.onclick = () => {
    if (!completed || proof >= 0) return
    world = new World(block)
    world.restore(completed.state)
    opened = completed.opened
    doors.textContent = opened ? 'Close doors' : 'Open doors'
    damage.textContent = 'Replay damage test'
    choose({ ...canopy, label: 'Fallen canopy', eye: [-5.8, 1.32, -0.4], target: [-6, 0.2, 2.8], fov: 0.8 })
    pause(true)
    el('report').textContent = 'Damage restored · Canopy marked · Direct passage open'
  }

  function reset() {
    world = new World(block)
    if (washer) world.apply({ id: 'wash', part: washer.id, seed: 3 })
    opened = false
    doors.textContent = 'Open doors'
    damage.disabled = false
    damage.textContent = 'Run damage test'
    restore.hidden = !completed
    proof = -1
    el('report').textContent = 'Intact block'
    choose(presets[0]!)
    pause(false)
  }

  el('reset').onclick = reset
  damage.onclick = () => {
    if (!orchard) return
    reset()
    choose(canopy)
    world.apply({ id: 'ink', part: 'canopy', kind: 'mark', local: [2, 0.08, 0.05], seed: 35 })
    el('report').textContent = 'Market canopy marked'
    restore.hidden = true
    damage.disabled = true
    damage.textContent = 'Testing…'
    proof = 0
  }

  function advance(ticks: number) {
    for (let i = 0; i < ticks; i++) {
      if (proof >= 0) {
        proof++
        if (proof === 36) {
          world.apply({ id: 'crack', part: 'panel', seed: 5 })
          el('report').textContent = 'Storefront panel released'
        } else if (proof === 96) {
          world.apply({ id: 'drop', part: 'support', seed: 19 })
          el('report').textContent = 'Support lost · Canopy descending'
        } else if (proof === 190) {
          choose(cameras[5]!)
          el('report').textContent = 'Canopy settled · Partition intact'
        } else if (proof === 245) {
          world.apply({ id: 'access', part: 'partition', seed: 23 })
          el('report').textContent = 'Direct passage open'
          map()
        }
      }
      advanceInspector(world, camera.label === 'Walk' ? camera.eye : undefined)
      if (orchard && hasCastReady && settings.castMode === 'tour' && !opened) {
        const s0 = sampleWalkTour(world.tick, groundAt)
        const s1 = sampleWalkTour(Math.max(0, world.tick - 110), groundAt)
        if (Math.abs(s0.position[2] - 4) < 1.8 || Math.abs(s1.position[2] - 4) < 1.8) {
          opened = true
          for (const part of doorIds) {
            world.apply({ id: 'tour-open-' + world.revision, part, seed: 0, kind: 'open' })
          }
          doors.textContent = 'Close doors'
        }
      }
      if (proof === 330) {
        damage.disabled = false
        damage.textContent = 'Replay damage test'
        proof = -1
        completed = { state: world.snapshot(), opened }
        restore.hidden = false
      }
    }
  }

  function activeProfileFor() {
    return (
      config.profiles[settings.profile] ??
      config.profiles[config.defaultProfile] ??
      Object.values(config.profiles).find((p): p is ViewerProfileConfig => Boolean(p))!
    )
  }

  function updateActorMarkers(positions: Vec3[]) {
    for (let i = 0; i < actorMarkers.length; i++) {
      const dot = actorMarkers[i]!
      const pos = positions[i]
      if (!pos) {
        dot.setAttribute('display', 'none')
      } else {
        const [ax, ay] = projection(pos)
        dot.setAttribute('cx', String(ax))
        dot.setAttribute('cy', String(ay))
        dot.removeAttribute('display')
      }
    }
  }

  function render(playbackTime?: number) {
    const frameStartMs = performance.now()
    renderScene()
    display?.draw(playbackTime, camera.label)
    recordPerf(glRenderer ? 'webgl2' : 'cpu', performance.now() - frameStartMs)
  }

  function renderScene() {
    const { eye, target, fov } = camera
    const [u, v] = projection(eye), [tx, ty] = projection(target)
    marker.setAttribute('transform', 'translate(' + u + ' ' + v + ') rotate(' + (Math.atan2(tx - u, v - ty) * 180) / Math.PI + ')')

    const res = resolveResolution(settings.resolution, eye, target)
    if (view.width !== res.width) view.width = res.width
    if (view.height !== res.height) view.height = res.height

    const sky = weather(block, world, settings.weather, {
      spillEnabled: settings.spillEnabled,
      sunOverride: settings.useSunOverride
        ? {
            azimuth: settings.sunAzimuth,
            elevation: settings.sunElevation,
            key: settings.sunKey,
            fill: settings.sunFill,
          }
        : undefined,
    })

    const activeProfile = activeProfileFor()
    const view3d: View3d = {
      eye: [...eye],
      target: [...target],
      fov,
      width: res.width,
      height: res.height,
      ...sky.view,
    }
    const needSplats = settings.renderMode === 'hybrid' || settings.renderMode === 'splats'
    const needBackdrop = settings.renderMode !== 'splats'
    const activeSurfaces = needBackdrop && anatomy ? surfacesWithoutReplaced : surfaces
    const canopyY = Math.round((world.transform('canopy')?.[13] ?? 0) * 100)
    const supportPresent = world.transform('support') ? 1 : 0
    const panelPresent = world.transform('panel') ? 1 : 0
    const partitionPresent = world.transform('partition') ? 1 : 0
    const refFloor = !hasCastReady || settings.castMode === 'off'
      ? (referenceModel && reference && actor.checked ? world.query(layout ? layout.actorPosition(0, 1) : [-0.45, 0.5, 1.35]) : undefined)
      : undefined
    const refOrigin = refFloor?.status === 'hit' && refFloor.surface === (layout?.start.id ?? 'sidewalk') ? refFloor.point : undefined

    if (glRenderer) {
      const doorGroceryOpen = Math.round((world.transform('door-grocery')?.[12] ?? 0) * 100)
      const doorLaundryOpen = Math.round((world.transform('door-laundry')?.[12] ?? 0) * 100)
      const shadeCacheKey = [
        settings.weather,
        settings.spillEnabled ? 1 : 0,
        settings.useSunOverride ? `${settings.sunAzimuth}:${settings.sunElevation}:${settings.sunKey}:${settings.sunFill}` : 'def',
        doorGroceryOpen,
        doorLaundryOpen,
        canopyY,
        supportPresent,
        panelPresent,
        Math.round(sky.trainX * 20),
      ].join('|')

      const markerPositions: Vec3[] = []
      const glSplats: { draw: Draw3d; ownerId: number; isDynamic?: boolean }[] = []
      const glActors: GlActorInput[] = []
      const useGlCast = Boolean(
        config.glCastBridge &&
        config.cast &&
        activeProfile.useStudioHook &&
        settings.renderMode === 'hybrid',
      )

      if (needSplats) {
        for (const instance of instances) {
          if (layerOfInstance(instance) > settings.cutawayLayer) continue
          if (settings.hideCeilings && instance.id.startsWith('ceiling')) continue
          if (settings.renderMode === 'hybrid' && (fallbackSet.has(instance.id) || replacedSet.has(instance.id))) continue
          const transform = world.transform(instance.id)
          if (!transform) continue
          if (orchard && instance.id === 'train') transform[12] = sky.trainX
          const cloud = scene.clouds.get(instance.resource)!
          let cached = glShadeCache.get(instance.id)
          if (!cached || cached.key !== shadeCacheKey) {
            const lit = sky.shade(instance.id, { ...cloud, transform })
            cached = { key: shadeCacheKey, colors: lit.colors }
            glShadeCache.set(instance.id, cached)
          }
          const baseDraw: Draw3d = { ...cloud, transform, colors: cached.colors }
          if (refOrigin && settings.renderMode === 'splats' && instance.id === 'floor-sidewalk') {
            const colors = baseDraw.colors.slice()
            for (let i = 0; i < baseDraw.radii.length; i++) {
              const dx = (baseDraw.positions[3 * i]! - refOrigin[0]) / 0.52
              const dz = (baseDraw.positions[3 * i + 2]! - refOrigin[2]) / 0.34
              const d = dx * dx + dz * dz
              if (d < 1) for (let k = 0; k < 3; k++) colors[4 * i + k]! *= 0.38 + 0.62 * d
            }
            glSplats.push({ draw: { ...baseDraw, colors }, ownerId: -1, isDynamic: true })
          } else {
            glSplats.push({ draw: baseDraw, ownerId: -1, isDynamic: false })
          }
        }
      }

      if (hasCastReady && config.cast && settings.castMode !== 'off') {
        const time = world.tick / 60
        for (let i = 0; i < config.cast.actors.length; i++) {
          const actorSpec = config.cast.actors[i]!
          const baseCloud = castClouds[i]!
          let pos: Vec3
          let yaw: number
          let speed = 0
          let phase = 0
          let lookAt: Vec3
          let idle = 1
          let breath = 0
          let shift = 0

          if (layout) {
            pos = layout.actorPosition(i, config.cast.actors.length)
            const eye = presets[0]!.eye
            yaw = Math.atan2(eye[0] - pos[0], eye[2] - pos[2])
            lookAt = eye
            breath = Math.sin(time * 1.6 + i)
          } else if (settings.castMode === 'sidewalk') {
            if (i === 0) {
              const gy = groundAt(-0.85, 0.5, 1.45)
              pos = [-0.85, gy, 1.45]
              yaw = -2.55
              lookAt = [0.35 + 0.9 * Math.sin(time * 0.55), gy + 1.54, 1.75 - 3.2 * (0.5 + 0.5 * Math.cos(time * 0.42))]
              breath = Math.sin(time * 1.7)
              shift = 0.1 * Math.sin(time * 0.9)
            } else {
              const gy = groundAt(0.35, 0.5, 1.75)
              pos = [0.35, gy, 1.75]
              yaw = -2.95
              lookAt = [-0.85 + 0.8 * Math.sin(time * 0.48), gy + 1.52, 1.45 - 2.8 * (0.5 + 0.5 * Math.sin(time * 0.37))]
              breath = Math.sin(time * 1.5 + 1.1)
              shift = 0.09 * Math.sin(time * 0.8 + 1.7)
            }
          } else {
            const sample = sampleWalkTour(i === 0 ? world.tick : Math.max(0, world.tick - 110), groundAt)
            pos = sample.position
            yaw = sample.yaw
            speed = sample.speed
            phase = sample.phase
            lookAt = sample.lookAt
            idle = speed > 0 ? 0 : 1
            breath = Math.sin(time * 1.6 + i)
          }

          const actorLayer = layout ? ((layout.start as { layer?: number }).layer ?? 0) : pos[1] >= 2.8 ? 1 : 0
          if (actorLayer > settings.cutawayLayer) continue
          markerPositions.push(pos)
          if (!needSplats) continue

          const blinkTime = i === 0 ? time : time + 1.6
          const blinkPeriod = i === 0 ? 4 : 4.3
          const blink = Math.max(0, 1 - Math.abs((blinkTime % blinkPeriod) - blinkPeriod * 0.5) * 9)
          const pose = solvePose(actorSpec.rig, {
            position: pos,
            ground: world.ground(pos[1] + 0.5),
            yaw,
            time,
            speed,
            phase,
            idle,
            breath,
            shift,
            lookAt,
            face: { blink },
          })
          if (useGlCast) {
            const isInside = sectorOcclusion.sectors.some(
              sb =>
                sb.inside &&
                pos[0] >= sb.x0 &&
                pos[0] <= sb.x1 &&
                pos[2] >= sb.z0 &&
                pos[2] <= sb.z1 &&
                pos[1] + 0.5 >= sb.floor &&
                pos[1] + 0.5 <= sb.ceiling,
            )
            glActors.push({
              id: actorSpec.id,
              ownerId: 1000 + i,
              baseCloud,
              pose,
              groundY: pos[1],
              height: actorSpec.rig.height,
              tick: world.tick,
              isInside,
            })
          } else {
            const posed = skinCloud(baseCloud, pose, castPosed[i])
            castPosed[i] = posed
            const colors = activeProfile.shadeActor ? activeProfile.shadeActor(posed, sky.view.light) : posed.colors
            glSplats.push({ draw: activeProfile.shadeActor ? { ...posed, colors } : posed, ownerId: -1, isDynamic: true })
            glSplats.push({ draw: shadow(pos), ownerId: -1, isDynamic: true })
          }
        }
      } else if (referenceModel && config.reference && refOrigin) {
        markerPositions.push(refOrigin)
        if (needSplats) {
          const time = world.tick / 60
          const pose = solvePose(config.reference.rig, {
            position: refOrigin,
            ground: world.ground(refOrigin[1] + 0.5),
            yaw: -2.5,
            time,
            idle: 1,
            breath: Math.sin(time * 1.7),
            shift: 0.12 * Math.sin(time),
            lookAt: [-5 + 1.6 * Math.sin(time * 0.72), 1.56, -5],
            face: { blink: Math.max(0, 1 - Math.abs((time % 4) - 2) * 9) },
          })
          refPosed = skinCloud(referenceModel, pose, refPosed)
          glSplats.push({ draw: refPosed, ownerId: -1, isDynamic: true })
          if (settings.renderMode === 'hybrid') glSplats.push({ draw: shadow(refOrigin), ownerId: -1, isDynamic: true })
        }
      }

      updateActorMarkers(markerPositions)

      if (needSplats) {
        for (const d of sky.effects) glSplats.push({ draw: d, ownerId: -1, isDynamic: true })
        for (const d of damageEffects(block, world)) glSplats.push({ draw: d, ownerId: -1, isDynamic: true })
      }

      glRenderer.renderFrame({
        view: view3d,
        world,
        sky,
        weather: settings.weather,
        debugMode: settings.renderMode,
        palette: activeProfile.palette,
        gpuAtlas: activeProfile.gpuAtlas,
        glCastBridge: activeProfile.useStudioHook ? config.glCastBridge : undefined,
        castMode: settings.castMode,
        vertexLighting: settings.vertexLighting,
        outline: settings.outline,
        bloomMode: settings.bloomMode,
        textureScale: settings.textureScale,
        reliefStrength: settings.reliefStrength,
        rgbSigns: settings.rgbSigns,
        spillEnabled: settings.spillEnabled,
        cutawayLayer: settings.cutawayLayer,
        hideCeilings: settings.hideCeilings,
        sunKey: settings.sunKey,
        sunFill: settings.sunFill,
        useSunOverride: settings.useSunOverride,
        splatGroups: glSplats,
        actorInputs: glActors,
      })

      const seconds = Math.floor(world.tick / 60)
      el('time').textContent = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
      el('view-name').textContent = camera.label
      dirty = false
      return
    }

    const needShadowMap = settings.renderMode === 'hybrid' || settings.renderMode === 'surfaces'
    let shadowMap: SunShadowMap | undefined
    let shadowKey = ''
    if (needShadowMap) {
      const [lx = 0, ly = 0, lz = 0] = sky.view.light
      shadowKey = `${Math.round(lx * 1000)}:${Math.round(ly * 1000)}:${Math.round(lz * 1000)}:${anatomy ? 1 : 0}:${settings.renderMode}:${canopyY}:${supportPresent}:${panelPresent}:${partitionPresent}`
      if (!cachedShadowMap || cachedShadowKey !== shadowKey || cachedShadowWorld !== world) {
        cachedShadowMap = bakeSunShadowMap(activeSurfaces, anatomy ?? null, world, sky.view.light, {
          size: 1024,
          skipPieceIds: motion.moving,
        })
        cachedShadowKey = shadowKey
        cachedShadowWorld = world
      }
      shadowMap = cachedShadowMap
    }
    syncDoorOccluders(sectorOcclusion, world)
    const sceneLights = buildSceneLights(block, sky, settings.weather, settings.spillEnabled, world)
    const activeOcclusion =
      settings.renderMode === 'material' || settings.renderMode === 'depth' || settings.renderMode === 'normal'
        ? undefined
        : sectorOcclusion
    const closeUp = Math.hypot(eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]) < 4.5

    const surfaceOpts: SurfaceRenderOptions = {
      textureScale: settings.textureScale,
      reliefStrength: settings.reliefStrength,
      rgbSigns: settings.rgbSigns,
      cutawayLayer: settings.cutawayLayer,
      hideCeilings: settings.hideCeilings,
      debugMode: settings.renderMode,
      shadowMap,
      sceneLights,
      occlusion: activeOcclusion,
    }

    const markerPositions: Vec3[] = []
    const groups: Draw3d[] = []
    const useStudioPipeline = Boolean(
      config.studioHook &&
      config.cast?.studio &&
      activeProfile.useStudioHook &&
      settings.renderMode === 'hybrid',
    )
    const studioActors: StudioActorRenderInput[] = []
    const castGroupMap = new Map<number, number>()
    const sunOverrides = settings.useSunOverride
      ? { key: settings.sunKey, fill: settings.sunFill, sceneLights, occlusion: activeOcclusion }
      : { sceneLights, occlusion: activeOcclusion }
    const anatomyLighting = {
      light: sky.view.light,
      ambient: sky.view.ambient,
      keyGain: sky.keyGain,
      haze: sky.view.haze,
      background: sky.view.background,
      wet: sky.wet,
      dusk: sky.dusk,
      pointTerm: sky.pointTerm,
    }
    const pieceOffsets = {
      ...(orchard && { train: [sky.trainX, 0, 0] as const }),
      ...doorHingeOffsets(block, world),
    }
    const renderAnatomyPass = (
      targetFrame: { data: Uint8ClampedArray; depth: Float32Array },
      pass: 'opaque' | 'translucent',
      owner?: Int32Array,
      pieceFilter?: 'all' | 'static' | 'dynamic',
    ) => {
      if (!anatomy) return
      renderAnatomySolids(anatomy, {
        view: view3d,
        data: targetFrame.data,
        depth: targetFrame.depth,
        owner,
        materials: activeProfile.materials,
        textureScale: settings.textureScale,
        reliefStrength: settings.reliefStrength,
        cutawayLayer: settings.cutawayLayer,
        hideCeilings: settings.hideCeilings,
        sky,
        lighting: anatomyLighting,
        world,
        pieceOffsets,
        time: world.tick / 60,
        pass,
        debugMode: settings.renderMode,
        shadowMap,
        sceneLights,
        occlusion: activeOcclusion,
        pieceFilter,
        dynamicPieceIds: motion.moving,
      })
    }

    const pixelCount = res.width * res.height
    if (frameOwner.length !== pixelCount) {
      frameOwner = new Int32Array(pixelCount)
    }

    // 1. Backdrop surfaces (owner stays -1) -> opaque anatomy solids (owner >= 2000)
    // In hybrid mode with anatomy, cache static architectural surfaces + static anatomy + contact shadows + SSAO.
    let backdrop: BackdropBuffer | undefined
    let usedStaticCache = false
    if (settings.renderMode === 'hybrid' && needBackdrop && anatomy) {
      usedStaticCache = true
      if (workData.length !== pixelCount * 4) {
        workData = new Uint8ClampedArray(pixelCount * 4)
      }
      if (workDepth.length !== pixelCount) {
        workDepth = new Float32Array(pixelCount)
      }
      const doorGroceryOpen = Math.round((world.transform('door-grocery')?.[12] ?? 0) * 100)
      const doorLaundryOpen = Math.round((world.transform('door-laundry')?.[12] ?? 0) * 100)
      const nextStaticKey = [
        eye[0].toFixed(4),
        eye[1].toFixed(4),
        eye[2].toFixed(4),
        target[0].toFixed(4),
        target[1].toFixed(4),
        target[2].toFixed(4),
        fov.toFixed(4),
        res.width,
        res.height,
        settings.profile,
        settings.weather,
        settings.textureScale,
        settings.reliefStrength,
        settings.rgbSigns ? 1 : 0,
        settings.spillEnabled ? 1 : 0,
        settings.useSunOverride ? 1 : 0,
        settings.sunAzimuth,
        settings.sunElevation,
        settings.sunKey,
        settings.sunFill,
        settings.cutawayLayer,
        settings.hideCeilings ? 1 : 0,
        settings.renderMode,
        canopyY,
        supportPresent,
        panelPresent,
        partitionPresent,
        doorGroceryOpen,
        doorLaundryOpen,
        shadowKey,
      ].join('|')

      if (staticCacheKey !== nextStaticKey || staticCacheWorld !== world || staticDepth.length !== pixelCount) {
        frameOwner.fill(-1)
        const staticRendered = renderBackdrop(view3d, activeSurfaces, world, sky, activeProfile.materials, surfaceOpts)
        renderAnatomyPass(staticRendered, 'opaque', frameOwner, 'static')
        // 2. Prop ground contact shadows on floor backdrop (owner === -1) before Cast actors
        if (needShadowMap && propShadowPools.length > 0) {
          applyPropContactShadows(view3d, propShadowPools, {
            data: staticRendered.data,
            depth: staticRendered.depth,
            owner: frameOwner,
          })
        }
        // Depth-buffer SSAO strictly on static architectural pixels before any Cast/dynamic draw
        applyScreenSpaceAo(staticRendered.data, staticRendered.depth, frameOwner, res.width, res.height, view3d.fov)
        if (staticData.length !== pixelCount * 4) {
          staticData = new Uint8ClampedArray(pixelCount * 4)
        }
        if (staticDepth.length !== pixelCount) {
          staticDepth = new Float32Array(pixelCount)
        }
        if (staticOwner.length !== pixelCount) {
          staticOwner = new Int32Array(pixelCount)
        }
        staticData.set(staticRendered.data)
        staticDepth.set(staticRendered.depth)
        staticOwner.set(frameOwner)
        staticCacheKey = nextStaticKey
        staticCacheWorld = world
      }

      workData.set(staticData)
      workDepth.set(staticDepth)
      frameOwner.set(staticOwner)
      backdrop = { data: workData, depth: workDepth, materialIds: EMPTY_MATERIAL_IDS }
      renderAnatomyPass(backdrop, 'opaque', frameOwner, 'dynamic')
    } else if (needBackdrop) {
      frameOwner.fill(-1)
      backdrop = renderBackdrop(view3d, activeSurfaces, world, sky, activeProfile.materials, surfaceOpts)
      if (anatomy) {
        renderAnatomyPass(backdrop, 'opaque', frameOwner)
      }
      // 2. Prop ground contact shadows on floor backdrop (owner === -1) before Cast actors
      if (needShadowMap && propShadowPools.length > 0) {
        applyPropContactShadows(view3d, propShadowPools, {
          data: backdrop.data,
          depth: backdrop.depth,
          owner: frameOwner,
        })
      }
    } else {
      frameOwner.fill(-1)
    }

    if (needSplats) {
      for (const instance of instances) {
        if (layerOfInstance(instance) > settings.cutawayLayer) continue
        if (settings.hideCeilings && instance.id.startsWith('ceiling')) continue
        if (settings.renderMode === 'hybrid' && (fallbackSet.has(instance.id) || replacedSet.has(instance.id))) continue
        const transform = world.transform(instance.id)
        if (!transform) continue
        if (orchard && instance.id === 'train') transform[12] = sky.trainX
        const cloud = scene.clouds.get(instance.resource)!
        const lit = sky.shade(instance.id, { ...cloud, transform })
        if (refOrigin && settings.renderMode === 'splats' && instance.id === 'floor-sidewalk') {
          // Darken the receiving splats in splat-only mode; hybrid renders ground as a surface pass.
          const colors = lit.colors.slice()
          for (let i = 0; i < lit.radii.length; i++) {
            const dx = (lit.positions[3 * i]! - refOrigin[0]) / 0.52
            const dz = (lit.positions[3 * i + 2]! - refOrigin[2]) / 0.34
            const d = dx * dx + dz * dz
            if (d < 1) for (let k = 0; k < 3; k++) colors[4 * i + k]! *= 0.38 + 0.62 * d
          }
          groups.push({ ...lit, colors })
        } else {
          groups.push(lit)
        }
      }
    }

    if (hasCastReady && config.cast && settings.castMode !== 'off') {
      const time = world.tick / 60
      for (let i = 0; i < config.cast.actors.length; i++) {
        const actorSpec = config.cast.actors[i]!
        const baseCloud = castClouds[i]!
        let pos: Vec3
        let yaw: number
        let speed = 0
        let phase = 0
        let lookAt: Vec3
        let idle = 1
        let breath = 0
        let shift = 0

        if (layout) {
          pos = layout.actorPosition(i, config.cast.actors.length)
          const eye = presets[0]!.eye
          yaw = Math.atan2(eye[0] - pos[0], eye[2] - pos[2])
          lookAt = eye
          breath = Math.sin(time * 1.6 + i)
        } else if (settings.castMode === 'sidewalk') {
          if (i === 0) {
            const gy = groundAt(-0.85, 0.5, 1.45)
            pos = [-0.85, gy, 1.45]
            yaw = -2.55
            lookAt = [0.35 + 0.9 * Math.sin(time * 0.55), gy + 1.54, 1.75 - 3.2 * (0.5 + 0.5 * Math.cos(time * 0.42))]
            breath = Math.sin(time * 1.7)
            shift = 0.1 * Math.sin(time * 0.9)
          } else {
            const gy = groundAt(0.35, 0.5, 1.75)
            pos = [0.35, gy, 1.75]
            yaw = -2.95
            lookAt = [-0.85 + 0.8 * Math.sin(time * 0.48), gy + 1.52, 1.45 - 2.8 * (0.5 + 0.5 * Math.sin(time * 0.37))]
            breath = Math.sin(time * 1.5 + 1.1)
            shift = 0.09 * Math.sin(time * 0.8 + 1.7)
          }
        } else {
          const sample = sampleWalkTour(i === 0 ? world.tick : Math.max(0, world.tick - 110), groundAt)
          pos = sample.position
          yaw = sample.yaw
          speed = sample.speed
          phase = sample.phase
          lookAt = sample.lookAt
          idle = speed > 0 ? 0 : 1
          breath = Math.sin(time * 1.6 + i)
        }

        const actorLayer = layout ? ((layout.start as { layer?: number }).layer ?? 0) : pos[1] >= 2.8 ? 1 : 0
        if (actorLayer > settings.cutawayLayer) continue
        markerPositions.push(pos)
        if (!needSplats) continue

        const blinkTime = i === 0 ? time : time + 1.6
        const blinkPeriod = i === 0 ? 4 : 4.3
        const blink = Math.max(0, 1 - Math.abs((blinkTime % blinkPeriod) - blinkPeriod * 0.5) * 9)
        const pose = solvePose(actorSpec.rig, {
          position: pos,
          ground: world.ground(pos[1] + 0.5),
          yaw,
          time,
          speed,
          phase,
          idle,
          breath,
          shift,
          lookAt,
          face: { blink },
        })
        const posed = skinCloud(baseCloud, pose, castPosed[i])
        castPosed[i] = posed
        if (useStudioPipeline && config.studioHook && backdrop) {
          const actorInput: StudioActorRenderInput = {
            id: actorSpec.id,
            ownerId: 1000 + i,
            pose,
            groundY: pos[1],
            height: actorSpec.rig.height,
            baseCloud,
            posedCloud: posed,
          }
          studioActors.push(actorInput)
          config.studioHook.renderWardrobe(
            actorInput,
            view3d,
            settings.weather,
            { data: backdrop.data, depth: backdrop.depth, owner: frameOwner },
            sunOverrides,
          )
          const actorDraw = config.studioHook.prepareBodyDraw(actorInput, view3d, settings.weather, sunOverrides)
          castGroupMap.set(groups.length, actorInput.ownerId)
          groups.push(actorDraw)
        } else {
          const colors = activeProfile.shadeActor ? activeProfile.shadeActor(posed, sky.view.light) : posed.colors
          groups.push(activeProfile.shadeActor ? { ...posed, colors } : posed)
          groups.push(shadow(pos))
        }
      }
    } else if (referenceModel && config.reference && refOrigin) {
      markerPositions.push(refOrigin)
      if (needSplats) {
        const time = world.tick / 60
        const pose = solvePose(config.reference.rig, {
          position: refOrigin,
          ground: world.ground(refOrigin[1] + 0.5),
          yaw: -2.5,
          time,
          idle: 1,
          breath: Math.sin(time * 1.7),
          shift: 0.12 * Math.sin(time),
          lookAt: [-5 + 1.6 * Math.sin(time * 0.72), 1.56, -5],
          face: { blink: Math.max(0, 1 - Math.abs((time % 4) - 2) * 9) },
        })
        refPosed = skinCloud(referenceModel, pose, refPosed)
        groups.push(refPosed)
        if (settings.renderMode === 'hybrid') groups.push(shadow(refOrigin))
      }
    }

    updateActorMarkers(markerPositions)

    if (needSplats) {
      groups.push(...sky.effects)
      groups.push(...damageEffects(block, world))
    }

    if (settings.renderMode === 'hybrid' && backdrop) {
      // 3. Organic splats + Cast bodies; reset non-Cast splat pixels so they never inherit stale owner >= 2000.
      const rendered = render3d(view3d, groups, { data: backdrop.data, depth: backdrop.depth })
      for (let k = 0; k < frameOwner.length; k++) {
        const splatGroup = rendered.owner[k]!
        if (splatGroup >= 0) {
          frameOwner[k] = castGroupMap.get(splatGroup) ?? -1
        }
      }
      // 4. Depth-buffer SSAO strictly on architectural pixels (skips Cast 1000..1999 and open sky).
      if (!usedStaticCache) {
        applyScreenSpaceAo(rendered.data, rendered.depth, frameOwner, res.width, res.height, view3d.fov)
      }

      // 5. Translucent glazing passes (surfaces portals + anatomy glass) depth-tested over final opaque depth.
      renderGlassPass(view3d, activeSurfaces, world, sky, rendered, surfaceOpts)
      renderAnatomyPass(rendered, 'translucent')
      renderAtmospherePass(view3d, block, world, sky, settings.weather, sceneLights, rendered, {
        spillEnabled: settings.spillEnabled,
        debugMode: settings.renderMode,
      })

      // 6. Finish pass (studio silhouettes/rims/cards or automata seam ink + palette quantization).
      if (useStudioPipeline && config.studioHook) {
        config.studioHook.finishAndCards(
          studioActors,
          view3d,
          settings.weather,
          { data: rendered.data, depth: rendered.depth, owner: frameOwner },
          {
            outline: settings.outline,
            key: settings.useSunOverride ? settings.sunKey : undefined,
            fill: settings.useSunOverride ? settings.sunFill : undefined,
            sceneLights,
            bloomMode: settings.bloomMode,
            occlusion: activeOcclusion,
            closeUp,
          },
        )
      } else {
        if (settings.outline && anatomy) {
          applyAnatomySeamInk(rendered.data, frameOwner, rendered.depth, res.width, res.height)
        }
        finishFrame(rendered.data, rendered.depth, res.width, res.height, activeProfile.palette, { outline: settings.outline })
      }
      ctx!.putImageData(new ImageData(rendered.data, res.width, res.height), 0, 0)
    } else if (settings.renderMode === 'splats') {
      const rendered = render3d(view3d, groups)
      finishFrame(rendered.data, rendered.depth, res.width, res.height, activeProfile.palette, { outline: settings.outline })
      ctx!.putImageData(new ImageData(rendered.data, res.width, res.height), 0, 0)
    } else if (settings.renderMode === 'surfaces' && backdrop) {
      applyScreenSpaceAo(backdrop.data, backdrop.depth, frameOwner, res.width, res.height, view3d.fov)
      renderGlassPass(view3d, activeSurfaces, world, sky, backdrop, surfaceOpts)
      renderAnatomyPass(backdrop, 'translucent')
      renderAtmospherePass(view3d, block, world, sky, settings.weather, sceneLights, backdrop, {
        spillEnabled: settings.spillEnabled,
        debugMode: settings.renderMode,
      })
      if (settings.outline && anatomy) {
        applyAnatomySeamInk(backdrop.data, frameOwner, backdrop.depth, res.width, res.height)
      }
      finishFrame(backdrop.data, backdrop.depth, res.width, res.height, activeProfile.palette, { outline: settings.outline })
      ctx!.putImageData(new ImageData(new Uint8ClampedArray(backdrop.data), res.width, res.height), 0, 0)
    } else if (backdrop) {
      ctx!.putImageData(new ImageData(new Uint8ClampedArray(backdrop.data), res.width, res.height), 0, 0)
    }

    const seconds = Math.floor(world.tick / 60)
    el('time').textContent = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
    el('view-name').textContent = camera.label
    dirty = false
  }

  function applySettings(patch: Partial<ViewerSettings>) {
    settings = { ...settings, ...patch }
    light.value = settings.weather
    config.onStateChange?.(structuredClone(settings))
    render()
  }

  function captureState(): ViewerStateSnapshot {
    const res = resolveResolution(settings.resolution, camera.eye, camera.target)
    return {
      sector: camera.id,
      tick: world.tick,
      profile: settings.profile,
      resolution: settings.resolution,
      tier: res.tier,
      weather: settings.weather,
      renderMode: settings.renderMode,
      vertexLighting: settings.vertexLighting,
      outline: settings.outline,
      bloomMode: settings.bloomMode,
      textureScale: settings.textureScale,
      reliefStrength: settings.reliefStrength,
      rgbSigns: settings.rgbSigns,
      spillEnabled: settings.spillEnabled,
      cutawayLayer: settings.cutawayLayer,
      hideCeilings: settings.hideCeilings,
      castMode: settings.castMode,
      opened,
      width: view.width,
      height: view.height,
      paused,
      camera: {
        id: camera.id,
        label: camera.label,
        eye: [...camera.eye] as Vec3,
        target: [...camera.target] as Vec3,
        fov: camera.fov,
      },
      sunOverride: {
        enabled: settings.useSunOverride,
        azimuth: settings.sunAzimuth,
        elevation: settings.sunElevation,
        key: settings.sunKey,
        fill: settings.sunFill,
      },
      snapshot: world.snapshot(),
    }
  }

  function restoreState(raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid saved state')
    const s = raw as Record<string, unknown>
    if (!s.snapshot || typeof s.snapshot !== 'object') throw new Error('Missing world snapshot')
    const nextWorld = new World(block)
    nextWorld.restore(s.snapshot as ReturnType<World['snapshot']>)
    world = nextWorld

    const sun = (s.sunOverride && typeof s.sunOverride === 'object' ? s.sunOverride : {}) as Record<string, unknown>
    const nextProfile = typeof s.profile === 'string' && Object.hasOwn(config.profiles, s.profile)
      ? (s.profile as VisualProfile)
      : settings.profile
    settings = {
      ...settings,
      profile: nextProfile,
      resolution: (s.resolution as ResolutionPreset) ?? settings.resolution,
      renderMode: (s.renderMode as SurfaceDebugMode) ?? settings.renderMode,
      vertexLighting: typeof s.vertexLighting === 'boolean' ? s.vertexLighting : false,
      outline: typeof s.outline === 'boolean' ? s.outline : settings.outline,
      bloomMode: s.bloomMode === 'duel' || s.bloomMode === 'optical' || s.bloomMode === 'off'
        ? s.bloomMode
        : settings.bloomMode,
      textureScale: typeof s.textureScale === 'number' ? s.textureScale : settings.textureScale,
      reliefStrength: typeof s.reliefStrength === 'number' ? s.reliefStrength : settings.reliefStrength,
      rgbSigns: typeof s.rgbSigns === 'boolean' ? s.rgbSigns : settings.rgbSigns,
      weather: (typeof s.weather === 'string' ? s.weather : settings.weather) as ViewerSettings['weather'],
      spillEnabled: typeof s.spillEnabled === 'boolean' ? s.spillEnabled : settings.spillEnabled,
      useSunOverride: typeof sun.enabled === 'boolean' ? sun.enabled : settings.useSunOverride,
      sunAzimuth: typeof sun.azimuth === 'number' ? sun.azimuth : settings.sunAzimuth,
      sunElevation: typeof sun.elevation === 'number' ? sun.elevation : settings.sunElevation,
      sunKey: typeof sun.key === 'number' ? sun.key : settings.sunKey,
      sunFill: typeof sun.fill === 'number' ? sun.fill : settings.sunFill,
      cutawayLayer: typeof s.cutawayLayer === 'number' ? s.cutawayLayer : settings.cutawayLayer,
      hideCeilings: typeof s.hideCeilings === 'boolean' ? s.hideCeilings : settings.hideCeilings,
      castMode: (s.castMode as CastMode) ?? settings.castMode,
    }
    light.value = settings.weather

    if (typeof s.opened === 'boolean') {
      opened = s.opened
      doors.textContent = opened ? 'Close doors' : 'Open doors'
    }

    proof = -1
    damage.disabled = false
    damage.textContent = completed ? 'Replay damage test' : 'Run damage test'

    if (s.camera && typeof s.camera === 'object') {
      const cam = s.camera as Record<string, unknown>
      if (
        typeof cam.id === 'string' &&
        typeof cam.label === 'string' &&
        Array.isArray(cam.eye) && cam.eye.length === 3 &&
        Array.isArray(cam.target) && cam.target.length === 3 &&
        typeof cam.fov === 'number'
      ) {
        const nextCam: ViewerCamera = {
          id: cam.id,
          label: cam.label,
          eye: [Number(cam.eye[0]), Number(cam.eye[1]), Number(cam.eye[2])],
          target: [Number(cam.target[0]), Number(cam.target[1]), Number(cam.target[2])],
          fov: cam.fov,
        }
        home = presets.find(c => c.label === nextCam.label) ?? nextCam
        camera = structuredClone(nextCam)
        upper = ['apartment', 'landing', 'rail'].includes(camera.id)
        el('view-name').textContent = camera.label
        el('hint').textContent = camera.label === 'Walk' ? 'WASD to step · Drag to look' : 'Drag to orbit · Scroll to zoom'
        for (const button of camerasNav.querySelectorAll('button')) {
          button.setAttribute('aria-pressed', String(button.textContent === camera.label))
        }
      }
    }

    pause(true)
    config.onStateChange?.(structuredClone(settings))
    map()
    render()
  }

  reset()
  render()
  display = connectDisplay(view, el<HTMLButtonElement>('hybrid'), el('hybrid-status'))

  let prior = performance.now()
  let remainder = 0
  function frame(now: number) {
    let playbackTime: number | undefined
    if (!paused) {
      remainder += Math.max(0, Math.min(250, now - prior)) * 0.06
      const ticks = Math.floor(remainder)
      remainder -= ticks
      const expected = world.tick + ticks
      advance(ticks)
      if (!dirty && ticks > 0 && world.tick === expected) playbackTime = now
    }
    prior = now
    if (!paused || dirty) render(playbackTime)
    else display?.checkDensity()
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)

  return {
    hasWasher: Boolean(washer),
    hasTour: orchard,
    canvas: view,
    getSettings: () => structuredClone(settings),
    applySettings,
    captureState,
    restoreState,
    stepTick() {
      advance(1)
      render()
    },
    triggerWashCycle() {
      if (!washer) return
      world.apply({ id: 'wash-' + world.revision, part: washer.id, seed: (world.tick % 97) + 1 })
      pause(false)
      render()
    },
    pause,
    isPaused: () => paused,
    renderNow: render,
  }
}
