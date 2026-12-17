import { sceneMotion, usesOrchard } from '../../scene.ts'
import type { View3d } from '@automataframework/splat/browser'
import type { World, WorldBlock } from '@portable-scene/player'
import type { AnatomyMeshGroup, AnatomyPack, SolidFinish } from '../../anatomy/mesh-codec.ts'
import type { CompiledSurfaces, SurfaceQuad, SurfaceTri, Vec3 } from '../../surfaces.ts'
import type { ScenePointLight } from '../scene-lights.ts'
import { createSkyBake } from './vertex-light.ts'
import type { SectorOcclusionIndex } from '../sector-occlusion.ts'
import { getLabelBitmap } from '../anatomy-raster.ts'
import { computeTangentBasis, buildCameraBasis, type SkyState } from '../surfaces.ts'
import type { GlCastBridge } from './types.ts'

export const ENV_VERTEX_FLOATS = 36

export const FINISH_TO_ID: Record<SolidFinish, number> = {
  brick: 0,
  concrete: 1,
  asphalt: 2,
  stucco: 3,
  tile: 4,
  wood: 5,
  timber: 6,
  plaster: 7,
  steel: 8,
  shutter: 9,
  canvas: 10,
  glass: 11,
  fabric: 12,
  chrome: 13,
  brass: 14,
  iron: 15,
  copper: 16,
  rubber: 17,
  enamel: 18,
  emissive: 19,
}

export const WROLE_TO_ID = {
  outside: 0,
  inside: 1,
  shop: 2,
  track: 3,
  other: 4,
} as const

export const COND_TO_ID = {
  weathered: 0,
  worn: 1,
  pristine: 2,
  wet: 3,
} as const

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

export interface PackedDrawBatch {
  indexOffset: number
  indexCount: number
  layer: number
  isCeiling: boolean
  isSurface: boolean
  doubleSided: boolean
  translucent: boolean
  isGlass: boolean
  pieceId?: string
}

export interface PackedLabelAtlas {
  size: number
  pixels: Uint8Array
  rects: Map<string, readonly [number, number, number, number]>
}

export interface PackedEnvGeometry {
  vertices: Float32Array
  vertexFlags: Uint8Array
  vertexCount: number
  indices: Uint32Array
  opaqueBatches: PackedDrawBatch[]
  translucentBatches: PackedDrawBatch[]
  shadowStaticCount: number
  shadowStaticOffset: number
  shadowDynamicBatches: { pieceId: string; indexOffset: number; indexCount: number }[]
  labelAtlas: PackedLabelAtlas
}

function finishIdOf(mat: string): number {
  return (FINISH_TO_ID as Record<string, number>)[mat] ?? 1
}

function surfaceWeatherRole({ sector, role, exposure }: SurfaceQuad | SurfaceTri): number {
  if (exposure) return WROLE_TO_ID[exposure]
  if (sector === 'rail') return WROLE_TO_ID.track
  if (OUTSIDE_SECTORS.has(sector)) return WROLE_TO_ID.outside
  if (INSIDE_SECTORS.has(sector) || sector.startsWith('stair')) {
    return role === 'sign' || role === 'canopy' ? WROLE_TO_ID.shop : WROLE_TO_ID.inside
  }
  return WROLE_TO_ID.other
}

function anatomyWeatherRole(group: AnatomyMeshGroup): number {
  if (group.sector === 'rail') return WROLE_TO_ID.track
  if (OUTSIDE_SECTORS.has(group.sector)) return WROLE_TO_ID.outside
  if (INSIDE_SECTORS.has(group.sector) || group.sector.startsWith('stair')) {
    return group.label !== undefined || group.finish === 'canvas' ? WROLE_TO_ID.shop : WROLE_TO_ID.inside
  }
  return group.role === 'inside' ? WROLE_TO_ID.inside : WROLE_TO_ID.outside
}

/**
 * Pack unique label bitmaps into a 512x512 single-channel R8 texture with 1px gutter padding.
 */
function buildLabelAtlas(groups: readonly AnatomyMeshGroup[]): PackedLabelAtlas {
  const size = 512
  const pixels = new Uint8Array(size * size)
  const rects = new Map<string, readonly [number, number, number, number]>()
  let penX = 1
  let penY = 1
  let rowH = 0

  for (let i = 0; i < groups.length; i++) {
    const text = groups[i]!.label?.text
    if (!text || rects.has(text)) continue
    const bmp = getLabelBitmap(text)
    if (penX + bmp.w + 1 > size) {
      penX = 1
      penY += rowH + 2
      rowH = 0
    }
    if (penY + bmp.h + 1 > size) {
      throw new Error(`Label atlas overflow (needed y=${penY + bmp.h + 1} > ${size})`)
    }
    for (let y = 0; y < bmp.h; y++) {
      const dstRow = (penY + y) * size + penX
      const srcRow = y * bmp.w
      for (let x = 0; x < bmp.w; x++) {
        pixels[dstRow + x] = bmp.mask[srcRow + x]! ? 255 : 0
      }
    }
    rects.set(text, [penX / size, penY / size, bmp.w / size, bmp.h / size])
    penX += bmp.w + 2
    if (bmp.h > rowH) rowH = bmp.h
  }

  return { size, pixels, rects }
}

/**
 * Pack all compiled surfaces and solid anatomy geometry into a single interleaved GPU buffer
 * paired with coalesced static draw batches and per-piece dynamic batches.
 */
