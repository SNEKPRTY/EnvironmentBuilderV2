/**
 * Browser-safe CPU 3D solid triangle rasterizer for crafted `AnatomyPack` geometry.
 * Runs cleanly in both private studio and public Automata browser bundles with zero
 * Node built-in or private-asset dependencies.
 */

import type { View3d } from '@automataframework/splat/browser'
import type { MaterialSampleInput, MaterialProvider } from '../automata/materials.ts'
import type { AnatomyMeshGroup, AnatomyPack, SolidFinish } from '../anatomy/mesh-codec.ts'
import {
  applyWetPuddleReflection,
  architecturalAo,
  buildCameraBasis,
  celLightingOut,
  computeTangentBasis,
  perturbNormal,
  shadeGlassPixel,
  studioSpecular,
  verticalGrounding,
  type SkyState,
  type SurfaceDebugMode,
} from './surfaces.ts'
import { sampleSunShadow, type SunShadowMap } from './shadows.ts'
import { evalSceneLights, type ScenePointLight } from './scene-lights.ts'
import { sampleSectorAo, type SectorOcclusionIndex } from './sector-occlusion.ts'

export type AnatomyLayerPass = 'opaque' | 'translucent' | 'all'

export interface AnatomyCamera {
  eye: readonly number[]
  target: readonly number[]
  width?: number
  height?: number
  fov?: number
  orthographicHeight?: number
  background?: number
  ambient?: number
  light?: readonly number[]
  haze?: number
}

export interface AnatomyRenderProfile {
  materials?: MaterialProvider
  palette?: readonly number[]
  textureScale?: number
  reliefStrength?: number
}

export interface AnatomyLightingOptions {
  light?: readonly number[]
  ambient?: number
  keyGain?: number
  haze?: number
  background?: number
  wet?: boolean
  dusk?: boolean
  pointTerm?: (
    x: number,
    y: number,
    z: number,
    role: 'track' | 'outside' | 'inside' | 'shop' | 'other',
    sector: string,
  ) => { strength: number; warm: number; cool: number }
}

export interface PieceTransformSpec {
  removed?: boolean
  matrix?: ArrayLike<number>
  dx?: number
  dy?: number
  dz?: number
  angle?: number
  spin?: number
  spinRate?: number
  rotX?: number
  rotY?: number
  rotZ?: number
  axis?: 'x' | 'y' | 'z'
  pivot?: readonly [number, number, number]
}

export type PieceOffsetValue =
  | null
  | ArrayLike<number>
  | readonly [number, number, number]
  | PieceTransformSpec

export type PieceOffsets =
  | ReadonlyMap<string, PieceOffsetValue>
  | Readonly<Record<string, PieceOffsetValue>>
  | ((pieceId: string) => PieceOffsetValue | undefined)

export type SectorVisibilityFilter =
  | ReadonlySet<string>
  | readonly string[]
  | ReadonlyMap<string, boolean>
  | Readonly<Record<string, boolean>>
  | ((group: AnatomyMeshGroup) => boolean)

export interface AnatomyRenderOptions {
  cam?: View3d | AnatomyCamera
  view?: View3d | AnatomyCamera
  /** Target RGBA byte buffer (length `4 * w * h`), matching `BackdropBuffer.data` and `render3d().data`. */
  data?: Uint8ClampedArray
  /** Target ABGR `Uint32Array` pixel buffer (`0xffBBGGRR`, length `w * h`). Provide `data` or `rgb`. */
  rgb?: Uint32Array
  depth: Float32Array
  owner?: Int32Array
  w?: number
  h?: number
  profile?: AnatomyRenderProfile
  materials?: MaterialProvider
  time?: number
  pieceOffsets?: PieceOffsets
  world?: { transform(id: string): ArrayLike<number> | null }
  visibleSectors?: SectorVisibilityFilter
  sectorMask?: SectorVisibilityFilter
  cutawayLayer?: number
  hideCeilings?: boolean
  sky?: SkyState
  lighting?: AnatomyLightingOptions
  fog?: number
  haze?: number
  textureScale?: number
  reliefStrength?: number
  canopyIntact?: boolean
  pass?: AnatomyLayerPass
  alphaMode?: AnatomyLayerPass
  debugMode?: SurfaceDebugMode
  shadowMap?: SunShadowMap
  sceneLights?: readonly ScenePointLight[]
  occlusion?: SectorOcclusionIndex
  pieceFilter?: 'all' | 'static' | 'dynamic'
  dynamicPieceIds?: ReadonlySet<string>
}

interface ClipVert {
  cx: number
  cy: number
  cz: number
  wx: number
  wy: number
  wz: number
  nx: number
  ny: number
  nz: number
  u: number
  v: number
}

interface LabelBitmap {
  w: number
  h: number
  mask: Uint8Array
}

interface GlyphDef {
  w: number
  rows: readonly number[]
}

const Z_NEAR = 0.05
const DEFAULT_WASHER_PIVOT: readonly [number, number, number] = [5, 0.78, 10.4]
const ZERO_PIVOT: readonly [number, number, number] = [0, 0, 0]

const IS_LITTLE_ENDIAN = (() => {
  const probe = new Uint32Array([0x01020304])
  return new Uint8Array(probe.buffer)[0] === 0x04
})()

const OUTSIDE_SECTORS = new Set([
  'street',
  'sidewalk',
  'west',
  'east',
  'rear',
  'courtyard',
  'passage',
  'alley',
  'horizon',
])

const INSIDE_SECTORS = new Set([
  'grocery',
  'laundry',
  'apartment',
  'landing',
  'vestibule',
])

const MECHANICAL_FINISHES: ReadonlySet<SolidFinish> = new Set([
  'chrome',
  'brass',
  'iron',
  'copper',
  'rubber',
  'enamel',
  'emissive',
])

// Preallocated module-level scratch buffers for zero per-frame GC allocation.
let camVertsScratch = new Float32Array(0)
let worldVertsScratch = new Float32Array(0)
let worldNormsScratch = new Float32Array(0)
const pieceMatScratch = new Float32Array(16)
const clipPolyScratch: [ClipVert, ClipVert, ClipVert, ClipVert] = [
  { cx: 0, cy: 0, cz: 0, wx: 0, wy: 0, wz: 0, nx: 0, ny: 0, nz: 0, u: 0, v: 0 },
  { cx: 0, cy: 0, cz: 0, wx: 0, wy: 0, wz: 0, nx: 0, ny: 0, nz: 0, u: 0, v: 0 },
  { cx: 0, cy: 0, cz: 0, wx: 0, wy: 0, wz: 0, nx: 0, ny: 0, nz: 0, u: 0, v: 0 },
  { cx: 0, cy: 0, cz: 0, wx: 0, wy: 0, wz: 0, nx: 0, ny: 0, nz: 0, u: 0, v: 0 },
]
const triVertScratch: [ClipVert, ClipVert, ClipVert] = [
  { cx: 0, cy: 0, cz: 0, wx: 0, wy: 0, wz: 0, nx: 0, ny: 0, nz: 0, u: 0, v: 0 },
  { cx: 0, cy: 0, cz: 0, wx: 0, wy: 0, wz: 0, nx: 0, ny: 0, nz: 0, u: 0, v: 0 },
  { cx: 0, cy: 0, cz: 0, wx: 0, wy: 0, wz: 0, nx: 0, ny: 0, nz: 0, u: 0, v: 0 },
]
const viewScratch: View3d = {
  eye: [0, 0, 0],
  target: [0, 0, 1],
  width: 1,
  height: 1,
  background: 0x8fd3ff,
}
const matInputScratch: MaterialSampleInput = {
  material: 'concrete',
  tint: 0xb0aba0,
  u: 0,
  v: 0,
  pixelM: 0.01,
  nx: 0,
  ny: 1,
  nz: 0,
  textureScale: 0.5,
  reliefStrength: 1,
  condition: 'weathered',
}
const tanScratch = new Float32Array(6)
const normScratch: [number, number, number] = [0, 1, 0]
const celScratch: [number, number, number] = [1, 1, 1]
const specScratch: [number, number, number] = [0, 0, 0]
const sceneLightScratch: [number, number, number] = [0, 0, 0]
const puddleOutScratch: [number, number, number] = [0, 0, 0]
const glassOutScratch: [number, number, number, number] = [0, 0, 0, 0]
const glassUvBoundsScratch = new Map<number, [number, number, number, number]>()
const activeLightsScratch: ScenePointLight[] = []
const groupBoundsCache = new WeakMap<AnatomyPack, Float32Array>()

interface GroupSortEntry {
  group: AnatomyMeshGroup
  hasMat: boolean
  mat: Float32Array
  wx0: number
  wy0: number
  wz0: number
  wx1: number
  wy1: number
  wz1: number
}

const groupQueueScratch: GroupSortEntry[] = []
let groupOrderScratch = new Int32Array(0)
let groupMinCzScratch = new Float32Array(0)

function ensureGroupQueueSlot(index: number, fallbackGroup: AnatomyMeshGroup): GroupSortEntry {
  if (index >= groupOrderScratch.length) {
    const nextCap = Math.max(index + 1, groupOrderScratch.length * 2, 64)
    const nextOrder = new Int32Array(nextCap)
    const nextCz = new Float32Array(nextCap)
    if (groupOrderScratch.length > 0) {
      nextOrder.set(groupOrderScratch)
      nextCz.set(groupMinCzScratch)
    }
    groupOrderScratch = nextOrder
    groupMinCzScratch = nextCz
    while (groupQueueScratch.length < nextCap) {
      groupQueueScratch.push({
        group: fallbackGroup,
        hasMat: false,
        mat: new Float32Array(16),
        wx0: 0,
        wy0: 0,
        wz0: 0,
        wx1: 0,
        wy1: 0,
        wz1: 0,
      })
    }
  }
  return groupQueueScratch[index]!
}

