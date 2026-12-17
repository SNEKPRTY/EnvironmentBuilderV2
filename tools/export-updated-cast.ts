import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadScene, type Cloud, type Manifest } from '@automataframework/splat'
import type { Rig } from '@portable-scene/player'
import type { HairCards } from '../packages/studio-render/src/card-render.ts'
import {
  decodeCardsBundle,
  decodeWardrobeBundle,
  encodeCardsBundle,
  encodeWardrobeBundle,
} from '../packages/studio-render/src/cast-bundle.ts'
import {
  shade as studioShade,
  type Finish,
  type FinishRole,
} from '../packages/studio-render/src/textiles.ts'
import {
  computePatchNormals,
  type WardrobePatch as StudioWardrobePatch,
} from '../packages/studio-render/src/wardrobe-raster.ts'

const DEFAULT_OUT_DIR = 'out/updated-cast'
const DEFAULT_FIGURE_REPO = '/Users/mcthaydt/Downloads/Splat-T3/workspace/FigureBuilderV2'
const DEFAULT_STUDIO_BASES = '/Users/mcthaydt/Downloads/Splat-T3/workspace/studio-bases'

const CONCEALED_PREFIXES = ['briefs-', 'undershirt-', 'bralette-'] as const
const EYE_DETAIL = 2
const EYE_WHITE = 3
const EYE_GLINT = 4

type StudioBase = 'studio-m' | 'studio-f'

interface StudioCatalog {
  version: number
  manifest: Manifest
  actors: { resource: string; rig: Rig }[]
}

interface FigWardrobePatch {
  name: string
  finish: Finish
  uv: Float32Array
  indices: Uint32Array
  nu: number
  nv: number
  flip: boolean
  opacity: number
}

interface FigWardrobeMesh {
  cloud: Cloud
  patches: FigWardrobePatch[]
}

interface CardMesh {
  positions: Float32Array
  normals: Float32Array
  indices: Uint16Array
  uv: Float32Array
  texture: { width: number; height: number; data: Uint8Array }
}

interface ActorPreviewView {
  actor: { rig: Rig; cloud: Cloud }
  wardrobe?: {
    mesh: FigWardrobeMesh
    mask(colors: Uint8Array): Uint8Array
  }
  skinMaterial?: {
    end: number
    eyes?: Uint8Array
    mouthBed?: Int32Array
  }
}

interface StudioRecipe {
  look: {
    base: StudioBase
    face: Record<string, number>
  }
  layers: Record<string, boolean>
  outfit: unknown
  hairMotion: number
  fabric: unknown
  hairCards: unknown
  defaultBeard?: true
  showHair?: boolean
  fit?: Record<string, number>
  pecMotion?: number
  seatMotion?: number
  faceDetail?: unknown
  makeup?: unknown
}

interface CastStudioActor {
  id: 'a' | 'b'
  base: StudioBase
  headJointIndex: number
  wardrobeFile: string
  wardrobeSha256: string
  cardsFile: string
  cardsSha256: string
  lashesFile?: string
  lashesSha256?: string
}

interface CliOptions {
  outDir: string
  figureRepo: string
  studioBases: string
}

type FigShadeFn = (
  f: Finish,
  u: number,
  v: number,
  nx: number,
  ny: number,
  nz: number,
  footprint: number,
) => number