export function buildEnvGeometry(
  surfaces: CompiledSurfaces,
  anatomy: AnatomyPack | null,
  signKeyToIndex: ReadonlyMap<string, number>,
  occlusion: SectorOcclusionIndex,
  skySamples?: Uint8Array,
): PackedEnvGeometry {
  const { moving, dynamic } = sceneMotion(occlusion.block)
  const isDynamicEnvPiece = (id?: string) => Boolean(id && dynamic.has(id))
  const orchard = usesOrchard(occlusion.block)
  const labelAtlas = buildLabelAtlas(anatomy?.groups ?? [])

  const replacedSet = new Set(anatomy?.replacedAssemblyIds ?? [])
  const activeQuads = anatomy
    ? surfaces.quads.filter(q => !q.pieceId || !replacedSet.has(q.pieceId))
    : surfaces.quads
  const activeTris = surfaces.tris

  const anatVertCount = anatomy ? Math.floor(anatomy.positions.length / 3) : 0

  function triSubdivCount(tri: SurfaceTri, wRole: number): number {
    if (tri.opacity < 1) return 1
    const [a, b, c] = tri.verts
    const e0 = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
    const e1 = Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2])
    const e2 = Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2])
    const seg = wRole === WROLE_TO_ID.inside ? 0.75 : 1.25
    return Math.max(1, Math.min(18, Math.ceil(Math.max(e0, e1, e2) / seg)))
  }

  function quadSubdivGrid(q: SurfaceQuad, wRole: number): [number, number] {
    if (q.opacity < 1 || isDynamicEnvPiece(q.pieceId) || q.role === 'sign') return [1, 1]
    const [v0, v1, , v3] = q.verts
    const uLen = Math.hypot(v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2])
    const vLen = Math.hypot(v3[0] - v0[0], v3[1] - v0[1], v3[2] - v0[2])
    const seg = wRole === WROLE_TO_ID.inside ? 0.65 : 1.1
    return [
      Math.max(1, Math.min(28, Math.ceil(uLen / seg))),
      Math.max(1, Math.min(28, Math.ceil(vLen / seg))),
    ]
  }

  let surfVertCount = 0
  for (let i = 0; i < activeTris.length; i++) {
    const tri = activeTris[i]!
    const nSub = triSubdivCount(tri, surfaceWeatherRole(tri))
    surfVertCount += ((nSub + 1) * (nSub + 2)) >> 1
  }
  for (let i = 0; i < activeQuads.length; i++) {
    const q = activeQuads[i]!
    const [nx, ny] = quadSubdivGrid(q, surfaceWeatherRole(q))
    surfVertCount += (nx + 1) * (ny + 1)
  }

  const totalVerts = surfVertCount + anatVertCount
  // Old blocks, and live edits to topology, fall back to the same sampler.
  const samples = skySamples?.length === totalVerts ? skySamples : undefined
  const bakeSky = samples ? undefined : createSkyBake(occlusion)
  const vertices = new Float32Array(totalVerts * ENV_VERTEX_FLOATS)
  const vertexFlags = new Uint8Array(totalVerts)

  const tanTmp = new Float32Array(6)

  function writeVertex(
    vIdx: number,
    px: number, py: number, pz: number,
    nx: number, ny: number, nz: number,
    tx: number, ty: number, tz: number,
    bx: number, by: number, bz: number,
    u: number, v: number, spanU: number, opacity: number,
    tint: number, emissive: number,
    matId: number, wRoleId: number, ownerId: number, condId: number,
    signIdx: number, isLabel: number, yBot: number, yTop: number,
    fgRgb: number,
    rect0: number, rect1: number, rect2: number, rect3: number,
    flags: number,
  ): void {
    const o = vIdx * ENV_VERTEX_FLOATS
    vertices[o] = px; vertices[o + 1] = py; vertices[o + 2] = pz
    vertices[o + 3] = nx; vertices[o + 4] = ny; vertices[o + 5] = nz
    vertices[o + 6] = tx; vertices[o + 7] = ty; vertices[o + 8] = tz
    vertices[o + 9] = bx; vertices[o + 10] = by; vertices[o + 11] = bz
    vertices[o + 12] = u; vertices[o + 13] = v; vertices[o + 14] = spanU; vertices[o + 15] = opacity
    vertices[o + 16] = ((tint >> 16) & 255) / 255
    vertices[o + 17] = ((tint >> 8) & 255) / 255
    vertices[o + 18] = (tint & 255) / 255
    vertices[o + 19] = emissive
    vertices[o + 20] = matId; vertices[o + 21] = wRoleId; vertices[o + 22] = ownerId; vertices[o + 23] = condId
    vertices[o + 24] = signIdx; vertices[o + 25] = isLabel; vertices[o + 26] = yBot; vertices[o + 27] = yTop
    vertices[o + 28] = ((fgRgb >> 16) & 255) / 255
    vertices[o + 29] = ((fgRgb >> 8) & 255) / 255
    vertices[o + 30] = (fgRgb & 255) / 255
    // Spare component of aFgFlag. Negative means the surface moves or transmits light.
    vertices[o + 31] = (flags & 1) || opacity < 0.99 || isLabel || signIdx >= 0 || emissive >= 0.35 ? -1
      : samples ? samples[vIdx] / 255 : Math.round(255 * bakeSky!(px, py, pz, nx, ny, nz)) / 255
    vertices[o + 32] = rect0; vertices[o + 33] = rect1; vertices[o + 34] = rect2; vertices[o + 35] = rect3
    vertexFlags[vIdx] = flags
  }

  interface BatchBucket {
    layer: number
    isCeiling: boolean
    isSurface: boolean
    doubleSided: boolean
    translucent: boolean
    isGlass: boolean
    pieceId?: string
    indices: number[]
  }

  const opaqueMap = new Map<string, BatchBucket>()
  const translucentBatchesRaw: BatchBucket[] = []
  const shadowStatic: number[] = []
  const shadowDynMap = new Map<string, number[]>()

  function getOpaqueBucket(
    layer: number,
    isCeiling: boolean,
    isSurface: boolean,
    doubleSided: boolean,
    pieceId: string | undefined,
  ): BatchBucket {
    const dynPiece = isDynamicEnvPiece(pieceId) ? pieceId : undefined
    const key = `${dynPiece ?? '__s'}|${layer}|${isCeiling ? 1 : 0}|${isSurface ? 1 : 0}|${doubleSided ? 1 : 0}`
    let b = opaqueMap.get(key)
    if (!b) {
      b = { layer, isCeiling, isSurface, doubleSided, translucent: false, isGlass: false, pieceId: dynPiece, indices: [] }
      opaqueMap.set(key, b)
    }
    return b
  }

  function pushShadowTri(i0: number, i1: number, i2: number, pieceId: string | undefined): void {
    if (pieceId && moving.has(pieceId)) return
    if (isDynamicEnvPiece(pieceId)) {
      let arr = shadowDynMap.get(pieceId!)
      if (!arr) {
        arr = []
        shadowDynMap.set(pieceId!, arr)
      }
      arr.push(i0, i1, i2)
    } else {
      shadowStatic.push(i0, i1, i2)
    }
  }

  function ccwMatchesNormal(a: Vec3, b: Vec3, c: Vec3, n: Vec3): boolean {
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2]
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2]
    const cx = e1y * e2z - e1z * e2y
    const cy = e1z * e2x - e1x * e2z
    const cz = e1x * e2y - e1y * e2x
    return cx * n[0] + cy * n[1] + cz * n[2] >= 0
  }

  let nextVert = 0

  for (let i = 0; i < activeTris.length; i++) {
    const tri = activeTris[i]!
    const v0 = tri.verts[0], v1 = tri.verts[1], v2 = tri.verts[2]
    const n = tri.normal
    const matId = finishIdOf(tri.material)
    const wRole = surfaceWeatherRole(tri)
    const cond = (COND_TO_ID as Record<string, number>)[tri.condition] ?? 0
    computeTangentBasis(
      v0[0], v0[1], v0[2], v1[0], v1[1], v1[2], v2[0], v2[1], v2[2],
      tri.uv[0][0], tri.uv[0][1], tri.uv[1][0], tri.uv[1][1], tri.uv[2][0], tri.uv[2][1],
      n[0], n[1], n[2],
      tanTmp,
    )
    const spanU = Math.hypot(v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]) || 1
    const nSub = triSubdivCount(tri, wRole)
    const insideBit = wRole === WROLE_TO_ID.inside ? 2 : 0
    const rowStarts: number[] = []
    for (let r = 0; r <= nSub; r++) {
      rowStarts.push(nextVert)
      const t = r / nSub
      for (let c = 0; c <= nSub - r; c++) {
        const s = c / nSub
        const w = 1 - s - t
        const px = v0[0] * w + v1[0] * s + v2[0] * t
        const py = v0[1] * w + v1[1] * s + v2[1] * t
        const pz = v0[2] * w + v1[2] * s + v2[2] * t
        const tu = tri.uv[0][0] * w + tri.uv[1][0] * s + tri.uv[2][0] * t
        const tv = tri.uv[0][1] * w + tri.uv[1][1] * s + tri.uv[2][1] * t
        const roofBit = orchard && n[1] > 0.7 && py >= 6.0 ? 8 : 0
        writeVertex(
          nextVert++,
          px, py, pz,
          n[0], n[1], n[2],
          tanTmp[0]!, tanTmp[1]!, tanTmp[2]!,
          tanTmp[3]!, tanTmp[4]!, tanTmp[5]!,
          tu, tv, spanU, tri.opacity,
          tri.tint, tri.emissive,
          matId, wRole, -1, cond,
          -1, 0, -1e9, 1e9,
          0, 0, 0, 1, 1,
          insideBit | 4 | roofBit,
        )
      }
    }
    const ccw = ccwMatchesNormal(v0, v1, v2, n)
    const bucket = getOpaqueBucket(tri.layer, tri.role === 'ceiling', true, false, undefined)
    for (let r = 0; r < nSub; r++) {
      const r0 = rowStarts[r]!
      const r1 = rowStarts[r + 1]!
      for (let c = 0; c < nSub - r; c++) {
        const p00 = r0 + c
        const p10 = r0 + c + 1
        const p01 = r1 + c
        if (ccw) bucket.indices.push(p00, p10, p01)
        else bucket.indices.push(p00, p01, p10)
        if (c + r + 1 < nSub) {
          const p11 = r1 + c + 1
          if (ccw) bucket.indices.push(p10, p11, p01)
          else bucket.indices.push(p10, p01, p11)
        }
      }
    }
    if (tri.opacity >= 1 && tri.role !== 'floor') {
      const c00 = rowStarts[0]!
      const c10 = rowStarts[0]! + nSub
      const c01 = rowStarts[nSub]!
      pushShadowTri(c00, ccw ? c10 : c01, ccw ? c01 : c10, undefined)
    }
  }

  for (let i = 0; i < activeQuads.length; i++) {
    const q = activeQuads[i]!
    const [v0, v1, v2, v3] = q.verts
    const n = q.normal
    const matId = finishIdOf(q.material)
    const wRole = surfaceWeatherRole(q)
    const cond = (COND_TO_ID as Record<string, number>)[q.condition] ?? 0
    const isWall = q.role === 'wall' || q.role === 'wall-lower' || q.role === 'wall-upper' || q.role === 'wall-mid'
    const yBot = isWall ? Math.min(v0[1], v1[1], v2[1], v3[1]) : -1e9
    const yTop = isWall ? Math.max(v0[1], v1[1], v2[1], v3[1]) : 1e9
    const signIdx = q.atlas === 'rgb' && q.signKey ? (signKeyToIndex.get(q.signKey) ?? -1) : -1
    const spanU = Math.hypot(v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]) || 1

    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity
    if (q.opacity < 1) {
      for (let k = 0; k < 4; k++) {
        const qu = q.uv[k]![0], qv = q.uv[k]![1]
        if (qu < uMin) uMin = qu; if (qu > uMax) uMax = qu
        if (qv < vMin) vMin = qv; if (qv > vMax) vMax = qv
      }
    }
    const uSpan = uMax - uMin > 1e-4 ? uMax - uMin : 1
    const vSpan = vMax - vMin > 1e-4 ? vMax - vMin : 1

    computeTangentBasis(
      v0[0], v0[1], v0[2], v1[0], v1[1], v1[2], v2[0], v2[1], v2[2],
      q.uv[0][0], q.uv[0][1], q.uv[1][0], q.uv[1][1], q.uv[2][0], q.uv[2][1],
      n[0], n[1], n[2],
      tanTmp,
    )
    const [nx, ny] = quadSubdivGrid(q, wRole)
    const isDyn = isDynamicEnvPiece(q.pieceId) ? 1 : 0
    const insideBit = wRole === WROLE_TO_ID.inside ? 2 : 0
    const baseV = nextVert
    for (let jj = 0; jj <= ny; jj++) {
      const ty = jj / ny
      const oy = 1 - ty
      for (let ii = 0; ii <= nx; ii++) {
        const tx = ii / nx
        const ox = 1 - tx
        const w00 = ox * oy, w10 = tx * oy, w11 = tx * ty, w01 = ox * ty
        const px = v0[0] * w00 + v1[0] * w10 + v2[0] * w11 + v3[0] * w01
        const py = v0[1] * w00 + v1[1] * w10 + v2[1] * w11 + v3[1] * w01
        const pz = v0[2] * w00 + v1[2] * w10 + v2[2] * w11 + v3[2] * w01
        const qu = q.uv[0][0] * w00 + q.uv[1][0] * w10 + q.uv[2][0] * w11 + q.uv[3][0] * w01
        const qv = q.uv[0][1] * w00 + q.uv[1][1] * w10 + q.uv[2][1] * w11 + q.uv[3][1] * w01
        const nu = q.opacity < 1 ? (qu - uMin) / uSpan : 0
        const nv = q.opacity < 1 ? (qv - vMin) / vSpan : 0
        const roofBit = orchard && n[1] > 0.7 && py >= 6.0 ? 8 : 0
        writeVertex(
          nextVert++,
          px, py, pz,
          n[0], n[1], n[2],
          tanTmp[0]!, tanTmp[1]!, tanTmp[2]!,
          tanTmp[3]!, tanTmp[4]!, tanTmp[5]!,
          qu, qv, spanU, q.opacity,
          q.tint, q.emissive,
          matId, wRole, -1, cond,
          signIdx, 0, yBot, yTop,
          0, nu, nv, 1, 1,
          isDyn | insideBit | 4 | roofBit,
        )
      }
    }

    const ccw = ccwMatchesNormal(v0, v1, v2, n)
    const stride = nx + 1
    if (q.opacity < 1) {
      const i00 = baseV, i10 = baseV + nx, i11 = baseV + ny * stride + nx, i01 = baseV + ny * stride
      const t0a = i00, t0b = ccw ? i10 : i11, t0c = ccw ? i11 : i10
      const t1a = i00, t1b = ccw ? i11 : i01, t1c = ccw ? i01 : i11
      translucentBatchesRaw.push({
        layer: q.layer,
        isCeiling: false,
        isSurface: true,
        doubleSided: true,
        translucent: true,
        isGlass: true,
        pieceId: q.pieceId,
        indices: [t0a, t0b, t0c, t1a, t1b, t1c],
      })
    } else {
      const bucket = getOpaqueBucket(q.layer, q.role === 'ceiling', true, Boolean(q.doubleSided), q.pieceId)
      for (let jj = 0; jj < ny; jj++) {
        const r0 = baseV + jj * stride
        const r1 = baseV + (jj + 1) * stride
        for (let ii = 0; ii < nx; ii++) {
          const a = r0 + ii, b = r0 + ii + 1, c = r1 + ii + 1, d = r1 + ii
          if (ccw) bucket.indices.push(a, b, c, a, c, d)
          else bucket.indices.push(a, c, b, a, d, c)
        }
      }
      if (q.role !== 'floor' && q.role !== 'sign') {
        const i00 = baseV, i10 = baseV + nx, i11 = baseV + ny * stride + nx, i01 = baseV + ny * stride
        pushShadowTri(i00, ccw ? i10 : i11, ccw ? i11 : i10, q.pieceId)
        pushShadowTri(i00, ccw ? i11 : i01, ccw ? i01 : i11, q.pieceId)
      }
    }
  }

  // Pack AnatomyPack vertices + precomputed tangents + per-glass-part normalized UV bounds
  if (anatomy) {
    const anatBase = nextVert
    const { positions, normals, uvs, partIds, indices, groups } = anatomy
    const vertTan = new Float32Array(anatVertCount * 3)
    const vertBitan = new Float32Array(anatVertCount * 3)
    const glassPartUvBounds = new Map<number, [number, number, number, number]>()
    const vertGlassUv = new Float32Array(anatVertCount * 2)

    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi]!
      const isGlassGroup = g.opacity < 0.99 && g.finish === 'glass'
      if (isGlassGroup) {
        glassPartUvBounds.clear()
        const tEnd = g.triOffset + g.triCount
        for (let ti = g.triOffset; ti < tEnd; ti++) {
          const b = ti * 3
          for (let k = 0; k < 3; k++) {
            const vi = indices[b + k]!
            const n3 = vi * 3
            const ax = Math.abs(normals[n3]!), ay = Math.abs(normals[n3 + 1]!), az = Math.abs(normals[n3 + 2]!)
            const axis = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2
            const pid = partIds[vi] ?? 0
            const key = (pid << 2) | axis
            const u = uvs[vi * 2]!, v = uvs[vi * 2 + 1]!
            let bounds = glassPartUvBounds.get(key)
            if (!bounds) {
              bounds = [u, u, v, v]
              glassPartUvBounds.set(key, bounds)
            } else {
              if (u < bounds[0]) bounds[0] = u
              if (u > bounds[1]) bounds[1] = u
              if (v < bounds[2]) bounds[2] = v
              if (v > bounds[3]) bounds[3] = v
            }
          }
        }
        const vEnd = g.vertOffset + g.vertCount
        for (let vi = g.vertOffset; vi < vEnd; vi++) {
          const n3 = vi * 3
          const ax = Math.abs(normals[n3]!), ay = Math.abs(normals[n3 + 1]!), az = Math.abs(normals[n3 + 2]!)
          const axis = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2
          const bounds = glassPartUvBounds.get(((partIds[vi] ?? 0) << 2) | axis)
          if (bounds) {
            const us = bounds[1] - bounds[0], vs = bounds[3] - bounds[2]
            vertGlassUv[vi * 2] = us > 1e-4 ? (uvs[vi * 2]! - bounds[0]) / us : 0.5
            vertGlassUv[vi * 2 + 1] = vs > 1e-4 ? (uvs[vi * 2 + 1]! - bounds[2]) / vs : 0.5
          } else {
            vertGlassUv[vi * 2] = 0.5
            vertGlassUv[vi * 2 + 1] = 0.5
          }
        }
      }

      const tEnd = g.triOffset + g.triCount
      for (let ti = g.triOffset; ti < tEnd; ti++) {
        const b = ti * 3
        const i0 = indices[b]!, i1 = indices[b + 1]!, i2 = indices[b + 2]!
        const p0 = i0 * 3, p1 = i1 * 3, p2 = i2 * 3
        const e1x = positions[p1]! - positions[p0]!, e1y = positions[p1 + 1]! - positions[p0 + 1]!, e1z = positions[p1 + 2]! - positions[p0 + 2]!
        const e2x = positions[p2]! - positions[p0]!, e2y = positions[p2 + 1]! - positions[p0 + 1]!, e2z = positions[p2 + 2]! - positions[p0 + 2]!
        const fnx = e1y * e2z - e1z * e2y, fny = e1z * e2x - e1x * e2z, fnz = e1x * e2y - e1y * e2x
        const fnLen = Math.hypot(fnx, fny, fnz) || 1
        computeTangentBasis(
          positions[p0]!, positions[p0 + 1]!, positions[p0 + 2]!,
          positions[p1]!, positions[p1 + 1]!, positions[p1 + 2]!,
          positions[p2]!, positions[p2 + 1]!, positions[p2 + 2]!,
          uvs[i0 * 2]!, uvs[i0 * 2 + 1]!,
          uvs[i1 * 2]!, uvs[i1 * 2 + 1]!,
          uvs[i2 * 2]!, uvs[i2 * 2 + 1]!,
          fnx / fnLen, fny / fnLen, fnz / fnLen,
          tanTmp,
        )
        for (const vi of [i0, i1, i2]) {
          vertTan[vi * 3] = tanTmp[0]!; vertTan[vi * 3 + 1] = tanTmp[1]!; vertTan[vi * 3 + 2] = tanTmp[2]!
          vertBitan[vi * 3] = tanTmp[3]!; vertBitan[vi * 3 + 1] = tanTmp[4]!; vertBitan[vi * 3 + 2] = tanTmp[5]!
        }
      }

      const matId = finishIdOf(g.finish)
      const wRole = orchard ? anatomyWeatherRole(g) : WROLE_TO_ID[g.role]
      const labelRect = g.label ? (labelAtlas.rects.get(g.label.text) ?? [0, 0, 1, 1]) : [0, 0, 1, 1]
      const isLabel = g.label ? 1 : 0
      const fgRgb = g.label ? g.label.fg : 0
      const vEnd = g.vertOffset + g.vertCount
      const isDynAnat = isDynamicEnvPiece(g.pieceId) ? 1 : 0
      const insideAnat = wRole === WROLE_TO_ID.inside ? 2 : 0
      for (let vi = g.vertOffset; vi < vEnd; vi++) {
        const p3 = vi * 3
        const ownerId = 2000 + ((partIds[vi] ?? 0) & 0x7fff)
        const r0 = isGlassGroup ? vertGlassUv[vi * 2]! : labelRect[0]!
        const r1 = isGlassGroup ? vertGlassUv[vi * 2 + 1]! : labelRect[1]!
        const roofAnat = orchard && normals[p3 + 1]! > 0.7 && positions[p3 + 1]! >= 6.0 ? 8 : 0
        writeVertex(
          anatBase + vi,
          positions[p3]!, positions[p3 + 1]!, positions[p3 + 2]!,
          normals[p3]!, normals[p3 + 1]!, normals[p3 + 2]!,
          vertTan[p3]!, vertTan[p3 + 1]!, vertTan[p3 + 2]!,
          vertBitan[p3]!, vertBitan[p3 + 1]!, vertBitan[p3 + 2]!,
          uvs[vi * 2]!, uvs[vi * 2 + 1]!, 1, g.opacity,
          g.tint, g.emissive,
          matId, wRole, ownerId, COND_TO_ID.weathered,
          -1, isLabel, -1e9, 1e9,
          fgRgb, r0, r1, labelRect[2]!, labelRect[3]!,
          isDynAnat | insideAnat | roofAnat,
        )
      }

      if (g.triCount === 0) continue
      const isTranslucent = g.opacity < 0.99
      if (isTranslucent) {
        const idxArr: number[] = []
        for (let ti = g.triOffset; ti < tEnd; ti++) {
          const b = ti * 3
          idxArr.push(anatBase + indices[b]!, anatBase + indices[b + 1]!, anatBase + indices[b + 2]!)
        }
        translucentBatchesRaw.push({
          layer: g.layer,
          isCeiling: false,
          isSurface: false,
          doubleSided: false,
          translucent: true,
          isGlass: g.finish === 'glass',
          pieceId: g.pieceId,
          indices: idxArr,
        })
      } else {
        const bucket = getOpaqueBucket(g.layer, false, false, false, g.pieceId)
        for (let ti = g.triOffset; ti < tEnd; ti++) {
          const b = ti * 3
          const ia = anatBase + indices[b]!
          const ib = anatBase + indices[b + 1]!
          const ic = anatBase + indices[b + 2]!
          bucket.indices.push(ia, ib, ic)
          pushShadowTri(ia, ib, ic, g.pieceId)
        }
      }
    }
  }

  let totalIdxCount = shadowStatic.length
  for (const b of opaqueMap.values()) totalIdxCount += b.indices.length
  for (const b of translucentBatchesRaw) totalIdxCount += b.indices.length
  for (const arr of shadowDynMap.values()) totalIdxCount += arr.length

  const indicesOut = new Uint32Array(totalIdxCount)
  let cursor = 0

  const opaqueBatches: PackedDrawBatch[] = []
  for (const b of opaqueMap.values()) {
    opaqueBatches.push({
      indexOffset: cursor,
      indexCount: b.indices.length,
      layer: b.layer,
      isCeiling: b.isCeiling,
      isSurface: b.isSurface,
      doubleSided: b.doubleSided,
      translucent: false,
      isGlass: false,
      pieceId: b.pieceId,
    })
    indicesOut.set(b.indices, cursor)
    cursor += b.indices.length
  }

  const translucentBatches: PackedDrawBatch[] = []
  for (const b of translucentBatchesRaw) {
    translucentBatches.push({
      indexOffset: cursor,
      indexCount: b.indices.length,
      layer: b.layer,
      isCeiling: b.isCeiling,
      isSurface: false,
      doubleSided: b.doubleSided,
      translucent: true,
      isGlass: b.isGlass,
      pieceId: b.pieceId,
    })
    indicesOut.set(b.indices, cursor)
    cursor += b.indices.length
  }

  const shadowStaticOffset = cursor
  const shadowStaticCount = shadowStatic.length
  indicesOut.set(shadowStatic, cursor)
  cursor += shadowStaticCount

  const shadowDynamicBatches: { pieceId: string; indexOffset: number; indexCount: number }[] = []
  for (const [pieceId, arr] of shadowDynMap.entries()) {
    shadowDynamicBatches.push({ pieceId, indexOffset: cursor, indexCount: arr.length })
    indicesOut.set(arr, cursor)
    cursor += arr.length
  }

  return {
    vertices,
    vertexFlags,
    vertexCount: totalVerts,
    indices: indicesOut,
    opaqueBatches,
    translucentBatches,
    shadowStaticCount,
    shadowStaticOffset,
    shadowDynamicBatches,
    labelAtlas,
  }
}