function getPackGroupBounds(pack: AnatomyPack): Float32Array {
  let bounds = groupBoundsCache.get(pack)
  if (bounds) return bounds
  const { groups, positions } = pack
  bounds = new Float32Array(groups.length * 6)
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi]!
    const off = gi * 6
    if (g.vertCount <= 0) {
      bounds[off] = Infinity
      bounds[off + 1] = Infinity
      bounds[off + 2] = Infinity
      bounds[off + 3] = -Infinity
      bounds[off + 4] = -Infinity
      bounds[off + 5] = -Infinity
      continue
    }
    let minX = Infinity
    let minY = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let maxZ = -Infinity
    const vEnd = g.vertOffset + g.vertCount
    for (let v = g.vertOffset; v < vEnd; v++) {
      const i3 = v * 3
      const x = positions[i3]!
      const y = positions[i3 + 1]!
      const z = positions[i3 + 2]!
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
    }
    bounds[off] = minX
    bounds[off + 1] = minY
    bounds[off + 2] = minZ
    bounds[off + 3] = maxX
    bounds[off + 4] = maxY
    bounds[off + 5] = maxZ
  }
  groupBoundsCache.set(pack, bounds)
  return bounds
}

/** Zero-GC stable front-to-back sort on `order[left..right]` by `minCz`, breaking exact ties by insertion index. */
function sortGroupsFrontToBack(order: Int32Array, minCz: Float32Array, left: number, right: number): void {
  while (right - left > 16) {
    const mid = (left + right) >> 1
    let a = order[left]!
    let b = order[mid]!
    let c = order[right]!
    const ca = minCz[a]!, cb = minCz[b]!, cc = minCz[c]!
    if (ca > cb || (ca === cb && a > b)) {
      order[left] = b; order[mid] = a
      const t = a; a = b; b = t
    }
    if (minCz[a]! > cc || (minCz[a]! === cc && a > c)) {
      order[left] = c; order[right] = a
      const t = a; a = c; c = t
    }
    if (minCz[b]! > minCz[c]! || (minCz[b]! === minCz[c]! && b > c)) {
      order[mid] = c; order[right] = b
    }
    const pivotIdx = order[mid]!
    const pivotCz = minCz[pivotIdx]!
    let i = left
    let j = right
    while (i <= j) {
      while (true) {
        const oi = order[i]!
        const d = minCz[oi]! - pivotCz
        if (d < 0 || (d === 0 && oi < pivotIdx)) i++
        else break
      }
      while (true) {
        const oj = order[j]!
        const d = minCz[oj]! - pivotCz
        if (d > 0 || (d === 0 && oj > pivotIdx)) j--
        else break
      }
      if (i <= j) {
        const tmp = order[i]!
        order[i] = order[j]!
        order[j] = tmp
        i++
        j--
      }
    }
    if (j - left < right - i) {
      if (left < j) sortGroupsFrontToBack(order, minCz, left, j)
      left = i
    } else {
      if (i < right) sortGroupsFrontToBack(order, minCz, i, right)
      right = j
    }
  }
  for (let i = left + 1; i <= right; i++) {
    const keyIdx = order[i]!
    const keyCz = minCz[keyIdx]!
    let j = i - 1
    while (j >= left) {
      const oj = order[j]!
      const d = minCz[oj]! - keyCz
      if (d > 0 || (d === 0 && oj > keyIdx)) {
        order[j + 1] = oj
        j--
      } else {
        break
      }
    }
    order[j + 1] = keyIdx
  }
}

/** Populate `out` without allocation using only active point lights whose sphere overlaps the group's world AABB. */
function cullGroupLights(
  sceneLights: readonly ScenePointLight[] | undefined,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  filterRole: boolean,
  isInside: boolean,
  out: ScenePointLight[],
): void {
  out.length = 0
  if (!sceneLights || sceneLights.length === 0) return
  for (let i = 0; i < sceneLights.length; i++) {
    const l = sceneLights[i]!
    if (l.intensity <= 0.02) continue
    if (filterRole) {
      if (l.role === 'outside' && isInside) continue
      if (l.role === 'inside' && !isInside) continue
    }
    const r = l.radius
    if (
      l.x + r < minX ||
      l.x - r > maxX ||
      l.y + r < minY ||
      l.y - r > maxY ||
      l.z + r < minZ ||
      l.z - r > maxZ
    ) {
      continue
    }
    out.push(l)
  }
}

// Crisp embedded pixel font: 5x7 ASCII + accented uppercase + 7x7 CJK glyphs ('洗', '衣').
const FONT_GLYPHS: Record<string, GlyphDef> = {
  ' ': { w: 3, rows: [0, 0, 0, 0, 0, 0, 0] },
  A: { w: 5, rows: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001] },
  B: { w: 5, rows: [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110] },
  C: { w: 5, rows: [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110] },
  D: { w: 5, rows: [0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110] },
  E: { w: 5, rows: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111] },
  F: { w: 5, rows: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000] },
  G: { w: 5, rows: [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01110] },
  H: { w: 5, rows: [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001] },
  I: { w: 5, rows: [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110] },
  J: { w: 5, rows: [0b00111, 0b00010, 0b00010, 0b00010, 0b10010, 0b10010, 0b01100] },
  K: { w: 5, rows: [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001] },
  L: { w: 5, rows: [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111] },
  M: { w: 5, rows: [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001] },
  N: { w: 5, rows: [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001] },
  O: { w: 5, rows: [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110] },
  P: { w: 5, rows: [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000] },
  Q: { w: 5, rows: [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101] },
  R: { w: 5, rows: [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001] },
  S: { w: 5, rows: [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110] },
  T: { w: 5, rows: [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100] },
  U: { w: 5, rows: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110] },
  V: { w: 5, rows: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100] },
  W: { w: 5, rows: [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001] },
  X: { w: 5, rows: [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001] },
  Y: { w: 5, rows: [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100] },
  Z: { w: 5, rows: [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111] },
  '0': { w: 5, rows: [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110] },
  '1': { w: 5, rows: [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110] },
  '2': { w: 5, rows: [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111] },
  '3': { w: 5, rows: [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110] },
  '4': { w: 5, rows: [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010] },
  '5': { w: 5, rows: [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110] },
  '6': { w: 5, rows: [0b01110, 0b10000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110] },
  '7': { w: 5, rows: [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000] },
  '8': { w: 5, rows: [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110] },
  '9': { w: 5, rows: [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b01110] },
  '-': { w: 5, rows: [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000] },
  '–': { w: 5, rows: [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000] },
  '—': { w: 5, rows: [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000] },
  '+': { w: 5, rows: [0b00000, 0b00100, 0b00100, 0b11111, 0b00100, 0b00100, 0b00000] },
  '.': { w: 5, rows: [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b01100, 0b01100] },
  ',': { w: 5, rows: [0b00000, 0b00000, 0b00000, 0b00000, 0b00110, 0b00110, 0b01100] },
  ':': { w: 5, rows: [0b00000, 0b01100, 0b01100, 0b00000, 0b01100, 0b01100, 0b00000] },
  ';': { w: 5, rows: [0b00000, 0b01100, 0b01100, 0b00000, 0b00110, 0b00110, 0b01100] },
  '!': { w: 5, rows: [0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00000, 0b00100] },
  '?': { w: 5, rows: [0b01110, 0b10001, 0b00001, 0b00110, 0b00100, 0b00000, 0b00100] },
  '&': { w: 5, rows: [0b01100, 0b10010, 0b10100, 0b01000, 0b10101, 0b10010, 0b01101] },
  '/': { w: 5, rows: [0b00001, 0b00010, 0b00010, 0b00100, 0b01000, 0b01000, 0b10000] },
  "'": { w: 5, rows: [0b00100, 0b00100, 0b01000, 0b00000, 0b00000, 0b00000, 0b00000] },
  '"': { w: 5, rows: [0b01010, 0b01010, 0b01010, 0b00000, 0b00000, 0b00000, 0b00000] },
  '(': { w: 5, rows: [0b00010, 0b00100, 0b01000, 0b01000, 0b01000, 0b00100, 0b00010] },
  ')': { w: 5, rows: [0b01000, 0b00100, 0b00010, 0b00010, 0b00010, 0b00100, 0b01000] },
  $: { w: 5, rows: [0b00100, 0b01111, 0b10100, 0b01110, 0b00101, 0b11110, 0b00100] },
  '%': { w: 5, rows: [0b11001, 0b11010, 0b00010, 0b00100, 0b01000, 0b01011, 0b10011] },
  '·': { w: 5, rows: [0b00000, 0b00000, 0b00100, 0b01110, 0b00100, 0b00000, 0b00000] },
  '•': { w: 5, rows: [0b00000, 0b00000, 0b00100, 0b01110, 0b00100, 0b00000, 0b00000] },
  '=': { w: 5, rows: [0b00000, 0b00000, 0b11111, 0b00000, 0b11111, 0b00000, 0b00000] },
  '*': { w: 5, rows: [0b00000, 0b10101, 0b01110, 0b11111, 0b01110, 0b10101, 0b00000] },
  '#': { w: 5, rows: [0b01010, 0b01010, 0b11111, 0b01010, 0b11111, 0b01010, 0b01010] },
  _: { w: 5, rows: [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b11111] },
  Á: { w: 5, rows: [0b00110, 0b00000, 0b01110, 0b10001, 0b11111, 0b10001, 0b10001] },
  É: { w: 5, rows: [0b00110, 0b00000, 0b11111, 0b10000, 0b11110, 0b10000, 0b11111] },
  Í: { w: 5, rows: [0b00110, 0b00000, 0b01110, 0b00100, 0b00100, 0b00100, 0b01110] },
  Ó: { w: 5, rows: [0b00110, 0b00000, 0b01110, 0b10001, 0b10001, 0b10001, 0b01110] },
  Ú: { w: 5, rows: [0b00110, 0b00000, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110] },
  Ñ: { w: 5, rows: [0b01110, 0b00000, 0b10001, 0b11001, 0b10101, 0b10011, 0b10001] },
  洗: { w: 7, rows: [0b1001010, 0b0001111, 0b1000010, 0b0011111, 0b0101010, 0b1001010, 0b0010011] },
  衣: { w: 7, rows: [0b0001000, 0b1111111, 0b0001001, 0b0011010, 0b0110100, 0b1011010, 0b0010001] },
}