function parseArgs(argv: readonly string[]): CliOptions {
  let outDir = DEFAULT_OUT_DIR
  let figureRepo = DEFAULT_FIGURE_REPO
  let studioBases = DEFAULT_STUDIO_BASES
  let positionalSet = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--figure-repo' || arg.startsWith('--figure-repo=')) {
      const value = arg.includes('=') ? arg.slice('--figure-repo='.length) : argv[++i]
      if (!value) throw Error('Missing value for --figure-repo')
      figureRepo = value
    } else if (arg === '--studio-bases' || arg.startsWith('--studio-bases=')) {
      const value = arg.includes('=') ? arg.slice('--studio-bases='.length) : argv[++i]
      if (!value) throw Error('Missing value for --studio-bases')
      studioBases = value
    } else if (arg.startsWith('-')) {
      throw Error(`Unknown option: ${arg}`)
    } else if (!positionalSet) {
      outDir = arg
      positionalSet = true
    } else {
      throw Error(`Unexpected positional argument: ${arg}`)
    }
  }

  return {
    outDir: resolve(outDir),
    figureRepo: resolve(figureRepo),
    studioBases: resolve(studioBases),
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function createCloud(count: number): Cloud {
  return {
    positions: new Float32Array(count * 3),
    normals: new Float32Array(count * 3),
    radii: new Float32Array(count),
    colors: new Uint8Array(count * 4),
    joints: new Uint16Array(count * 4),
    weights: new Float32Array(count * 4),
    regions: new Uint8Array(count),
  }
}

function writeUnitNormal(out: Float32Array, offset: number, nx: number, ny: number, nz: number): void {
  const len = Math.hypot(nx, ny, nz)
  if (len > 1e-12 && Number.isFinite(len)) {
    out[offset] = nx / len
    out[offset + 1] = ny / len
    out[offset + 2] = nz / len
  } else {
    out[offset] = 0
    out[offset + 1] = 0
    out[offset + 2] = 1
  }
}

function writeNormalizedSkin(
  srcJoints: Uint16Array,
  srcWeights: Float32Array,
  srcIdx: number,
  dstJoints: Uint16Array,
  dstWeights: Float32Array,
  dstIdx: number,
): void {
  const s = srcIdx * 4
  const d = dstIdx * 4
  let sum = 0
  for (let k = 0; k < 4; k++) {
    const w = srcWeights[s + k]!
    const safe = Number.isFinite(w) && w > 0 ? w : 0
    dstJoints[d + k] = srcJoints[s + k]!
    dstWeights[d + k] = safe
    sum += safe
  }
  if (sum > 0) {
    for (let k = 0; k < 4; k++) dstWeights[d + k]! /= sum
  } else {
    dstJoints[d] = 0
    dstJoints[d + 1] = 0
    dstJoints[d + 2] = 0
    dstJoints[d + 3] = 0
    dstWeights[d] = 1
    dstWeights[d + 1] = 0
    dstWeights[d + 2] = 0
    dstWeights[d + 3] = 0
  }
}

/** Validate finite positions, unit normals, positive radii, normalized skin4 bindings, and region tags. */
function validateCloud(cloud: Cloud, jointCount: number, label: string): void {
  const { positions, normals, radii, joints, weights, regions } = cloud
  const count = radii.length
  if (count === 0) throw Error(`Empty cloud for ${label}`)
  for (let i = 0; i < count; i++) {
    const p = i * 3
    if (!Number.isFinite(positions[p]! + positions[p + 1]! + positions[p + 2]!)) {
      throw Error(`Non-finite position at ${label}[${i}]`)
    }
    const len = Math.hypot(normals[p]!, normals[p + 1]!, normals[p + 2]!)
    if (!(Math.abs(len - 1) < 0.01)) {
      throw Error(`Non-unit normal (${len}) at ${label}[${i}]`)
    }
    if (!(radii[i]! > 0) || !Number.isFinite(radii[i]!)) {
      throw Error(`Invalid radius (${radii[i]}) at ${label}[${i}]`)
    }
    let sum = 0
    for (let k = i * 4; k < i * 4 + 4; k++) {
      if (joints[k]! >= jointCount || !(weights[k]! >= 0)) {
        throw Error(`Invalid skin4 binding at ${label}[${i}]`)
      }
      sum += weights[k]!
    }
    if (!(Math.abs(sum - 1) < 1e-4)) {
      throw Error(`Weight sum ${sum} !== 1 at ${label}[${i}]`)
    }
    if (regions[i]! > 11) {
      throw Error(`Unexpected region ${regions[i]} at ${label}[${i}]`)
    }
  }
}

/** Extract visible masked body, face, eye, lip, brow, beard, and hand skin4 splats. */
function buildBodyLayer(view: ActorPreviewView, base: StudioBase): Cloud {
  const src = view.actor.cloud
  const masked = view.wardrobe ? view.wardrobe.mask(src.colors) : src.colors
  const eyes = view.skinMaterial?.eyes
  const mouthBed = view.skinMaterial?.mouthBed
  const skinEnd = view.skinMaterial?.end ?? src.radii.length

  let count = 0
  for (let k = 0; k < src.radii.length; k++) {
    if (masked[4 * k + 3]! > 0) count++
  }

  const out = createCloud(count)
  let dst = 0
  for (let k = 0; k < src.radii.length; k++) {
    const alpha = masked[4 * k + 3]!
    if (alpha === 0) continue

    const s3 = k * 3
    const d3 = dst * 3
    out.positions[d3] = src.positions[s3]!
    out.positions[d3 + 1] = src.positions[s3 + 1]!
    out.positions[d3 + 2] = src.positions[s3 + 2]!
    writeUnitNormal(out.normals, d3, src.normals[s3]!, src.normals[s3 + 1]!, src.normals[s3 + 2]!)

    out.radii[dst] = src.radii[k]!

    const s4 = k * 4
    const d4 = dst * 4
    out.colors[d4] = masked[s4]!
    out.colors[d4 + 1] = masked[s4 + 1]!
    out.colors[d4 + 2] = masked[s4 + 2]!
    out.colors[d4 + 3] = alpha

    writeNormalizedSkin(src.joints, src.weights, k, out.joints, out.weights, dst)

    let region = src.regions[k]!
    if (eyes && k < eyes.length) {
      const eyeTag = eyes[k]!
      if (eyeTag === EYE_DETAIL || eyeTag === EYE_WHITE || eyeTag === EYE_GLINT) {
        // Midnight's eye folds are static in EnvironmentBuilderV2, so keep sclera/iris/glints
        // in region 10 (neutral lighting without blink-squash); Juniper blinks region 8 cleanly.
        region = base === 'studio-m' ? 10 : 8
      }
    } else if (mouthBed && k >= skinEnd && k < skinEnd + mouthBed.length) {
      if (mouthBed[k - skinEnd]! < 0) region = 9
    }
    out.regions[dst] = region
    dst++
  }

  return out
}

/**
 * Recover the WeakMap FinishRole from FigureBuilderV2's separate textiles module instance.
 * `isHardware` is queried directly; stitch/patch roles are identified by comparing FigureBuilderV2's
 * WeakMap-backed `shade(f)` against an unmapped clone `{ ...f }`.
 */
function detectFigureFinishRole(
  f: Finish,
  isHardware: (finish: Finish) => boolean,
  figShade: FigShadeFn,
): FinishRole | undefined {
  if (f._role) return f._role
  if (isHardware(f)) return 'hardware'

  const fp = 0.0001
  const plain: Finish = { ...f }
  let differs = false
  for (const [u, v] of [
    [0.1, 0.1],
    [0.5, 0.5],
    [0.23, 0.71],
    [0.87, 0.34],
  ] as const) {
    if (figShade(f, u, v, 0, 0, 1, fp) !== figShade(plain, u, v, 0, 0, 1, fp)) {
      differs = true
      break
    }
  }
  if (!differs) return undefined

  const scale = 1000 / (f.textureScale || 1)
  const step = 0.6 / scale
  let varyU = false
  let varyV = false
  const ref = figShade(f, 0.25, 0.25, 0, 0, 1, fp)
  for (let k = 1; k <= 4; k++) {
    if (figShade(f, 0.25 + k * step, 0.25, 0, 0, 1, fp) !== ref) varyU = true
    if (figShade(f, 0.25, 0.25 + k * step, 0, 0, 1, fp) !== ref) varyV = true
  }
  if (varyU && varyV) return 'patch'
  if (varyU) return 'u'
  if (varyV) return 'v'
  return 'patch'
}

function cloneFinishWithRole(
  orig: Finish,
  isHardware: (finish: Finish) => boolean,
  figShade: FigShadeFn,
  patchName: string,
): Finish {
  const role = detectFigureFinishRole(orig, isHardware, figShade)
  const cloned: Finish = role ? { ...orig, _role: role } : { ...orig }
  // Verify exact shade parity between FigureBuilderV2's WeakMap finish and studio-render's _role finish.
  for (const [u, v, fp] of [
    [0.1, 0.2, 0.002],
    [0.5, 0.5, 0.005],
    [0.83, 0.41, 0.001],
  ] as const) {
    const expected = figShade(orig, u, v, 0.1, 0.2, 0.97, fp)
    const actual = studioShade(cloned, u, v, 0.1, 0.2, 0.97, fp)
    if (expected !== actual) {
      throw Error(`Finish shade mismatch on patch ${patchName} (role=${role ?? 'base'}): ${expected} !== ${actual}`)
    }
  }
  return cloned
}

/**
 * Filter concealed underwear patches, compact the wardrobe Cloud to referenced vertices only,
 * remap patch indices cleanly to [0..keptCount-1], compute unit rest normals, and encode WD01.
 */
function buildWardrobeBundleBytes(
  mesh: FigWardrobeMesh,
  jointCount: number,
  isHardware: (finish: Finish) => boolean,
  figShade: FigShadeFn,
  label: string,
): { bytes: Uint8Array; vertexCount: number; patchCount: number } {
  const keptPatches = mesh.patches.filter(
    patch => !CONCEALED_PREFIXES.some(prefix => patch.name.startsWith(prefix)),
  )
  if (keptPatches.length === 0) throw Error(`No kept wardrobe patches for ${label}`)

  const src = mesh.cloud
  const used = new Uint8Array(src.radii.length)
  for (const patch of keptPatches) {
    const expectedVerts = (patch.nu + 1) * (patch.nv + 1)
    if (patch.indices.length !== expectedVerts || patch.uv.length !== expectedVerts * 2) {
      throw Error(`Invalid patch grid buffers on ${label}:${patch.name}`)
    }
    for (let i = 0; i < patch.indices.length; i++) {
      const idx = patch.indices[i]!
      if (idx >= src.radii.length) throw Error(`Out-of-range wardrobe vertex ${idx} on ${patch.name}`)
      used[idx] = 1
    }
  }

  const remap = new Int32Array(src.radii.length).fill(-1)
  let keptCount = 0
  for (let i = 0; i < used.length; i++) {
    if (used[i]) remap[i] = keptCount++
  }
  if (keptCount === 0) throw Error(`Empty compacted wardrobe cloud for ${label}`)

  const cloud = createCloud(keptCount)
  for (let s = 0; s < used.length; s++) {
    const d = remap[s]!
    if (d < 0) continue

    const s3 = s * 3
    const d3 = d * 3
    cloud.positions[d3] = src.positions[s3]!
    cloud.positions[d3 + 1] = src.positions[s3 + 1]!
    cloud.positions[d3 + 2] = src.positions[s3 + 2]!
    cloud.radii[d] = src.radii[s]!

    const s4 = s * 4
    const d4 = d * 4
    cloud.colors[d4] = src.colors[s4]!
    cloud.colors[d4 + 1] = src.colors[s4 + 1]!
    cloud.colors[d4 + 2] = src.colors[s4 + 2]!
    cloud.colors[d4 + 3] = src.colors[s4 + 3]!

    writeNormalizedSkin(src.joints, src.weights, s, cloud.joints, cloud.weights, d)
    cloud.regions[d] = src.regions[s]!
  }

  const finishCache = new Map<Finish, Finish>()
  const patches: StudioWardrobePatch[] = keptPatches.map(patch => {
    let finish = finishCache.get(patch.finish)
    if (!finish) {
      finish = cloneFinishWithRole(patch.finish, isHardware, figShade, patch.name)
      finishCache.set(patch.finish, finish)
    }

    const indices = new Uint32Array(patch.indices.length)
    for (let i = 0; i < patch.indices.length; i++) {
      const mapped = remap[patch.indices[i]!]!
      if (mapped < 0 || mapped >= keptCount) {
        throw Error(`Invalid remapped wardrobe index ${mapped} on ${patch.name}`)
      }
      indices[i] = mapped
    }

    return {
      name: patch.name,
      finish,
      uv: patch.uv.slice(),
      indices,
      nu: patch.nu,
      nv: patch.nv,
      flip: patch.flip,
      opacity: patch.opacity,
    }
  })

  computePatchNormals(patches, cloud)
  for (let i = 0; i < cloud.normals.length; i += 3) {
    writeUnitNormal(cloud.normals, i, cloud.normals[i]!, cloud.normals[i + 1]!, cloud.normals[i + 2]!)
  }
  validateCloud(cloud, jointCount, label)

  const bytes = encodeWardrobeBundle({ cloud, patches })
  const decoded = decodeWardrobeBundle(bytes)
  if (decoded.cloud.radii.length !== keptCount || decoded.patches.length !== patches.length) {
    throw Error(`Wardrobe bundle round-trip mismatch for ${label}`)
  }

  return { bytes, vertexCount: keptCount, patchCount: patches.length }
}

/** Copy, validate, and encode rest-pose HairCards/lash-card geometry + RGBA texture into HC01. */
function buildCardsBundleBytes(cards: CardMesh, label: string): { bytes: Uint8Array; vertexCount: number; triCount: number } {
  if (cards.positions.length === 0 || cards.positions.length % 3 !== 0) {
    throw Error(`Invalid card positions length for ${label}`)
  }
  const vertexCount = cards.positions.length / 3
  if (cards.normals.length !== vertexCount * 3 || cards.uv.length !== vertexCount * 2) {
    throw Error(`Invalid card attribute lengths for ${label}`)
  }
  if (cards.indices.length === 0 || cards.indices.length % 3 !== 0) {
    throw Error(`Invalid card index count for ${label}`)
  }
  const { width, height, data } = cards.texture
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0 || data.length !== width * height * 4) {
    throw Error(`Invalid card texture dimensions for ${label}`)
  }

  const positions = cards.positions.slice()
  const normals = cards.normals.slice()
  const uv = cards.uv.slice()
  const indices = cards.indices.slice()
  const texData = data.slice()

  for (let i = 0; i < vertexCount; i++) {
    const p3 = i * 3
    if (!Number.isFinite(positions[p3]! + positions[p3 + 1]! + positions[p3 + 2]!)) {
      throw Error(`Non-finite card position at ${label}[${i}]`)
    }
    const len = Math.hypot(normals[p3]!, normals[p3 + 1]!, normals[p3 + 2]!)
    if (!(Math.abs(len - 1) < 1e-3)) {
      throw Error(`Non-unit card normal (${len}) at ${label}[${i}]`)
    }
    writeUnitNormal(normals, p3, normals[p3]!, normals[p3 + 1]!, normals[p3 + 2]!)
    const p2 = i * 2
    if (!Number.isFinite(uv[p2]! + uv[p2 + 1]!)) {
      throw Error(`Non-finite card UV at ${label}[${i}]`)
    }
  }
  for (let t = 0; t < indices.length; t++) {
    if (indices[t]! >= vertexCount) {
      throw Error(`Out-of-range card index ${indices[t]} at ${label}[${t}]`)
    }
  }

  const clean: HairCards = {
    positions,
    normals,
    indices,
    uv,
    texture: { width, height, data: texData },
  }
  const bytes = encodeCardsBundle(clean)
  const decoded = decodeCardsBundle(bytes)
  if (decoded.positions.length !== positions.length || decoded.indices.length !== indices.length) {
    throw Error(`Cards bundle round-trip mismatch for ${label}`)
  }

  return { bytes, vertexCount, triCount: indices.length / 3 }
}