export interface PackedOcclusionTextures {
  wallTexWidth: number
  wallData: Float32Array
  sectorTexWidth: number
  sectorData: Float32Array
  gridCols: number
  gridRows: number
  gridData: Float32Array
  indexWidth: number
  indexHeight: number
  indexData: Float32Array
  gridMinX: number
  gridMinZ: number
  invCellSize: number
  wallCount: number
  sectorCount: number
  aoWallIdxBase: number
  aoSecIdxBase: number
}

/** Pack SectorOcclusionIndex CSR spatial hash into compact float textures for GPU evaluation. */
export function packSectorOcclusionTextures(occ: SectorOcclusionIndex): PackedOcclusionTextures {
  const wallCount = occ.walls.length
  const wallTexWidth = Math.max(1, wallCount)
  const wallData = new Float32Array(wallTexWidth * 3 * 4)
  for (let i = 0; i < wallCount; i++) {
    const w = occ.walls[i]!
    const r0 = i * 4
    wallData[r0] = w.ax; wallData[r0 + 1] = w.az; wallData[r0 + 2] = w.bx; wallData[r0 + 3] = w.bz
    const r1 = (wallTexWidth + i) * 4
    wallData[r1] = w.nx; wallData[r1 + 1] = w.nz; wallData[r1 + 2] = w.dirX; wallData[r1 + 3] = w.dirZ
    const r2 = (wallTexWidth * 2 + i) * 4
    wallData[r2] = w.y0; wallData[r2 + 1] = w.y1; wallData[r2 + 2] = w.length; wallData[r2 + 3] = 0
  }

  const sectorCount = occ.sectors.length
  const sectorTexWidth = Math.max(1, sectorCount)
  const sectorData = new Float32Array(sectorTexWidth * 2 * 4)
  for (let i = 0; i < sectorCount; i++) {
    const s = occ.sectors[i]!
    const r0 = i * 4
    sectorData[r0] = s.x0; sectorData[r0 + 1] = s.z0; sectorData[r0 + 2] = s.x1; sectorData[r0 + 3] = s.z1
    const r1 = (sectorTexWidth + i) * 4
    sectorData[r1] = s.floor; sectorData[r1 + 1] = s.ceiling; sectorData[r1 + 2] = 0; sectorData[r1 + 3] = 0
  }

  const gridCols = Math.max(1, occ.gridCols)
  const gridRows = Math.max(1, occ.gridRows)
  const cellCount = gridCols * gridRows
  const gridData = new Float32Array(gridCols * gridRows * 2 * 4)
  const aoWallBase = occ.wallCellIndices.length
  const aoSecBase = aoWallBase + occ.aoWallIndices.length

  if (occ.wallCellOffsets.length > cellCount) {
    for (let c = 0; c < cellCount; c++) {
      const o0 = c * 4
      gridData[o0] = occ.wallCellOffsets[c]!
      gridData[o0 + 1] = occ.wallCellOffsets[c + 1]!
      gridData[o0 + 2] = aoWallBase + occ.aoWallOffsets[c]!
      gridData[o0 + 3] = aoWallBase + occ.aoWallOffsets[c + 1]!
      const o1 = (cellCount + c) * 4
      gridData[o1] = aoSecBase + occ.aoSectorOffsets[c]!
      gridData[o1 + 1] = aoSecBase + occ.aoSectorOffsets[c + 1]!
    }
  }

  const totalIndices = occ.wallCellIndices.length + occ.aoWallIndices.length + occ.aoSectorIndices.length
  const indexWidth = 256
  const indexHeight = Math.max(1, Math.ceil(Math.max(1, totalIndices) / indexWidth))
  const indexData = new Float32Array(indexWidth * indexHeight)
  let p = 0
  for (let i = 0; i < occ.wallCellIndices.length; i++) indexData[p++] = occ.wallCellIndices[i]!
  for (let i = 0; i < occ.aoWallIndices.length; i++) indexData[p++] = occ.aoWallIndices[i]!
  for (let i = 0; i < occ.aoSectorIndices.length; i++) indexData[p++] = occ.aoSectorIndices[i]!

  return {
    wallTexWidth,
    wallData,
    sectorTexWidth,
    sectorData,
    gridCols,
    gridRows,
    gridData,
    indexWidth,
    indexHeight,
    indexData,
    gridMinX: occ.gridMinX,
    gridMinZ: occ.gridMinZ,
    invCellSize: occ.invCellSize,
    wallCount,
    sectorCount,
    aoWallIdxBase: aoWallBase,
    aoSecIdxBase: aoSecBase,
  }
}