const labelBitmapCache = new Map<string, LabelBitmap>()

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
const clampByte = (x: number): number => (x <= 0 ? 0 : x >= 255 ? 255 : Math.round(x))
const smooth01 = (x: number): number => x * x * (3 - 2 * x)
const bandLimit = (pixelM: number, period: number): number => smooth01(clamp01(1.6 - (3.2 * pixelM) / period))

function hash2(i: number, j: number): number {
  let n = Math.imul(i, 1597334677) ^ Math.imul(j, 3812015801)
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d)
  return (n ^ (n >>> 15)) / 2147483648
}

function noise2(x: number, y: number): number {
  const i = Math.floor(x)
  const j = Math.floor(y)
  const u = smooth01(x - i)
  const v = smooth01(y - j)
  return (
    (hash2(i, j) * (1 - u) + hash2(i + 1, j) * u) * (1 - v) +
    (hash2(i, j + 1) * (1 - u) + hash2(i + 1, j + 1) * u) * v
  )
}

/** Build or retrieve a cached crisp 1-bit pixel mask for multi-line centered signage text. */
export function getLabelBitmap(rawText: string): LabelBitmap {
  const cached = labelBitmapCache.get(rawText)
  if (cached) return cached

  const lines = rawText.normalize('NFC').toUpperCase().split('\n')
  const lineGlyphs: GlyphDef[][] = []
  const lineWidths: number[] = []
  const charGap = 1
  const lineGap = 2
  const glyphH = 7

  let maxLineW = 1
  for (const line of lines) {
    const glyphs: GlyphDef[] = []
    let w = 0
    for (const ch of line) {
      const g = FONT_GLYPHS[ch] ?? FONT_GLYPHS[' ']!
      if (glyphs.length > 0) w += charGap
      glyphs.push(g)
      w += g.w
    }
    lineGlyphs.push(glyphs)
    lineWidths.push(w)
    if (w > maxLineW) maxLineW = w
  }

  const totalTextH = lines.length * glyphH + Math.max(0, lines.length - 1) * lineGap
  const padX = Math.max(2, Math.round(maxLineW * 0.06))
  const padY = Math.max(1, Math.round(totalTextH * 0.14))
  const w = maxLineW + padX * 2
  const h = totalTextH + padY * 2
  const mask = new Uint8Array(w * h)

  for (let li = 0; li < lineGlyphs.length; li++) {
    const glyphs = lineGlyphs[li]!
    const lw = lineWidths[li]!
    let cursorX = Math.floor((w - lw) * 0.5)
    const baseY = padY + li * (glyphH + lineGap)
    for (const g of glyphs) {
      for (let row = 0; row < glyphH; row++) {
        const bits = g.rows[row]!
        const py = baseY + row
        if (py < 0 || py >= h) continue
        const rowOff = py * w
        for (let col = 0; col < g.w; col++) {
          if ((bits >> (g.w - 1 - col)) & 1) {
            const px = cursorX + col
            if (px >= 0 && px < w) mask[rowOff + px] = 1
          }
        }
      }
      cursorX += g.w + charGap
    }
  }

  const bmp: LabelBitmap = { w, h, mask }
  if (labelBitmapCache.size < 256) {
    labelBitmapCache.set(rawText, bmp)
  }
  return bmp
}

function ensureVertexScratch(vertCount: number): void {
  const needed = vertCount * 3
  if (camVertsScratch.length < needed) {
    const alloc = Math.max(needed, camVertsScratch.length * 2, 1024 * 3)
    camVertsScratch = new Float32Array(alloc)
    worldVertsScratch = new Float32Array(alloc)
    worldNormsScratch = new Float32Array(alloc)
  }
}

function resolvePieceEntry(
  pieceId: string,
  pieceOffsets?: PieceOffsets,
  world?: { transform(id: string): ArrayLike<number> | null },
): PieceOffsetValue | undefined {
  if (pieceOffsets !== undefined) {
    if (typeof pieceOffsets === 'function') {
      const v = pieceOffsets(pieceId)
      if (v !== undefined) return v
    } else if (pieceOffsets instanceof Map) {
      if (pieceOffsets.has(pieceId)) return pieceOffsets.get(pieceId)
    } else if (Object.hasOwn(pieceOffsets, pieceId)) {
      return (pieceOffsets as Readonly<Record<string, PieceOffsetValue>>)[pieceId]
    }
  }
  return world?.transform(pieceId)
}

/** Populate `pieceMatScratch` with a column-major 4x4 transform, or return `null` if removed. */
function buildPieceMatrix(pieceId: string, val: PieceOffsetValue, time = 0): Float32Array | null {
  if (val === null) return null
  if ('length' in val && typeof val.length === 'number') {
    if (val.length >= 16) {
      for (let i = 0; i < 16; i++) pieceMatScratch[i] = val[i]!
      return pieceMatScratch
    }
    const dx = val[0] ?? 0
    const dy = val[1] ?? 0
    const dz = val[2] ?? 0
    pieceMatScratch.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, dx, dy, dz, 1])
    return pieceMatScratch
  }

  const spec = val as PieceTransformSpec
  if (spec.removed) return null
  if (spec.matrix && spec.matrix.length >= 16) {
    for (let i = 0; i < 16; i++) pieceMatScratch[i] = spec.matrix[i]!
    return pieceMatScratch
  }

  const axis = spec.axis ?? 'z'
  const angle = spec.angle ?? spec.spin ?? (spec.spinRate !== undefined ? spec.spinRate * time : 0)
  const rx = spec.rotX ?? (axis === 'x' ? angle : 0)
  const ry = spec.rotY ?? (axis === 'y' ? angle : 0)
  const rz = spec.rotZ ?? (axis === 'z' ? angle : 0)

  const cx = Math.cos(rx), sx = Math.sin(rx)
  const cy = Math.cos(ry), sy = Math.sin(ry)
  const cz = Math.cos(rz), sz = Math.sin(rz)

  // R = Rz * Ry * Rx (column-major)
  const m00 = cy * cz
  const m10 = cy * sz
  const m20 = -sy
  const m01 = cz * sx * sy - cx * sz
  const m11 = cx * cz + sx * sy * sz
  const m21 = cy * sx
  const m02 = cx * cz * sy + sx * sz
  const m12 = -cz * sx + cx * sy * sz
  const m22 = cx * cy

  const piv = spec.pivot ?? (pieceId === 'washer' ? DEFAULT_WASHER_PIVOT : ZERO_PIVOT)
  const px = piv[0], py = piv[1], pz = piv[2]
  const tx = (spec.dx ?? 0) + px - (m00 * px + m01 * py + m02 * pz)
  const ty = (spec.dy ?? 0) + py - (m10 * px + m11 * py + m12 * pz)
  const tz = (spec.dz ?? 0) + pz - (m20 * px + m21 * py + m22 * pz)

  pieceMatScratch[0] = m00; pieceMatScratch[1] = m10; pieceMatScratch[2] = m20; pieceMatScratch[3] = 0
  pieceMatScratch[4] = m01; pieceMatScratch[5] = m11; pieceMatScratch[6] = m21; pieceMatScratch[7] = 0
  pieceMatScratch[8] = m02; pieceMatScratch[9] = m12; pieceMatScratch[10] = m22; pieceMatScratch[11] = 0
  pieceMatScratch[12] = tx; pieceMatScratch[13] = ty; pieceMatScratch[14] = tz; pieceMatScratch[15] = 1
  return pieceMatScratch
}

function matchesVisibilityFilter(group: AnatomyMeshGroup, filter?: SectorVisibilityFilter): boolean {
  if (!filter) return true
  if (typeof filter === 'function') return filter(group)
  if (filter instanceof Set) return filter.has(group.sector)
  if (Array.isArray(filter)) return filter.includes(group.sector)
  if (filter instanceof Map) return filter.get(group.sector) !== false
  if (Object.hasOwn(filter, group.sector)) return Boolean((filter as Record<string, boolean>)[group.sector])
  return false
}

function weatherRoleOf(group: AnatomyMeshGroup): 'track' | 'outside' | 'inside' | 'shop' | 'other' {
  if (group.sector === 'rail') return 'track'
  if (OUTSIDE_SECTORS.has(group.sector)) return 'outside'
  if (INSIDE_SECTORS.has(group.sector) || group.sector.startsWith('stair')) {
    return group.label !== undefined || group.finish === 'canvas' ? 'shop' : 'inside'
  }
  return group.role === 'inside' ? 'inside' : 'outside'
}