async function run(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2))
  const importFig = <T>(rel: string) => import(pathToFileURL(join(opts.figureRepo, rel)).href) as Promise<T>

  const [
    { studioGuideData },
    { unpackSkinGuide },
    { defaultStudioSettings },
    { policy },
    { previewActor },
    { restoredOutfit },
    { isHardware, shade: figShade },
    { defaultFit, defaultPecMotion },
    { defaultAnatomy },
    { fitLayers },
    { styleBrows },
    { prepareLashCards },
    { prepareHairCards },
    { measurements },
    { encode, descriptor },
    { solvePose },
  ] = await Promise.all([
    importFig<{ studioGuideData(): Promise<Record<StudioBase, string>> }>('viewer/skin-build.ts'),
    importFig<{ unpackSkinGuide(base64: string, base: StudioBase): Promise<unknown> }>('src/private/skin-data.ts'),
    importFig<{ defaultStudioSettings(base: StudioBase): StudioRecipe }>('viewer/inspector.ts'),
    importFig<{ policy(index: number, settings: StudioRecipe): unknown }>('viewer/frames.ts'),
    importFig<{ previewActor(...args: unknown[]): ActorPreviewView }>('src/private/preview.ts'),
    importFig<{ restoredOutfit(value: unknown): { accessories: { anchor: string }[] } }>('src/private/wardrobe/recipe.ts'),
    importFig<{ isHardware(f: Finish): boolean; shade: FigShadeFn }>('src/private/wardrobe/textiles.ts'),
    importFig<{ defaultFit(): Record<string, number>; defaultPecMotion: number }>('src/private/tissue.ts'),
    importFig<{ defaultAnatomy(base: StudioBase): { female?: Record<string, unknown> } }>('src/private/anatomy.ts'),
    importFig<{ fitLayers(...args: unknown[]): { rig: Rig; cloud: Cloud } }>('src/private/layers.ts'),
    importFig<{ styleBrows(source: Cloud, fitted: Cloud, fit: unknown, look: unknown): void }>('src/private/brow-style.ts'),
    importFig<{ prepareLashCards(...args: unknown[]): { cloud: Cloud; cards: CardMesh; apply(pose: unknown, posed: Cloud): void } | undefined }>('src/private/lash-cards.ts'),
    importFig<{ prepareHairCards(...args: unknown[]): { cards: CardMesh } }>('src/private/hair-cards.ts'),
    importFig<{ measurements(...args: unknown[]): { rig: Rig } }>('src/author/shape.ts'),
    importFig<{ encode(id: string, cloud: Cloud, jointCount: number): { data: Buffer; resource: Record<string, unknown> }; descriptor(resources: Record<string, unknown>[]): unknown }>('src/format.ts'),
    importFig<{ solvePose(rig: Rig, input?: Record<string, unknown>): unknown }>('player/src/index.ts'),
  ])

  const catalog = JSON.parse(await readFile(join(opts.studioBases, 'private.json'), 'utf8')) as StudioCatalog
  const scene = await loadScene(catalog.manifest, file => readFile(join(opts.studioBases, file)))
  const guides = await studioGuideData()

  const bases: readonly StudioBase[] = ['studio-m', 'studio-f']
  const exportIds = ['a', 'b'] as const
  const encodedResources: Record<string, unknown>[] = []
  const outputFiles = new Map<string, Uint8Array>()
  const behaviorActors: { resource: string; rig: Rig; sockets: string[] }[] = []
  const studioActors: CastStudioActor[] = []

  for (let i = 0; i < bases.length; i++) {
    const id = bases[i]!
    const exportId = exportIds[i]!
    const rawCloud = scene.clouds.get(id)
    const rawActor = catalog.actors[i]
    if (!rawCloud || !rawActor || rawActor.resource !== id) {
      throw Error(`Missing raw studio base for ${id}`)
    }
    const rawRig = rawActor.rig
    const guide = await unpackSkinGuide(guides[id], id)
    const recipe = defaultStudioSettings(id)
    recipe.showHair = true

    const controls = id === 'studio-f'
      ? recipe.fit
      : { ...defaultFit(), breastMotion: 0, pecMotion: defaultPecMotion, seatMotion: defaultFit().seatMotion }
    const outfit = restoredOutfit(recipe.outfit)

    const view = previewActor(
      { rig: rawRig, cloud: rawCloud },
      recipe.look,
      recipe.layers,
      [],
      policy(i, recipe),
      undefined,
      controls,
      { strength: recipe.hairMotion, fabric: recipe.fabric, cards: recipe.hairCards, defaultBeard: recipe.defaultBeard },
      guide,
      recipe.faceDetail,
      recipe.makeup,
      undefined,
      outfit,
    )
    if (!view.wardrobe) throw Error(`Missing wardrobe on previewActor for ${id}`)

    const headJointIndex = view.actor.rig.joints.findIndex(j => j.name === 'head')
    if (headJointIndex < 0) throw Error(`Missing head joint on ${id}`)

    // 1. Body/face/eyes/lips/brows/beard/hands skin4 splats only (no baked wardrobe or hair splats).
    const bodyCloud = buildBodyLayer(view, id)
    validateCloud(bodyCloud, view.actor.rig.joints.length, `${id} (${exportId} body)`)
    const packedBody = encode(exportId, bodyCloud, view.actor.rig.joints.length)
    encodedResources.push(packedBody.resource)
    outputFiles.set(`${exportId}.bin`, packedBody.data)

    // 2. Compacted live wardrobe triangle mesh + skin4 weights (WD01).
    const wardrobeResult = buildWardrobeBundleBytes(
      view.wardrobe.mesh,
      view.actor.rig.joints.length,
      isHardware,
      figShade,
      `${id} (${exportId} wardrobe)`,
    )
    const wardrobeFile = `${exportId}-wardrobe.bin`
    outputFiles.set(wardrobeFile, wardrobeResult.bytes)

    // 3. Rest-pose hair cards (HC01).
    const shape = { ...recipe.look, face: { ...recipe.look.face, liner: 0, browWeight: 0.5 } }
    const fit = measurements(rawRig, shape, { studioBuild: true, separateHair: true, studioBulkGrowth: 0 })
    const fitHeadIndex = fit.rig.joints.findIndex(j => j.name === 'head')
    if (fitHeadIndex !== headJointIndex) {
      throw Error(`Head joint mismatch on ${id}: ${headJointIndex} !== ${fitHeadIndex}`)
    }
    const headAccessory = outfit.accessories.find(a => a.anchor === 'head')
    const hair = prepareHairCards(recipe.look, fit, recipe.hairMotion, recipe.fabric, recipe.hairCards, headAccessory)
    const cardsResult = buildCardsBundleBytes(hair.cards, `${id} (${exportId} cards)`)
    const cardsFile = `${exportId}-cards.bin`
    outputFiles.set(cardsFile, cardsResult.bytes)

    // 4. Optional rest-pose lash cards (HC01) when present (studio-f).
    const exposed = { top: false, bottom: false, upperUnder: false, lowerUnder: false, shoes: false }
    const shapeOnly = id === 'studio-f'
      ? (() => {
          const body = defaultAnatomy('studio-f')
          return { ...body, female: { ...body.female!, projection: 0 } }
        })()
      : undefined
    const fitted = fitLayers(undefined, exposed, rawCloud, fit, recipe.look, shapeOnly)
    styleBrows(rawCloud, fitted.cloud, fit, recipe.look)
    const lids = prepareLashCards(
      rawCloud,
      fitted.cloud,
      fit,
      id === 'studio-f' ? (recipe.look.face.liner ?? 0) : 0,
      id,
    )

    let lashesInfo: { file: string; sha256: string; vertexCount: number; triCount: number; byteLength: number } | undefined
    if (lids && lids.cards.indices.length > 0) {
      const restPose = solvePose(fit.rig, {})
      const posedCopy = {
        ...lids.cloud,
        positions: lids.cloud.positions.slice(),
        normals: lids.cloud.normals.slice(),
      }
      lids.apply(restPose, posedCopy)
      const lashesResult = buildCardsBundleBytes(lids.cards, `${id} (${exportId} lashes)`)
      const lashesFile = `${exportId}-lashes.bin`
      outputFiles.set(lashesFile, lashesResult.bytes)
      lashesInfo = {
        file: lashesFile,
        sha256: sha256Hex(lashesResult.bytes),
        vertexCount: lashesResult.vertexCount,
        triCount: lashesResult.triCount,
        byteLength: lashesResult.bytes.byteLength,
      }
    }

    behaviorActors.push({
      resource: exportId,
      rig: view.actor.rig,
      sockets: ['hand_l', 'hand_r', 'head'],
    })

    const studioEntry: CastStudioActor = {
      id: exportId,
      base: id,
      headJointIndex,
      wardrobeFile,
      wardrobeSha256: sha256Hex(wardrobeResult.bytes),
      cardsFile,
      cardsSha256: sha256Hex(cardsResult.bytes),
      ...(lashesInfo ? { lashesFile: lashesInfo.file, lashesSha256: lashesInfo.sha256 } : {}),
    }
    studioActors.push(studioEntry)

    console.log(
      `${id} -> ${exportId}.bin: body=${bodyCloud.radii.length} (${packedBody.data.length} B), ` +
        `wardrobe=${wardrobeResult.vertexCount} verts/${wardrobeResult.patchCount} patches (${wardrobeResult.bytes.byteLength} B), ` +
        `cards=${cardsResult.vertexCount} verts/${cardsResult.triCount} tris (${cardsResult.bytes.byteLength} B)` +
        (lashesInfo ? `, lashes=${lashesInfo.vertexCount} verts/${lashesInfo.triCount} tris (${lashesInfo.byteLength} B)` : ''),
    )
  }

  const manifest = descriptor(encodedResources)
  const behavior = {
    version: '1.0',
    player: '1.0.0',
    hz: 60,
    actors: behaviorActors,
  }
  const castStudio = {
    version: 1,
    actors: studioActors,
  }

  rmSync(opts.outDir, { recursive: true, force: true })
  mkdirSync(opts.outDir, { recursive: true })
  writeFileSync(join(opts.outDir, 'manifest.json'), JSON.stringify(manifest))
  writeFileSync(join(opts.outDir, 'behavior.json'), JSON.stringify(behavior))
  writeFileSync(join(opts.outDir, 'cast-studio.json'), JSON.stringify(castStudio, null, 2))
  for (const [name, data] of outputFiles) {
    writeFileSync(join(opts.outDir, name), data)
  }

  console.log(`Exported updated studio cast to ${opts.outDir}`)
}

await run()