function sectorExtents(
  block: WorldBlock,
  id: string,
  fallback: { x0: number; z0: number; x1: number; z1: number; floor: number; ceiling: number },
) {
  const sec = block.sectors.find(s => s.id === id)
  if (!sec || sec.loop.length === 0) return fallback
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
  for (let i = 0; i < sec.loop.length; i++) {
    const pt = sec.loop[i]!
    if (pt[0] < x0) x0 = pt[0]
    if (pt[0] > x1) x1 = pt[0]
    if (pt[1] < z0) z0 = pt[1]
    if (pt[1] > z1) z1 = pt[1]
  }
  return { x0, z0, x1, z1, floor: sec.floor, ceiling: sec.ceiling }
}

function pieceBounds(
  block: WorldBlock,
  id: string,
  fallback: readonly [number, number, number, number, number, number],
): readonly [number, number, number, number, number, number] {
  const piece = block.pieces.find(p => p.id === id)
  return piece ? piece.bounds : fallback
}

function doorSlideX(
  world: Pick<World, 'transform'>,
  pieceId: string,
  restBounds: readonly [number, number, number, number, number, number],
): { offset: number; dx: number } {
  const tr = world.transform(pieceId)
  if (!tr) return { offset: 0, dx: 0 }
  const cx = (restBounds[0] + restBounds[3]) * 0.5
  const cy = (restBounds[1] + restBounds[4]) * 0.5
  const cz = (restBounds[2] + restBounds[5]) * 0.5
  const tx = tr[0]! * cx + tr[4]! * cy + tr[8]! * cz + tr[12]!
  const ty = tr[1]! * cx + tr[5]! * cy + tr[9]! * cz + tr[13]!
  const tz = tr[2]! * cx + tr[6]! * cy + tr[10]! * cz + tr[14]!
  return { offset: Math.hypot(tx - cx, ty - cy, tz - cz), dx: tx - cx }
}