/** Shade mechanical/craft `SolidFinish` (`chrome`, `brass`, `iron`, `copper`, `rubber`, `enamel`, `emissive`). */
function shadeMechanical(
  finish: SolidFinish,
  tint: number,
  emissive: number,
  nx: number,
  ny: number,
  nz: number,
  wx: number,
  wy: number,
  wz: number,
  pixelM: number,
  vx: number,
  vy: number,
  vz: number,
  lx: number,
  ly: number,
  lz: number,
  ambient: number,
  keyGain: number,
  inside: boolean,
  dusk: boolean,
  ao: number,
  sunVis: number,
  ptStrength: number,
  ptWarm: number,
  ptCool: number,
  slR: number,
  slG: number,
  slB: number,
  bgR: number,
  bgG: number,
  bgB: number,
): [number, number, number] {
  const tr = (tint >> 16) & 255
  const tg = (tint >> 8) & 255
  const tb = tint & 255
  const ndotv = Math.max(0, nx * vx + ny * vy + nz * vz)

  if (finish === 'emissive') {
    const boost = Math.max(0.75, emissive) * (dusk ? 1.2 : 0.95)
    const core = 0.88 + 0.14 * ndotv
    const hot = ndotv > 0.72 ? (ndotv - 0.72) * 85 : 0
    return [
      Math.min(255, tr * boost * core + hot + slR * 0.2 + ptWarm * 0.25),
      Math.min(255, tg * boost * core + hot + slG * 0.2 + ptWarm * 0.18 + ptCool * 0.2),
      Math.min(255, tb * boost * core + hot + slB * 0.2 + ptCool * 0.25),
    ]
  }

  const ndotl = nx * lx + ny * ly + nz * lz
  let hx = lx + vx, hy = ly + vy, hz = lz + vz
  const hLen = Math.hypot(hx, hy, hz) || 1
  hx /= hLen; hy /= hLen; hz /= hLen
  const ndoth = Math.max(0, nx * hx + ny * hy + nz * hz)
  const fresnel = Math.pow(1 - ndotv, 3)

  const zAbs = Math.abs(nz)
  const softH = clamp01(-0.272 * nx + 0.385 * ny + 0.882 * zAbs)
  const softH4 = softH * softH * softH * softH
  const softH32 = softH4 * softH4 * softH4 * softH4 * softH4 * softH4 * softH4 * softH4
  const side = clamp01(0.89 * nx + 0.18 * ny + 0.417 * zAbs)
  const side4 = side * side * side * side
  const side8 = side4 * side4

  celLightingOut(nx, ny, nz, lx, ly, lz, ambient, keyGain, inside, celScratch, sunVis)
  const mul = ao * ptStrength
  const fillVis = (dusk ? 0.45 : 1) * mul
  const em = emissive * (dusk ? 1.05 : 0.42)
  const sunSpecGate = ndotl > 0 ? sunVis : 0.12

  // Dominant-axis world-space planar coords so micro-grain avoids stretching on X/Y/Z faces
  const ax = Math.abs(nx)
  const ay = Math.abs(ny)
  let mu: number
  let mv: number
  if (ay >= ax && ay >= zAbs) {
    mu = wx
    mv = wz
  } else if (ax >= zAbs) {
    mu = wz
    mv = wy
  } else {
    mu = wx
    mv = wy
  }

  // Reflection vector Y component for sky vs ground horizon bounce
  const reflY = 2 * (nx * vx + ny * vy + nz * vz) * ny - vy
  const skyMix = clamp01(reflY * 1.4 + 0.35)
  const envR = bgR * skyMix + 74 * (1 - skyMix)
  const envG = bgG * skyMix + 70 * (1 - skyMix)
  const envB = bgB * skyMix + 78 * (1 - skyMix)

  let diffR = tr * Math.max(em, celScratch[0] * mul)
  let diffG = tg * Math.max(em, celScratch[1] * mul)
  let diffB = tb * Math.max(em, celScratch[2] * mul)
  let specR = 0, specG = 0, specB = 0

  if (finish === 'chrome') {
    const brushFade = bandLimit(pixelM, 0.014)
    const brush =
      brushFade > 0.005
        ? (noise2(mu * 16 + 2.3, mv * 175 - 1.1) * 0.65 + noise2(mu * 32 - 4.7, mv * 310 + 6.9) * 0.35) * brushFade
        : 0
    const envWt = 0.45
    const brushDiff = 1 + brush * 0.055
    diffR = (diffR * 0.52 + envR * (tr / 255) * envWt * mul) * brushDiff
    diffG = (diffG * 0.52 + envG * (tg / 255) * envWt * mul) * brushDiff
    diffB = (diffB * 0.52 + envB * (tb / 255) * envWt * mul) * brushDiff
    const s =
      (Math.pow(ndoth, 64) * 215 * (ndotl > -0.1 ? (0.2 + 0.8 * sunVis) : 0.2) * mul + fresnel * 96 * mul) *
      (1 + brush * 0.14)
    const catchLight = (32 * softH32 + 18 * side8) * fillVis * (1 + brush * 0.1)
    specR = s + catchLight * 0.96
    specG = s + catchLight * 0.99
    specB = s * 1.03 + catchLight * 1.06
  } else if (finish === 'brass') {
    const envWt = 0.26
    diffR = diffR * 0.60 + envR * (tr / 255) * envWt * mul
    diffG = diffG * 0.60 + envG * (tg / 255) * envWt * mul
    diffB = diffB * 0.60 + envB * (tb / 255) * envWt * mul
    const s = Math.pow(ndoth, 38) * 0.92 * (ndotl > 0 ? sunVis : 0.15) * mul + fresnel * 0.28 * mul + (0.24 * softH32 + 0.12 * side8) * fillVis
    specR = s * Math.min(255, tr * 0.55 + 140)
    specG = s * Math.min(255, tg * 0.55 + 128)
    specB = s * Math.min(255, tb * 0.4 + 82)
  } else if (finish === 'copper') {
    const envWt = 0.24
    diffR = diffR * 0.62 + envR * (tr / 255) * envWt * mul
    diffG = diffG * 0.62 + envG * (tg / 255) * envWt * mul
    diffB = diffB * 0.62 + envB * (tb / 255) * envWt * mul
    const s = Math.pow(ndoth, 32) * 0.88 * (ndotl > 0 ? sunVis : 0.15) * mul + fresnel * 0.24 * mul + (0.22 * softH32 + 0.11 * side8) * fillVis
    specR = s * Math.min(255, tr * 0.6 + 124)
    specG = s * Math.min(255, tg * 0.55 + 98)
    specB = s * Math.min(255, tb * 0.5 + 78)
  } else if (finish === 'iron') {
    const f1 = bandLimit(pixelM, 0.04)
    const f2 = bandLimit(pixelM, 0.018)
    const grain =
      (f1 > 0.005 ? noise2(mu * 48 + 1.9, mv * 48 - 3.7) * 0.65 * f1 : 0) +
      (f2 > 0.005 ? noise2(mu * 110 + 5.7, mv * 110 - 3.1) * 0.35 * f2 : 0)
    const gDiff = 1 + grain * 0.055
    diffR *= gDiff
    diffG *= gDiff
    diffB *= gDiff
    const s =
      (Math.pow(ndoth, 22) * 105 * sunSpecGate * mul + fresnel * 42 * mul + (22 * softH32 + 16 * side8) * fillVis) *
      (1 + grain * 0.16)
    specR = s * 0.92; specG = s * 0.96; specB = s * 1.05
  } else if (finish === 'rubber') {
    const wrap = 0.86 + 0.14 * (ndotl * 0.5 + 0.5)
    diffR *= wrap; diffG *= wrap; diffB *= wrap
    const s = Math.pow(ndoth, 6) * 18 * Math.max(0, ndotl) * sunVis * mul + fresnel * 24 * mul
    specR = s * 0.90; specG = s * 0.94; specB = s * 1.02
  } else {
    // 'enamel': glossy baked finish with subtle clearcoat orange-peel while keeping bright white/cream enamel clean
    const peelFade = bandLimit(pixelM, 0.045)
    const brightClean = tr + tg + tb > 580 ? 0.35 : 1.0
    const peel = peelFade > 0.005 ? noise2(mu * 26 - 1.4, mv * 26 + 3.8) * peelFade * brightClean : 0
    const s =
      (Math.pow(ndoth, 52) * 155 * sunSpecGate * mul + fresnel * 56 * mul + (30 * softH32 + 16 * side8) * fillVis) *
      (1 + peel * 0.09)
    specR = s * 1.0; specG = s * 0.99; specB = s * 0.98
  }

  return [
    Math.min(255, diffR + specR + slR + ptWarm + ptCool * 0.58),
    Math.min(255, diffG + specG + slG + ptWarm * 0.70 + ptCool * 0.86),
    Math.min(255, diffB + specB + slB + ptWarm * 0.23 + ptCool),
  ]
}

function copyClipVert(dst: ClipVert, src: ClipVert): void {
  dst.cx = src.cx; dst.cy = src.cy; dst.cz = src.cz
  dst.wx = src.wx; dst.wy = src.wy; dst.wz = src.wz
  dst.nx = src.nx; dst.ny = src.ny; dst.nz = src.nz
  dst.u = src.u; dst.v = src.v
}

function lerpClipVert(dst: ClipVert, a: ClipVert, b: ClipVert, t: number, zNear: number): void {
  dst.cx = a.cx + (b.cx - a.cx) * t
  dst.cy = a.cy + (b.cy - a.cy) * t
  dst.cz = zNear
  dst.wx = a.wx + (b.wx - a.wx) * t
  dst.wy = a.wy + (b.wy - a.wy) * t
  dst.wz = a.wz + (b.wz - a.wz) * t
  dst.nx = a.nx + (b.nx - a.nx) * t
  dst.ny = a.ny + (b.ny - a.ny) * t
  dst.nz = a.nz + (b.nz - a.nz) * t
  dst.u = a.u + (b.u - a.u) * t
  dst.v = a.v + (b.v - a.v) * t
}

/** Clip a 3-vertex triangle against `cz >= zNear` into `clipPolyScratch`, returning vertex count (0, 3, or 4). */
function clipTriNear(tri: readonly [ClipVert, ClipVert, ClipVert], zNear: number): number {
  let outCount = 0
  for (let i = 0; i < 3; i++) {
    const a = tri[i]!
    const b = tri[(i + 1) % 3]!
    const aIn = a.cz >= zNear
    const bIn = b.cz >= zNear
    if (aIn) {
      copyClipVert(clipPolyScratch[outCount++]!, a)
    }
    if (aIn !== bIn) {
      const denom = b.cz - a.cz
      const t = denom === 0 ? 0 : (zNear - a.cz) / denom
      lerpClipVert(clipPolyScratch[outCount++]!, a, b, t, zNear)
    }
  }
  return outCount
}