const DEFAULT_LAMP_BOUNDS: readonly [number, number, number, number, number, number] = [12.6, 0, -0.81, 12.9, 3.8, -0.51]
const DEFAULT_APT_WINDOWS: readonly (readonly [number, number, number, number, number])[] = [
  [-8.8, -7.2, 4.0, 4.0, 5.74],
  [-5.8, -4.2, 4.0, 4.0, 5.74],
  [-2.8, -1.2, 4.0, 4.0, 5.74],
]

/** Build volumetric atmosphere quad triangles (`pos3, uv2, col3, alpha1, mode1 = 10 floats/vert`) into `out`. */
export function buildAtmosphereGeometry(
  view: View3d,
  block: WorldBlock,
  world: Pick<World, 'transform'>,
  sky: SkyState,
  mode: string,
  sceneLights: readonly ScenePointLight[],
  spillEnabled: boolean,
  out: Float32Array,
): number {
  if (!usesOrchard(block)) return 0
  const b = buildCameraBasis(view)
  const clampR = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x)
  let cursor = 0

  const pushTri = (
    p0x: number, p0y: number, p0z: number, u0: number, v0: number,
    p1x: number, p1y: number, p1z: number, u1: number, v1: number,
    p2x: number, p2y: number, p2z: number, u2: number, v2: number,
    r: number, g: number, bl: number, a: number, quadMode: number,
  ) => {
    if (cursor + 30 > out.length) return
    const rr = r / 255, gg = g / 255, bb = bl / 255
    out[cursor++] = p0x; out[cursor++] = p0y; out[cursor++] = p0z
    out[cursor++] = u0; out[cursor++] = v0
    out[cursor++] = rr; out[cursor++] = gg; out[cursor++] = bb; out[cursor++] = a; out[cursor++] = quadMode
    out[cursor++] = p1x; out[cursor++] = p1y; out[cursor++] = p1z
    out[cursor++] = u1; out[cursor++] = v1
    out[cursor++] = rr; out[cursor++] = gg; out[cursor++] = bb; out[cursor++] = a; out[cursor++] = quadMode
    out[cursor++] = p2x; out[cursor++] = p2y; out[cursor++] = p2z
    out[cursor++] = u2; out[cursor++] = v2
    out[cursor++] = rr; out[cursor++] = gg; out[cursor++] = bb; out[cursor++] = a; out[cursor++] = quadMode
  }

  const pushQuad = (
    p0x: number, p0y: number, p0z: number,
    p1x: number, p1y: number, p1z: number,
    p2x: number, p2y: number, p2z: number,
    p3x: number, p3y: number, p3z: number,
    r: number, g: number, bl: number, a: number, quadMode: number,
  ) => {
    pushTri(p0x, p0y, p0z, 0, 0, p1x, p1y, p1z, 1, 0, p2x, p2y, p2z, 1, 1, r, g, bl, a, quadMode)
    pushTri(p0x, p0y, p0z, 0, 0, p2x, p2y, p2z, 1, 1, p3x, p3y, p3z, 0, 1, r, g, bl, a, quadMode)
  }

  if (mode === 'Day' || mode === 'Dusk') {
    const light = sky.view.light
    const lLen = Math.hypot(light[0]!, light[1]!, light[2]!) || 1
    const dx = -light[0]! / lLen, dy = -light[1]! / lLen, dz = -light[2]! / lLen
    if (dz > 0.05 && dy < -0.05) {
      const apt = sectorExtents(block, 'apartment', { x0: -10, z0: 4, x1: 0, z1: 12, floor: 3.2, ceiling: 6.2 })
      const aptPortals = block.portals.filter(p => (p.from === 'apartment' || p.to === 'apartment') && p.kind === 'window')
      const isDay = mode === 'Day'
      const beamR = 255, beamG = isDay ? 226 : 190, beamB = isDay ? 178 : 138
      const beamAlpha = isDay ? 0.13 : 0.11
      const windows: readonly (readonly [number, number, number, number, number])[] =
        aptPortals.length > 0
          ? aptPortals.map(p => [Math.min(p.a[0], p.b[0]), Math.max(p.a[0], p.b[0]), (p.a[1] + p.b[1]) * 0.5, p.bottom, p.top])
          : DEFAULT_APT_WINDOWS
      const floorLim = apt.floor + 0.04
      const xMin = apt.x0 + 0.1, xMax = apt.x1 - 0.1, zMax = apt.z1 - 0.15
      const invNegDy = 1 / Math.max(0.05, -dy)
      for (const w of windows) {
        const wx0 = w[0] + 0.06, wx1 = w[1] - 0.06, wz = w[2] + 0.05, wy0 = w[3], wy1 = w[4]
        const wyMid = (wy0 + wy1) * 0.5, wxMid = (wx0 + wx1) * 0.5
        const tZMax = Math.min(2.8, Math.max(0.2, (zMax - wz) / dz))
        const yU = wy1 - 0.18, tU = Math.min(tZMax, Math.max(0.2, (yU - floorLim) * invNegDy))
        pushQuad(wx0, yU, wz, wx1, yU, wz, clampR(wx1 + dx * tU, xMin, xMax), yU + dy * tU, wz + dz * tU, clampR(wx0 + dx * tU, xMin, xMax), yU + dy * tU, wz + dz * tU, beamR, beamG, beamB, beamAlpha, 0)
        const yL = wyMid - 0.15, tL = Math.min(tZMax, Math.max(0.2, (yL - floorLim) * invNegDy))
        pushQuad(wx0, yL, wz, wx1, yL, wz, clampR(wx1 + dx * tL, xMin, xMax), yL + dy * tL, wz + dz * tL, clampR(wx0 + dx * tL, xMin, xMax), yL + dy * tL, wz + dz * tL, beamR, beamG, beamB, beamAlpha * 0.85, 0)
        const tS = Math.min(tZMax, Math.max(0.2, (wy0 + 0.15 - floorLim) * invNegDy))
        const endX = clampR(wxMid + dx * tS, xMin, xMax), endZ = wz + dz * tS
        pushQuad(wxMid, wy0 + 0.15, wz, wxMid, wy1 - 0.15, wz, endX, Math.max(floorLim, wy1 - 0.15 + dy * tS), endZ, endX, Math.max(floorLim, wy0 + 0.15 + dy * tS), endZ, beamR, beamG, beamB, beamAlpha * 0.72, 0)
      }
    }
  }

  if (mode === 'Dusk' || mode === 'Night' || mode === 'Rain' || mode === 'Fog') {
    if (spillEnabled) {
      const grocery = sectorExtents(block, 'grocery', { x0: -10, z0: 4, x1: 0, z1: 12, floor: 0.12, ceiling: 3 })
      const laundry = sectorExtents(block, 'laundry', { x0: 2, z0: 4, x1: 12, z1: 12, floor: 0.12, ceiling: 3 })
      const doorG = pieceBounds(block, 'door-grocery', [grocery.x1 - 3.8, grocery.floor, grocery.z0 - 0.04, grocery.x1 - 2.2, grocery.floor + 2.28, grocery.z0 + 0.04])
      const doorL = pieceBounds(block, 'door-laundry', [laundry.x0 + 3.2, laundry.floor, laundry.z0 - 0.04, laundry.x0 + 4.8, laundry.floor + 2.28, laundry.z0 + 0.04])
      const doorAlpha = mode === 'Night' ? 0.14 : mode === 'Fog' ? 0.12 : mode === 'Dusk' ? 0.11 : 0.10
      for (const d of [
        { id: 'door-grocery', bounds: doorG, r: 255, g: 214, b: 152 },
        { id: 'door-laundry', bounds: doorL, r: 216, g: 238, b: 255 },
      ]) {
        const slide = doorSlideX(world, d.id, d.bounds)
        if (slide.offset <= 0.15) continue
        const rb = d.bounds
        const gx0 = slide.dx >= 0 ? rb[0] : Math.max(rb[0], rb[3] - slide.offset)
        const gx1 = slide.dx >= 0 ? Math.min(rb[3], rb[0] + slide.offset) : rb[3]
        const gcx = (gx0 + gx1) * 0.5
        const dz = (rb[2] + rb[5]) * 0.5 - 0.04
        const topY = rb[4] - 0.12, botY = 0.04, outZ = dz - 2.25
        pushQuad(gx0, topY, dz, gx1, topY, dz, gx1 + 0.42, botY, outZ, gx0 - 0.42, botY, outZ, d.r, d.g, d.b, doorAlpha, 0)
        pushQuad(gcx, rb[1] + 0.05, dz, gcx, topY, dz, gcx, botY + 0.25, outZ, gcx, botY, outZ, d.r, d.g, d.b, doorAlpha * 0.72, 0)
      }
    }

    const haloAlpha = mode === 'Fog' ? 0.18 : mode === 'Night' ? 0.16 : mode === 'Rain' ? 0.13 : 0.11
    const coneAlpha = mode === 'Fog' ? 0.16 : mode === 'Night' ? 0.13 : mode === 'Rain' ? 0.10 : 0.09
    const lampBounds = pieceBounds(block, 'lamp-central', DEFAULT_LAMP_BOUNDS)
    const lampHx = (lampBounds[0] + lampBounds[3]) * 0.5
    const lampHy = lampBounds[4] - 0.15
    const lampHz = (lampBounds[2] + lampBounds[5]) * 0.5 - 1.24
    const lampR = mode === 'Fog' || mode === 'Night' ? 1.35 : 1.05

    const pushHalo = (cx: number, cy: number, cz: number, rad: number, r: number, g: number, bl: number, a: number) => {
      const rx = b.rx * rad, rz = b.rz * rad, ux = b.ux * rad, uy = b.uy * rad, uz = b.uz * rad
      pushQuad(cx - rx - ux, cy - uy, cz - rz - uz, cx + rx - ux, cy - uy, cz + rz - uz, cx + rx + ux, cy + uy, cz + rz + uz, cx - rx + ux, cy + uy, cz - rz + uz, r, g, bl, a, 1)
    }
    const pushCone = (tx: number, ty: number, tz: number, botY: number, tr: number, br: number, r: number, g: number, bl: number, a: number) => {
      pushQuad(tx - b.rx * tr, ty, tz - b.rz * tr, tx + b.rx * tr, ty, tz + b.rz * tr, tx + b.rx * br, botY, tz + b.rz * br, tx - b.rx * br, botY, tz - b.rz * br, r, g, bl, a, 0)
    }

    pushHalo(lampHx, lampHy, lampHz, lampR, 255, 200, 118, haloAlpha)
    pushCone(lampHx, lampHy, lampHz, 0.04, 0.28, 1.85, 255, 198, 114, coneAlpha)

    for (let i = 0; i < sceneLights.length; i++) {
      const l = sceneLights[i]!
      if (l.role === 'any' && l.coneDown === 0.25) {
        pushHalo(l.x, l.y, l.z, 0.85, l.r, l.g, l.b, haloAlpha * 0.75)
        pushCone(l.x, l.y, l.z, 0.08, 0.20, 1.15, l.r, l.g, l.b, coneAlpha * 0.65)
      } else if (l.role === 'outside' && l.coneDown === 0.45) {
        pushHalo(l.x, l.y, l.z, 0.68, l.r, l.g, l.b, haloAlpha * 0.62)
      }
    }
  }

  return cursor / 10
}

export interface PackedWeatherUniforms {
  roofs: Float32Array
  roofCount: number
  openingsA: Float32Array
  openingsB: Float32Array
  openingCount: number
  trainHead: number
  trackY: number
  trackZ: number
  lampCx: number
}

const NO_ACCENTS: PackedWeatherUniforms = {
  roofs: new Float32Array(40 * 4), roofCount: 0,
  openingsA: new Float32Array(12 * 4), openingsB: new Float32Array(12 * 4), openingCount: 0,
  trainHead: 0, trackY: 0, trackZ: 0, lampCx: 0,
}

/** Extract GPU uniform arrays matching `weather()` pointTerm shelters, trainShadow, and doorway spill. */
export function packWeatherUniforms(
  block: WorldBlock,
  world: Pick<World, 'tick' | 'transform'>,
): PackedWeatherUniforms {
  if (!usesOrchard(block)) return NO_ACCENTS
  const trainX = (world.tick / 12 + 28) % 84 - 28
  const head = trainX + 12
  const rail = block.sectors.find(s => s.kind === 'rail')!
  const trackY = rail.floor
  const trackZ = rail.loop.reduce((n, p) => n + p[1], 0) / rail.loop.length

  const roofs = new Float32Array(20 * 4)
  const roofY = new Float32Array(20)
  let roofCount = 0
  const pushRoof = (x0: number, z0: number, x1: number, z1: number, topY: number) => {
    if (roofCount >= 20) return
    const o = roofCount * 4
    roofs[o] = x0; roofs[o + 1] = z0; roofs[o + 2] = x1; roofs[o + 3] = z1
    roofY[roofCount] = topY
    roofCount++
  }

  for (const s of block.sectors) {
    if (s.kind === 'outside') continue
    const xs = s.loop.map(p => p[0]), zs = s.loop.map(p => p[1])
    const x = Math.min(...xs), X = Math.max(...xs), z = Math.min(...zs), Z = Math.max(...zs)
    if (s.kind === 'facade') {
      pushRoof(x, z, (x + X) / 2, Z, 9.27)
      pushRoof((x + X) / 2, z, X, Z, 6.27)
    } else if (s.kind === 'rail') {
      pushRoof(x, z, X, Z, s.floor)
    } else if (s.id === 'apartment' || s.id === 'laundry' || s.id === 'vestibule') {
      const top = s.id === 'laundry' ? 9.6 : s.ceiling + 3
      pushRoof(x, z, X, s.id === 'vestibule' ? 12 : Z, top)
    }
  }
  for (const p of block.pieces) {
    if (p.kind !== 'canopy' && p.id !== 'bus-stop') continue
    const t = world.transform(p.id)
    if (!t) continue
    const [x, , z, X, Y, Z] = p.bounds
    pushRoof(x + t[12]!, z + t[14]!, X + t[12]!, Z + t[14]!, Y + t[13]!)
  }
  pushRoof(head - 20, trackZ - 1.42, head, trackZ + 1.42, trackY + 3.55)

  // Pack topY into w? We need 5 floats per roof -> pack into 2 vec4s? No, use 1 vec4 + store topY in separate float? Wait: store roofBounds vec4 + topY in openings or separate float[20] uniform! Even simpler: keep roofsPacked = Float32Array(20 * 4) AND wait, we can return roofTops separately! Actually let's embed roofTop in a second uniform vec4 or pack both cleanly.
  const combinedRoofs = new Float32Array(40 * 4)
  for (let i = 0; i < roofCount; i++) {
    combinedRoofs[i * 4] = roofs[i * 4]!
    combinedRoofs[i * 4 + 1] = roofs[i * 4 + 1]!
    combinedRoofs[i * 4 + 2] = roofs[i * 4 + 2]!
    combinedRoofs[i * 4 + 3] = roofY[i]!
    combinedRoofs[(20 + i) * 4] = roofs[i * 4 + 3]!
  }

  const openingPortals = block.portals.filter(p => p.from === 'sidewalk' && (p.kind === 'door' || p.kind === 'window'))
  const openingCount = Math.min(12, openingPortals.length)
  const openingsA = new Float32Array(12 * 4)
  const openingsB = new Float32Array(12 * 4)
  const roomToId = (room: string) => (room === 'grocery' ? 1 : room === 'laundry' ? 2 : room === 'apartment' ? 3 : 0)
  for (let i = 0; i < openingCount; i++) {
    const p = openingPortals[i]!
    const offset = p.piece ? world.transform(p.piece) : undefined
    const o = i * 4
    openingsA[o] = Math.min(p.a[0], p.b[0])
    openingsA[o + 1] = Math.max(p.a[0], p.b[0])
    openingsA[o + 2] = p.a[1]
    openingsA[o + 3] = roomToId(p.to)
    openingsB[o] = p.bottom
    openingsB[o + 1] = p.top
    openingsB[o + 2] = p.kind === 'door' ? (offset?.[12] ?? 0) : -999
    openingsB[o + 3] = offset === null ? 1 : 0
  }

  return {
    roofs: combinedRoofs,
    roofCount,
    openingsA,
    openingsB,
    openingCount,
    trainHead: head,
    trackY,
    trackZ,
    lampCx: 12.75,
  }
}

export type { GlCastBridge }