/**
 * Rasterize all visible solid triangle groups in `pack` into `(data/rgb, depth, owner)`.
 * Supports both perspective and orthographic cameras, live `pieceOffsets` transforms,
 * opaque `owner >= 2000` seam tagging, translucent depth-tested alpha blending,
 * ImageGen/procedural architectural finishes, Blinn-Phong/cel mechanical shaders,
 * and crisp nearest-pixel multi-line signage labels.
 */
export function renderAnatomySolids(pack: AnatomyPack, opts: AnatomyRenderOptions): void {
  const debugMode = opts.debugMode ?? 'hybrid'
  if (debugMode === 'splats') return
  if (pack.groups.length === 0 || pack.indices.length === 0) return

  const cam = opts.view ?? opts.cam
  if (!cam) throw new Error('renderAnatomySolids requires opts.view or opts.cam')

  const w = opts.w ?? cam.width ?? 0
  const h = opts.h ?? cam.height ?? 0
  const size = w * h
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    throw new Error(`Invalid raster dimensions ${w}x${h}`)
  }

  const { depth, owner } = opts
  if (depth.length < size) {
    throw new Error(`depth buffer length ${depth.length} < ${size}`)
  }
  if (owner && owner.length < size) {
    throw new Error(`owner buffer length ${owner.length} < ${size}`)
  }

  let pixBytes: Uint8ClampedArray | null = null
  const rgbOut = opts.rgb
  if (opts.data) {
    if (opts.data.length < size * 4) {
      throw new Error(`data buffer length ${opts.data.length} < ${size * 4}`)
    }
    pixBytes = opts.data
  } else if (rgbOut) {
    if (rgbOut.length < size) {
      throw new Error(`rgb buffer length ${rgbOut.length} < ${size}`)
    }
    if (IS_LITTLE_ENDIAN) {
      pixBytes = new Uint8ClampedArray(rgbOut.buffer, rgbOut.byteOffset, size * 4)
    }
  } else {
    throw new Error('renderAnatomySolids requires opts.data or opts.rgb')
  }

  const sky = opts.sky
  const lighting = opts.lighting
  const bg = lighting?.background ?? sky?.view.background ?? cam.background ?? 0x8fd3ff
  viewScratch.eye = cam.eye as number[]
  viewScratch.target = cam.target as number[]
  viewScratch.width = w
  viewScratch.height = h
  viewScratch.background = bg
  viewScratch.fov = cam.fov
  viewScratch.orthographicHeight = cam.orthographicHeight
  const basis = buildCameraBasis(viewScratch)

  const { ortho, f, eye, fx, fy, fz, rx, rz, ux, uy, uz } = basis
  const ex = eye[0]!
  const ey = eye[1]!
  const ez = eye[2]!
  const hw = w * 0.5
  const hh = h * 0.5

  const rawLight = lighting?.light ?? sky?.view.light ?? cam.light ?? [-0.4, 0.65, -0.63]
  const lLen = Math.hypot(rawLight[0]!, rawLight[1]!, rawLight[2]!) || 1
  const lx = rawLight[0]! / lLen
  const ly = rawLight[1]! / lLen
  const lz = rawLight[2]! / lLen
  const ambient = lighting?.ambient ?? sky?.view.ambient ?? cam.ambient ?? 0.58
  const keyGain = lighting?.keyGain ?? sky?.keyGain ?? 1.35
  const haze = opts.haze ?? opts.fog ?? lighting?.haze ?? sky?.view.haze ?? cam.haze ?? 0
  const wet = lighting?.wet ?? sky?.wet ?? false
  const dusk = lighting?.dusk ?? sky?.dusk ?? false
  const pointTermFn = lighting?.pointTerm ?? sky?.pointTerm

  const bgR = (bg >> 16) & 255
  const bgG = (bg >> 8) & 255
  const bgB = bg & 255

  const materials = opts.materials ?? opts.profile?.materials
  const texScale = opts.textureScale ?? opts.profile?.textureScale ?? 0.5
  const relief = opts.reliefStrength ?? opts.profile?.reliefStrength ?? 1.0
  const maxLayer = opts.cutawayLayer ?? 99
  const hideCeilings = opts.hideCeilings ?? false
  const pass = opts.pass ?? opts.alphaMode ?? 'all'
  const filter = opts.visibleSectors ?? opts.sectorMask
  const applyAo = debugMode === 'hybrid' || debugMode === 'surfaces'
  const shadowMap = opts.shadowMap
  const sceneLights = opts.sceneLights
  const hasSceneLights = Boolean(sceneLights && sceneLights.length > 0)
  const occlusion = opts.occlusion

  const time = opts.time ?? 0
  let canopyIntact = opts.canopyIntact
  if (canopyIntact === undefined) {
    const canEntry = resolvePieceEntry('canopy', opts.pieceOffsets, opts.world)
    if (canEntry === undefined) {
      canopyIntact = true
    } else if (canEntry === null) {
      canopyIntact = false
    } else {
      const canMat = buildPieceMatrix('canopy', canEntry, time)
      canopyIntact = Boolean(canMat && canMat[13]! > -0.5)
    }
  }

  const { positions, normals, uvs, partIds, indices, groups } = pack
  const clipThresh = ortho ? 0.03 : Z_NEAR

  function writePixelOpaque(q: number, z: number, partId: number, r: number, g: number, b: number): void {
    depth[q] = z
    if (owner) owner[q] = 2000 + (partId & 0x7fff)
    const cr = clampByte(r)
    const cg = clampByte(g)
    const cb = clampByte(b)
    if (pixBytes) {
      const d = q * 4
      pixBytes[d] = cr
      pixBytes[d + 1] = cg
      pixBytes[d + 2] = cb
      pixBytes[d + 3] = 255
    } else if (rgbOut) {
      rgbOut[q] = IS_LITTLE_ENDIAN
        ? (0xff000000 | (cb << 16) | (cg << 8) | cr) >>> 0
        : (((cr << 24) | (cg << 16) | (cb << 8) | 0xff) >>> 0)
    }
  }

  function writePixelBlend(q: number, alpha: number, r: number, g: number, b: number): void {
    const a = clamp01(alpha)
    const invA = 1 - a
    if (pixBytes) {
      const d = q * 4
      pixBytes[d] = clampByte(pixBytes[d]! * invA + r * a)
      pixBytes[d + 1] = clampByte(pixBytes[d + 1]! * invA + g * a)
      pixBytes[d + 2] = clampByte(pixBytes[d + 2]! * invA + b * a)
    } else if (rgbOut) {
      const prev = rgbOut[q]!
      const pr = IS_LITTLE_ENDIAN ? prev & 255 : (prev >>> 24) & 255
      const pg = IS_LITTLE_ENDIAN ? (prev >> 8) & 255 : (prev >>> 16) & 255
      const pb = IS_LITTLE_ENDIAN ? (prev >> 16) & 255 : (prev >>> 8) & 255
      const nr = clampByte(pr * invA + r * a)
      const ng = clampByte(pg * invA + g * a)
      const nb = clampByte(pb * invA + b * a)
      rgbOut[q] = IS_LITTLE_ENDIAN
        ? (0xff000000 | (nb << 16) | (ng << 8) | nr) >>> 0
        : (((nr << 24) | (ng << 16) | (nb << 8) | 0xff) >>> 0)
    }
  }

  function renderGroup(
    group: AnatomyMeshGroup,
    translucent: boolean,
    mat4: Float32Array | null,
    activeLights: readonly ScenePointLight[],
  ): void {
    const isTranslucent = group.opacity < 0.99
    const hasActiveLights = activeLights.length > 0
    const vOff = group.vertOffset
    const vCount = group.vertCount
    ensureVertexScratch(vCount)

    if (mat4) {
      const m0 = mat4[0]!, m1 = mat4[1]!, m2 = mat4[2]!
      const m4 = mat4[4]!, m5 = mat4[5]!, m6 = mat4[6]!
      const m8 = mat4[8]!, m9 = mat4[9]!, m10 = mat4[10]!
      const m12 = mat4[12]!, m13 = mat4[13]!, m14 = mat4[14]!
      for (let i = 0; i < vCount; i++) {
        const s3 = (vOff + i) * 3
        const d3 = i * 3
        const px = positions[s3]!, py = positions[s3 + 1]!, pz = positions[s3 + 2]!
        const wx = m0 * px + m4 * py + m8 * pz + m12
        const wy = m1 * px + m5 * py + m9 * pz + m13
        const wz = m2 * px + m6 * py + m10 * pz + m14
        worldVertsScratch[d3] = wx
        worldVertsScratch[d3 + 1] = wy
        worldVertsScratch[d3 + 2] = wz

        const dx = wx - ex, dy = wy - ey, dz = wz - ez
        camVertsScratch[d3] = dx * rx + dz * rz
        camVertsScratch[d3 + 1] = dx * ux + dy * uy + dz * uz
        camVertsScratch[d3 + 2] = dx * fx + dy * fy + dz * fz

        const nx = normals[s3]!, ny = normals[s3 + 1]!, nz = normals[s3 + 2]!
        const tnx = m0 * nx + m4 * ny + m8 * nz
        const tny = m1 * nx + m5 * ny + m9 * nz
        const tnz = m2 * nx + m6 * ny + m10 * nz
        const nLen = Math.hypot(tnx, tny, tnz) || 1
        worldNormsScratch[d3] = tnx / nLen
        worldNormsScratch[d3 + 1] = tny / nLen
        worldNormsScratch[d3 + 2] = tnz / nLen
      }
    } else {
      for (let i = 0; i < vCount; i++) {
        const s3 = (vOff + i) * 3
        const d3 = i * 3
        const wx = positions[s3]!, wy = positions[s3 + 1]!, wz = positions[s3 + 2]!
        worldVertsScratch[d3] = wx
        worldVertsScratch[d3 + 1] = wy
        worldVertsScratch[d3 + 2] = wz

        const dx = wx - ex, dy = wy - ey, dz = wz - ez
        camVertsScratch[d3] = dx * rx + dz * rz
        camVertsScratch[d3 + 1] = dx * ux + dy * uy + dz * uz
        camVertsScratch[d3 + 2] = dx * fx + dy * fy + dz * fz

        worldNormsScratch[d3] = normals[s3]!
        worldNormsScratch[d3 + 1] = normals[s3 + 1]!
        worldNormsScratch[d3 + 2] = normals[s3 + 2]!
      }
    }

    const finish = group.finish
    const tint = group.tint
    const tr = (tint >> 16) & 255
    const tg = (tint >> 8) & 255
    const tb = tint & 255
    const isMech = MECHANICAL_FINISHES.has(finish)
    const isInside = group.role === 'inside'
    const wRole = sky?.orchard === false ? group.role : weatherRoleOf(group)
    const cond: MaterialSampleInput['condition'] = wet && wRole === 'outside' ? 'wet' : 'weathered'
    const em = group.emissive * (dusk ? 1.05 : 0.42)
    const labelBmp = group.label ? getLabelBitmap(group.label.text) : null
    const fgR = group.label ? (group.label.fg >> 16) & 255 : 0
    const fgG = group.label ? (group.label.fg >> 8) & 255 : 0
    const fgB = group.label ? group.label.fg & 255 : 0

    if (isTranslucent && finish === 'glass') {
      glassUvBoundsScratch.clear()
      const triEndGlass = group.triOffset + group.triCount
      for (let tIdx = group.triOffset; tIdx < triEndGlass; tIdx++) {
        const idxBase = tIdx * 3
        for (let k = 0; k < 3; k++) {
          const vi = indices[idxBase + k]!
          const li = vi - vOff
          if (li < 0 || li >= vCount) continue
          const o3 = li * 3
          const pnx = Math.abs(worldNormsScratch[o3]!)
          const pny = Math.abs(worldNormsScratch[o3 + 1]!)
          const pnz = Math.abs(worldNormsScratch[o3 + 2]!)
          const axis = pnx >= pny && pnx >= pnz ? 0 : pny >= pnz ? 1 : 2
          const pid = partIds[vi] ?? 0
          const key = (pid << 2) | axis
          const vu = uvs[vi * 2]!
          const vv = uvs[vi * 2 + 1]!
          let bounds = glassUvBoundsScratch.get(key)
          if (!bounds) {
            bounds = [vu, vu, vv, vv]
            glassUvBoundsScratch.set(key, bounds)
          } else {
            if (vu < bounds[0]) bounds[0] = vu
            if (vu > bounds[1]) bounds[1] = vu
            if (vv < bounds[2]) bounds[2] = vv
            if (vv > bounds[3]) bounds[3] = vv
          }
        }
      }
    }

    function rasterSubTri(a: ClipVert, b: ClipVert, c: ClipVert, partId: number): void {
      const tx = tanScratch[0]!, ty = tanScratch[1]!, tz = tanScratch[2]!
      const bxVec = tanScratch[3]!, byVec = tanScratch[4]!, bzVec = tanScratch[5]!
      let glassUvBounds: [number, number, number, number] | undefined
      if (isTranslucent && finish === 'glass') {
        const ax = Math.abs(a.nx)
        const ay = Math.abs(a.ny)
        const az = Math.abs(a.nz)
        const axis = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2
        glassUvBounds = glassUvBoundsScratch.get((partId << 2) | axis)
      }
      const invA = ortho ? f : f / a.cz
      const invB = ortho ? f : f / b.cz
      const invC = ortho ? f : f / c.cz
      const ax = hw + invA * a.cx, ay = hh - invA * a.cy
      const bx = hw + invB * b.cx, by = hh - invB * b.cy
      const cxp = hw + invC * c.cx, cyp = hh - invC * c.cy

      const dx1 = bx - ax, dy1 = by - ay
      const dx2 = cxp - ax, dy2 = cyp - ay
      const det = dx1 * dy2 - dy1 * dx2
      // Front-facing triangles in buildCameraBasis space have negative screen-space det.
      if (det >= -1e-9) return

      const minX = Math.max(0, Math.ceil(Math.min(ax, bx, cxp) - 0.5))
      const maxX = Math.min(w - 1, Math.floor(Math.max(ax, bx, cxp) - 0.5))
      const minY = Math.max(0, Math.ceil(Math.min(ay, by, cyp) - 0.5))
      const maxY = Math.min(h - 1, Math.floor(Math.max(ay, by, cyp) - 0.5))
      if (maxX < minX || maxY < minY) return

      const invDet = 1 / det
      const zA = ortho ? 1 : 1 / a.cz
      const zB = ortho ? 1 : 1 / b.cz
      const zC = ortho ? 1 : 1 / c.cz

      // Top-left edge tie-breaker for det < 0 avoids double-blending along shared glass diagonals.
      const tolAB = isTranslucent ? (dy1 > 0 || (dy1 === 0 && dx1 < 0) ? -1e-7 : 1e-7) : -1e-6
      const dxBC = cxp - bx, dyBC = cyp - by
      const tolBC = isTranslucent ? (dyBC > 0 || (dyBC === 0 && dxBC < 0) ? -1e-7 : 1e-7) : -1e-6
      const tolCA = isTranslucent ? (dy2 < 0 || (dy2 === 0 && dx2 > 0) ? -1e-7 : 1e-7) : -1e-6

      for (let row = minY; row <= maxY; row++) {
        const py = row + 0.5 - ay
        const rowOff = row * w
        for (let col = minX; col <= maxX; col++) {
          const px = col + 0.5 - ax
          const alpha = (px * dy2 - py * dx2) * invDet
          if (alpha < tolCA) continue
          const beta = (py * dx1 - px * dy1) * invDet
          if (beta < tolAB) continue
          const t = 1 - alpha - beta
          if (t < tolBC) continue

          let z: number
          let w0: number, w1: number, w2: number
          if (ortho) {
            z = a.cz * t + b.cz * alpha + c.cz * beta
            w0 = t; w1 = alpha; w2 = beta
          } else {
            const invZ = zA * t + zB * alpha + zC * beta
            if (invZ <= 0) continue
            z = 1 / invZ
            w0 = t * zA * z
            w1 = alpha * zB * z
            w2 = beta * zC * z
          }

          const q = rowOff + col
          if (isTranslucent) {
            if (z <= 0.03 || z > depth[q]!) continue
          } else {
            if (z <= 0.03 || z >= depth[q]!) continue
          }

          let nx = a.nx * w0 + b.nx * w1 + c.nx * w2
          let ny = a.ny * w0 + b.ny * w1 + c.ny * w2
          let nz = a.nz * w0 + b.nz * w1 + c.nz * w2
          const nLen = Math.hypot(nx, ny, nz) || 1
          nx /= nLen; ny /= nLen; nz /= nLen

          if (debugMode === 'material') {
            if (!isTranslucent) writePixelOpaque(q, z, partId, tr, tg, tb)
            continue
          }
          if (debugMode === 'depth') {
            if (!isTranslucent) {
              const shade = Math.round(clamp01(1 - z / 32) * 255)
              writePixelOpaque(q, z, partId, shade, shade, shade)
            }
            continue
          }
          if (debugMode === 'normal') {
            if (!isTranslucent) {
              writePixelOpaque(
                q,
                z,
                partId,
                Math.round((nx * 0.5 + 0.5) * 255),
                Math.round((ny * 0.5 + 0.5) * 255),
                Math.round((nz * 0.5 + 0.5) * 255),
              )
            }
            continue
          }

          const wx = a.wx * w0 + b.wx * w1 + c.wx * w2
          const wy = a.wy * w0 + b.wy * w1 + c.wy * w2
          const wz = a.wz * w0 + b.wz * w1 + c.wz * w2
          const u = a.u * w0 + b.u * w1 + c.u * w2
          const v = a.v * w0 + b.v * w1 + c.v * w2

          let vx: number, vy: number, vz: number
          if (ortho) {
            vx = -fx; vy = -fy; vz = -fz
          } else {
            const dxV = ex - wx, dyV = ey - wy, dzV = ez - wz
            const vLen = Math.hypot(dxV, dyV, dzV) || 1
            vx = dxV / vLen; vy = dyV / vLen; vz = dzV / vLen
          }
          const cosine = Math.abs(nx * vx + ny * vy + nz * vz)
          const pixelM = (ortho ? 1 / f : z / f) / Math.max(0.22, cosine)

          const pt = pointTermFn ? pointTermFn(wx, wy, wz, wRole, group.sector) : null
          const ptStr = pt ? pt.strength : 1
          const ptWarm = pt ? pt.warm : 0
          const ptCool = pt ? pt.cool : 0
          const ptWarmScale = hasSceneLights ? (wRole === 'track' ? 1 : isInside && !dusk && !wet ? 0.85 : 0.42) : 1
          const ptCoolScale = cond === 'wet' && ny > 0.7 ? 0 : 1
          const ptW = ptWarm * ptWarmScale
          const ptC = ptCool * ptCoolScale
          const ao = applyAo && sky?.orchard !== false ? architecturalAo(wx, wy, wz, ny, canopyIntact!) : 1
          let combinedAo = ao
          if (applyAo && occlusion && !(isTranslucent && finish === 'glass')) {
            const secAo = sampleSectorAo(occlusion, wx, wy, wz, nx, ny, nz)
            combinedAo = Math.max(0.60, Math.min(ao, secAo) * 0.72 + ao * secAo * 0.28)
          }

          const fog = haze > 0 && z > 3 ? Math.min(0.9, haze * (z - 3)) : 0

          if (isTranslucent) {
            let r = tr, g = tg, bl = tb
            let alpha = group.opacity
            if (finish === 'glass') {
              let nu = 0.5
              let nv = 0.5
              if (glassUvBounds) {
                const uSpan = glassUvBounds[1] - glassUvBounds[0]
                const vSpan = glassUvBounds[3] - glassUvBounds[2]
                if (uSpan > 1e-4) nu = (u - glassUvBounds[0]) / uSpan
                if (vSpan > 1e-4) nv = (v - glassUvBounds[2]) / vSpan
              }
              shadeGlassPixel(
                tr, tg, tb,
                group.opacity,
                wx, wy, wz,
                nx, ny, nz,
                vx, vy, vz,
                lx, ly, lz,
                keyGain,
                dusk,
                bgR, bgG, bgB,
                nu, nv,
                hasActiveLights ? activeLights : undefined,
                glassOutScratch,
              )
              r = glassOutScratch[0]
              g = glassOutScratch[1]
              bl = glassOutScratch[2]
              alpha = glassOutScratch[3]
            } else {
              const sunVis = shadowMap?.valid ? sampleSunShadow(shadowMap, wx, wy, wz, nx, ny, nz) : 1
              celLightingOut(nx, ny, nz, lx, ly, lz, ambient, keyGain, isInside, celScratch, sunVis)
              let slR = 0
              let slG = 0
              let slB = 0
              if (hasActiveLights) {
                evalSceneLights(activeLights, wx, wy, wz, nx, ny, nz, isInside, sceneLightScratch, occlusion)
                slR = sceneLightScratch[0]
                slG = sceneLightScratch[1]
                slB = sceneLightScratch[2]
              }
              const mul = combinedAo * ptStr
              r = Math.min(255, tr * Math.max(em, celScratch[0] * mul) + slR + ptW + ptC * 0.58)
              g = Math.min(255, tg * Math.max(em, celScratch[1] * mul) + slG + ptW * 0.70 + ptC * 0.86)
              bl = Math.min(255, tb * Math.max(em, celScratch[2] * mul) + slB + ptW * 0.23 + ptC)
            }
            if (fog > 0) {
              r = r * (1 - fog) + bgR * fog
              g = g * (1 - fog) + bgG * fog
              bl = bl * (1 - fog) + bgB * fog
            }
            writePixelBlend(q, alpha, r, g, bl)
            continue
          }

          let litR: number, litG: number, litB: number
          const sunVis = shadowMap?.valid ? sampleSunShadow(shadowMap, wx, wy, wz, nx, ny, nz) : 1

          // Nearest-pixel crisp label mask on UV [0, 1] x [0, 1]
          let hitGlyph = false
          if (labelBmp && u >= 0 && u <= 1 && v >= 0 && v <= 1) {
            const gx = Math.min(labelBmp.w - 1, Math.max(0, Math.floor(u * labelBmp.w)))
            const gy = Math.min(labelBmp.h - 1, Math.max(0, Math.floor((1 - v) * labelBmp.h)))
            hitGlyph = labelBmp.mask[gy * labelBmp.w + gx] === 1
          }

          if (hitGlyph) {
            celLightingOut(nx, ny, nz, lx, ly, lz, ambient, keyGain, isInside, celScratch, sunVis)
            let slR = 0
            let slG = 0
            let slB = 0
            if (hasActiveLights) {
              evalSceneLights(activeLights, wx, wy, wz, nx, ny, nz, isInside, sceneLightScratch, occlusion)
              slR = sceneLightScratch[0]
              slG = sceneLightScratch[1]
              slB = sceneLightScratch[2]
            }
            const mul = combinedAo * ptStr
            const emLabel = Math.max(em, group.emissive > 0 ? (dusk ? 0.92 : 0.72) : 0)
            litR = Math.min(255, fgR * Math.max(emLabel, celScratch[0] * mul) + slR + ptW + ptC * 0.58)
            litG = Math.min(255, fgG * Math.max(emLabel, celScratch[1] * mul) + slG + ptW * 0.70 + ptC * 0.86)
            litB = Math.min(255, fgB * Math.max(emLabel, celScratch[2] * mul) + slB + ptW * 0.23 + ptC)
          } else if (isMech) {
            let slR = 0
            let slG = 0
            let slB = 0
            if (hasActiveLights) {
              evalSceneLights(activeLights, wx, wy, wz, nx, ny, nz, isInside, sceneLightScratch, occlusion)
              slR = sceneLightScratch[0]
              slG = sceneLightScratch[1]
              slB = sceneLightScratch[2]
            }
            ;[litR, litG, litB] = shadeMechanical(
              finish,
              tint,
              group.emissive,
              nx, ny, nz,
              wx, wy, wz,
              pixelM,
              vx, vy, vz,
              lx, ly, lz,
              ambient,
              keyGain,
              isInside,
              dusk,
              combinedAo,
              sunVis,
              ptStr,
              ptW,
              ptC,
              slR, slG, slB,
              bgR, bgG, bgB,
            )
          } else {
            let sr = tr, sg = tg, sb = tb
            let pnx = nx, pny = ny, pnz = nz
            let roughness = cond === 'wet' ? 0.4 : 0.75
            if (materials) {
              matInputScratch.material = finish
              matInputScratch.tint = tint
              matInputScratch.u = u
              matInputScratch.v = v
              matInputScratch.pixelM = pixelM
              matInputScratch.nx = nx
              matInputScratch.ny = ny
              matInputScratch.nz = nz
              matInputScratch.textureScale = texScale
              matInputScratch.reliefStrength = relief
              matInputScratch.condition = cond
              ;[sr, sg, sb] = materials.sampleSurface(matInputScratch)
              if (materials.sampleRoughness) {
                roughness = materials.sampleRoughness(matInputScratch)
              }
              if (materials.sampleBump && relief > 0 && finish !== 'fabric') {
                const [bu, bv] = materials.sampleBump(matInputScratch)
                if (bu !== 0 || bv !== 0) {
                  perturbNormal(nx, ny, nz, tx, ty, tz, bxVec, byVec, bzVec, bu, bv, normScratch)
                  pnx = normScratch[0]
                  pny = normScratch[1]
                  pnz = normScratch[2]
                }
              }
            }
            if (finish === 'fabric') {
              const weave = Math.sin(u * 46) * Math.sin(v * 46) * 0.035 * Math.max(0, 1 - pixelM * 8)
              sr = Math.max(0, Math.min(255, sr * (1 + weave)))
              sg = Math.max(0, Math.min(255, sg * (1 + weave)))
              sb = Math.max(0, Math.min(255, sb * (1 + weave)))
            }
            const ground = applyAo && sky?.orchard !== false ? verticalGrounding(wy, ny, isInside, NaN, NaN) : 1
            const mul = Math.max(0.66, combinedAo * ground) * ptStr
            celLightingOut(pnx, pny, pnz, lx, ly, lz, ambient, keyGain, isInside, celScratch, sunVis)
            let slR = 0
            let slG = 0
            let slB = 0
            if (hasActiveLights) {
              evalSceneLights(activeLights, wx, wy, wz, pnx, pny, pnz, isInside, sceneLightScratch, occlusion)
              slR = sceneLightScratch[0]
              slG = sceneLightScratch[1]
              slB = sceneLightScratch[2]
            }
            studioSpecular(
              finish,
              pnx, pny, pnz,
              vx, vy, vz,
              lx, ly, lz,
              keyGain,
              mul,
              cond === 'wet',
              dusk,
              specScratch,
              roughness,
              sunVis,
            )
            litR = sr * Math.max(em, celScratch[0] * mul) + slR + ptW + ptC * 0.58
            litG = sg * Math.max(em, celScratch[1] * mul) + slG + ptW * 0.70 + ptC * 0.86
            litB = sb * Math.max(em, celScratch[2] * mul) + slB + ptW * 0.23 + ptC
            if (cond === 'wet' && ny > 0.7 && roughness < 0.24) {
              applyWetPuddleReflection(
                litR, litG, litB,
                roughness,
                wx, wz,
                nx, ny, nz,
                pnx, pny, pnz,
                vx, vy, vz,
                bgR, bgG, bgB,
                dusk,
                ptW,
                slR, slG, slB,
                puddleOutScratch,
              )
              litR = puddleOutScratch[0]
              litG = puddleOutScratch[1]
              litB = puddleOutScratch[2]
            }
            litR = Math.min(255, litR + specScratch[0])
            litG = Math.min(255, litG + specScratch[1])
            litB = Math.min(255, litB + specScratch[2])
          }

          if (fog > 0) {
            litR = litR * (1 - fog) + bgR * fog
            litG = litG * (1 - fog) + bgG * fog
            litB = litB * (1 - fog) + bgB * fog
          }

          writePixelOpaque(q, z, partId, litR, litG, litB)
        }
      }
    }

    const triEnd = group.triOffset + group.triCount
    for (let tIdx = group.triOffset; tIdx < triEnd; tIdx++) {
      const idxBase = tIdx * 3
      const i0 = indices[idxBase]!
      const i1 = indices[idxBase + 1]!
      const i2 = indices[idxBase + 2]!
      const l0 = i0 - vOff
      const l1 = i1 - vOff
      const l2 = i2 - vOff
      if (l0 < 0 || l0 >= vCount || l1 < 0 || l1 >= vCount || l2 < 0 || l2 >= vCount) continue

      const o0 = l0 * 3, o1 = l1 * 3, o2 = l2 * 3
      const cz0 = camVertsScratch[o0 + 2]!
      const cz1 = camVertsScratch[o1 + 2]!
      const cz2 = camVertsScratch[o2 + 2]!
      if (cz0 < clipThresh && cz1 < clipThresh && cz2 < clipThresh) continue

      const wx0 = worldVertsScratch[o0]!, wy0 = worldVertsScratch[o0 + 1]!, wz0 = worldVertsScratch[o0 + 2]!
      const wx1 = worldVertsScratch[o1]!, wy1 = worldVertsScratch[o1 + 1]!, wz1 = worldVertsScratch[o1 + 2]!
      const wx2 = worldVertsScratch[o2]!, wy2 = worldVertsScratch[o2 + 1]!, wz2 = worldVertsScratch[o2 + 2]!

      // Geometric outward face normal (Kit guarantees outward CCW winding matching normals).
      const e1x = wx1 - wx0, e1y = wy1 - wy0, e1z = wz1 - wz0
      const e2x = wx2 - wx0, e2y = wy2 - wy0, e2z = wz2 - wz0
      const fnx = e1y * e2z - e1z * e2y
      const fny = e1z * e2x - e1x * e2z
      const fnz = e1x * e2y - e1y * e2x
      const facing = ortho
        ? -(fnx * fx + fny * fy + fnz * fz)
        : fnx * (ex - wx0) + fny * (ey - wy0) + fnz * (ez - wz0)
      if (facing <= 0) continue

      const tv0 = triVertScratch[0]
      tv0.cx = camVertsScratch[o0]!; tv0.cy = camVertsScratch[o0 + 1]!; tv0.cz = cz0
      tv0.wx = wx0; tv0.wy = wy0; tv0.wz = wz0
      tv0.nx = worldNormsScratch[o0]!; tv0.ny = worldNormsScratch[o0 + 1]!; tv0.nz = worldNormsScratch[o0 + 2]!
      tv0.u = uvs[i0 * 2]!; tv0.v = uvs[i0 * 2 + 1]!

      const tv1 = triVertScratch[1]
      tv1.cx = camVertsScratch[o1]!; tv1.cy = camVertsScratch[o1 + 1]!; tv1.cz = cz1
      tv1.wx = wx1; tv1.wy = wy1; tv1.wz = wz1
      tv1.nx = worldNormsScratch[o1]!; tv1.ny = worldNormsScratch[o1 + 1]!; tv1.nz = worldNormsScratch[o1 + 2]!
      tv1.u = uvs[i1 * 2]!; tv1.v = uvs[i1 * 2 + 1]!

      const tv2 = triVertScratch[2]
      tv2.cx = camVertsScratch[o2]!; tv2.cy = camVertsScratch[o2 + 1]!; tv2.cz = cz2
      tv2.wx = wx2; tv2.wy = wy2; tv2.wz = wz2
      tv2.nx = worldNormsScratch[o2]!; tv2.ny = worldNormsScratch[o2 + 1]!; tv2.nz = worldNormsScratch[o2 + 2]!
      tv2.u = uvs[i2 * 2]!; tv2.v = uvs[i2 * 2 + 1]!

      if (!isMech && !isTranslucent && (debugMode === 'hybrid' || debugMode === 'surfaces')) {
        const fnLen = Math.hypot(fnx, fny, fnz) || 1
        computeTangentBasis(
          wx0, wy0, wz0,
          wx1, wy1, wz1,
          wx2, wy2, wz2,
          tv0.u, tv0.v,
          tv1.u, tv1.v,
          tv2.u, tv2.v,
          fnx / fnLen, fny / fnLen, fnz / fnLen,
          tanScratch,
        )
      }

      const partId = partIds[i0] ?? 0

      if (cz0 >= clipThresh && cz1 >= clipThresh && cz2 >= clipThresh) {
        rasterSubTri(tv0, tv1, tv2, partId)
      } else {
        const clippedCount = clipTriNear(triVertScratch, clipThresh)
        for (let ci = 1; ci < clippedCount - 1; ci++) {
          rasterSubTri(clipPolyScratch[0], clipPolyScratch[ci]!, clipPolyScratch[ci + 1]!, partId)
        }
      }
    }
  }

  const pieceFilter = opts.pieceFilter ?? 'all'
  const dynamicPieceIds = opts.dynamicPieceIds
  const groupBounds = getPackGroupBounds(pack)

  function runLayerPass(translucent: boolean): void {
    let queueCount = 0
    for (let gi = 0; gi < groups.length; gi++) {
      const group = groups[gi]!
      const isTranslucent = group.opacity < 0.99
      if (isTranslucent !== translucent || group.opacity <= 0) continue
      if (pieceFilter === 'static') {
        if (group.pieceId !== undefined && dynamicPieceIds?.has(group.pieceId)) continue
      } else if (pieceFilter === 'dynamic') {
        if (group.pieceId === undefined || !dynamicPieceIds?.has(group.pieceId)) continue
      }
      if (group.layer > maxLayer) continue
      if (hideCeilings && (group.id.startsWith('ceiling') || group.id.includes('-ceiling') || group.id.includes(':ceiling'))) {
        continue
      }
      if (!matchesVisibilityFilter(group, filter)) continue
      if (group.triCount === 0 || group.vertCount === 0) continue

      const bOff = gi * 6
      const rx0 = groupBounds[bOff]!
      const ry0 = groupBounds[bOff + 1]!
      const rz0 = groupBounds[bOff + 2]!
      const rx1 = groupBounds[bOff + 3]!
      const ry1 = groupBounds[bOff + 4]!
      const rz1 = groupBounds[bOff + 5]!
      if (!Number.isFinite(rx0)) continue

      let mat4: Float32Array | null = null
      if (group.pieceId !== undefined) {
        const entry = resolvePieceEntry(group.pieceId, opts.pieceOffsets, opts.world)
        if (entry !== undefined) {
          mat4 = buildPieceMatrix(group.pieceId, entry, time)
          if (mat4 === null) continue
        }
      }

      let wx0 = Infinity
      let wy0 = Infinity
      let wz0 = Infinity
      let wx1 = -Infinity
      let wy1 = -Infinity
      let wz1 = -Infinity
      let anyInFront = false
      let allInFront = true
      let minCz = Infinity
      let minSx = Infinity
      let maxSx = -Infinity
      let minSy = Infinity
      let maxSy = -Infinity

      const m0 = mat4 ? mat4[0]! : 1, m1 = mat4 ? mat4[1]! : 0, m2 = mat4 ? mat4[2]! : 0
      const m4 = mat4 ? mat4[4]! : 0, m5 = mat4 ? mat4[5]! : 1, m6 = mat4 ? mat4[6]! : 0
      const m8 = mat4 ? mat4[8]! : 0, m9 = mat4 ? mat4[9]! : 0, m10 = mat4 ? mat4[10]! : 1
      const m12 = mat4 ? mat4[12]! : 0, m13 = mat4 ? mat4[13]! : 0, m14 = mat4 ? mat4[14]! : 0

      if (!mat4) {
        wx0 = rx0; wy0 = ry0; wz0 = rz0
        wx1 = rx1; wy1 = ry1; wz1 = rz1
      }

      for (let ci = 0; ci < 8; ci++) {
        const px = (ci & 1) !== 0 ? rx1 : rx0
        const py = (ci & 2) !== 0 ? ry1 : ry0
        const pz = (ci & 4) !== 0 ? rz1 : rz0
        let wx: number
        let wy: number
        let wz: number
        if (mat4) {
          wx = m0 * px + m4 * py + m8 * pz + m12
          wy = m1 * px + m5 * py + m9 * pz + m13
          wz = m2 * px + m6 * py + m10 * pz + m14
          if (wx < wx0) wx0 = wx
          if (wy < wy0) wy0 = wy
          if (wz < wz0) wz0 = wz
          if (wx > wx1) wx1 = wx
          if (wy > wy1) wy1 = wy
          if (wz > wz1) wz1 = wz
        } else {
          wx = px
          wy = py
          wz = pz
        }

        const dx = wx - ex, dy = wy - ey, dz = wz - ez
        const cz = dx * fx + dy * fy + dz * fz
        if (cz < minCz) minCz = cz
        if (cz >= clipThresh) {
          anyInFront = true
          const cx = dx * rx + dz * rz
          const cy = dx * ux + dy * uy + dz * uz
          const inv = ortho ? f : f / cz
          const sx = hw + inv * cx
          const sy = hh - inv * cy
          if (sx < minSx) minSx = sx
          if (sx > maxSx) maxSx = sx
          if (sy < minSy) minSy = sy
          if (sy > maxSy) maxSy = sy
        } else {
          allInFront = false
        }
      }

      if (!anyInFront) continue
      if (allInFront && (maxSx < 0 || minSx > w || maxSy < 0 || minSy > h)) continue
      if (!allInFront && minCz < clipThresh) minCz = clipThresh

      const slot = ensureGroupQueueSlot(queueCount, group)
      slot.group = group
      if (mat4) {
        slot.hasMat = true
        slot.mat.set(mat4)
      } else {
        slot.hasMat = false
      }
      slot.wx0 = wx0; slot.wy0 = wy0; slot.wz0 = wz0
      slot.wx1 = wx1; slot.wy1 = wy1; slot.wz1 = wz1
      groupOrderScratch[queueCount] = queueCount
      groupMinCzScratch[queueCount] = minCz
      queueCount++
    }

    if (!translucent && queueCount > 1) {
      sortGroupsFrontToBack(groupOrderScratch, groupMinCzScratch, 0, queueCount - 1)
    }

    for (let qi = 0; qi < queueCount; qi++) {
      const slot = groupQueueScratch[groupOrderScratch[qi]!]!
      const g = slot.group
      const filterRole = !(translucent && g.finish === 'glass')
      cullGroupLights(
        sceneLights,
        slot.wx0, slot.wy0, slot.wz0,
        slot.wx1, slot.wy1, slot.wz1,
        filterRole,
        g.role === 'inside',
        activeLightsScratch,
      )
      renderGroup(g, translucent, slot.hasMat ? slot.mat : null, activeLightsScratch)
    }
  }

  if (pass === 'opaque' || pass === 'all') {
    runLayerPass(false)
  }
  if (pass === 'translucent' || pass === 'all') {
    runLayerPass(true)
  }
}
