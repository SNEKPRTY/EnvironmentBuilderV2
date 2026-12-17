import type { View3d } from '@automataframework/splat/browser'
import type { World } from '@portable-scene/player'
import type { MaterialProvider, MaterialSampleInput } from '../automata/materials.ts'
import type { CompiledSurfaces, SurfaceQuad, SurfaceTri, Vec3 } from '../surfaces.ts'
import type { weather } from '../weather.ts'
import { sampleSunShadow, type SunShadowMap } from './shadows.ts'
import { evalSceneLights, type ScenePointLight } from './scene-lights.ts'
import { sampleSectorAo, type SectorOcclusionIndex } from './sector-occlusion.ts'

export type SkyState = ReturnType<typeof weather>
export type SurfaceDebugMode = 'hybrid' | 'splats' | 'surfaces' | 'material' | 'depth' | 'normal'

export interface SurfaceRenderOptions {
  textureScale?: number
  reliefStrength?: number
  rgbSigns?: boolean
  cutawayLayer?: number
  hideCeilings?: boolean
  debugMode?: SurfaceDebugMode
  shadowMap?: SunShadowMap
  sceneLights?: readonly ScenePointLight[]
  occlusion?: SectorOcclusionIndex
}

export interface BackdropBuffer {
  data: Uint8ClampedArray
  depth: Float32Array
  materialIds: Int16Array
}

interface ClipVert {
  cx: number
  cy: number
  cz: number
  u: number
  v: number
  wx: number
  wy: number
  wz: number
}

interface CameraBasis {
  w: number
  h: number
  ortho: boolean
  f: number
  eye: readonly number[]
  fx: number
  fy: number
  fz: number
  rx: number
  rz: number
  ux: number
  uy: number
  uz: number
}

const Z_NEAR = 0.05
const clamp = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const smooth = (x: number) => x * x * (3 - 2 * x)

function hashInt01(i: number): number {
  let n = Math.imul(i, 1597334677) ^ 0x9e3779b9
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d)
  return ((n ^ (n >>> 15)) >>> 0) / 4294967295
}

/** Compute stepped cel diffuse lighting into `out` with sky-to-ground hemisphere bounce and shadowable sun key. */
export function celLightingOut(
  nx: number,
  ny: number,
  nz: number,
  lx: number,
  ly: number,
  lz: number,
  ambient: number,
  keyGain: number,
  inside: boolean,
  out: [number, number, number],
  sunVis = 1,
): void {
  const ndotl = nx * lx + ny * ly + nz * lz
  const isCeil = inside && ny < -0.5
  const up = clamp(ny)
  const down = clamp(-ny)

  let hemi: number
  let fillR: number
  let fillG: number
  let fillB: number
  if (inside) {
    if (isCeil) {
      hemi = 0.96
      fillR = 1.0
      fillG = 0.98
      fillB = 0.94
    } else {
      hemi = 0.88 + 0.12 * ny + 0.04 * down
      fillR = 0.95 + 0.04 * down - 0.01 * up
      fillG = 0.92 + 0.03 * down
      fillB = 1.01 - 0.06 * down + 0.015 * up
    }
  } else {
    hemi = 0.74 + 0.26 * ny + 0.08 * down
    fillR = 0.92 - 0.015 * up + 0.085 * down
    fillG = 0.89 + 0.005 * up + 0.045 * down
    fillB = 1.03 + 0.03 * up - 0.11 * down
  }

  let keyStep = isCeil ? 0.34 : 0
  let kr = fillR
  let kg = fillG
  let kb = fillB
  let directSun = false
  if (ndotl > 0.50) {
    keyStep = 1.0
    kr = 1.18
    kg = 1.08
    kb = 0.81
    directSun = true
  } else if (ndotl > 0.15) {
    keyStep = 0.78
    kr = 1.17
    kg = 1.07
    kb = 0.82
    directSun = true
  } else if (ndotl > 0) {
    keyStep = 0.42
    kr = 1.04
    kg = 1.03
    kb = 0.96
    directSun = true
  } else if (ndotl > -0.35) {
    keyStep = Math.max(keyStep, 0.12)
  }

  const amb = ambient * hemi
  const effStep = directSun ? keyStep * sunVis : keyStep
  const keyTerm = (1 - ambient * 0.65) * effStep * keyGain * 0.54
  out[0] = amb * fillR + keyTerm * kr
  out[1] = amb * fillG + keyTerm * kg
  out[2] = amb * fillB + keyTerm * kb
}

/** Compute an orthonormal tangent/bitangent basis `[tx, ty, tz, bx, by, bz]` from triangle 3D verts & UVs. */
export function computeTangentBasis(
  p0x: number,
  p0y: number,
  p0z: number,
  p1x: number,
  p1y: number,
  p1z: number,
  p2x: number,
  p2y: number,
  p2z: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  u2: number,
  v2: number,
  nx: number,
  ny: number,
  nz: number,
  out: Float32Array,
): void {
  const e1x = p1x - p0x
  const e1y = p1y - p0y
  const e1z = p1z - p0z
  const e2x = p2x - p0x
  const e2y = p2y - p0y
  const e2z = p2z - p0z
  const du1 = u1 - u0
  const dv1 = v1 - v0
  const du2 = u2 - u0
  const dv2 = v2 - v0
  const det = du1 * dv2 - dv1 * du2

  if (Math.abs(det) > 1e-8) {
    const invDet = 1 / det
    const rawTx = (e1x * dv2 - e2x * dv1) * invDet
    const rawTy = (e1y * dv2 - e2y * dv1) * invDet
    const rawTz = (e1z * dv2 - e2z * dv1) * invDet
    const rawBx = (e2x * du1 - e1x * du2) * invDet
    const rawBy = (e2y * du1 - e1y * du2) * invDet
    const rawBz = (e2z * du1 - e1z * du2) * invDet

    const tDotN = rawTx * nx + rawTy * ny + rawTz * nz
    const tx = rawTx - nx * tDotN
    const ty = rawTy - ny * tDotN
    const tz = rawTz - nz * tDotN
    const tLen = Math.hypot(tx, ty, tz)
    if (tLen > 1e-6) {
      const utx = tx / tLen
      const uty = ty / tLen
      const utz = tz / tLen
      const cx = ny * utz - nz * uty
      const cy = nz * utx - nx * utz
      const cz = nx * uty - ny * utx
      const sign = cx * rawBx + cy * rawBy + cz * rawBz < 0 ? -1 : 1
      out[0] = utx
      out[1] = uty
      out[2] = utz
      out[3] = cx * sign
      out[4] = cy * sign
      out[5] = cz * sign
      return
    }
  }

  // Fallback orthonormal tangent basis when UVs are degenerate
  const refX = Math.abs(ny) < 0.9 ? 0 : 1
  const refY = Math.abs(ny) < 0.9 ? 1 : 0
  const rx = refY * nz
  const ry = -refX * nz
  const rz = refX * ny - refY * nx
  const rLen = Math.hypot(rx, ry, rz) || 1
  const utx = rx / rLen
  const uty = ry / rLen
  const utz = rz / rLen
  out[0] = utx
  out[1] = uty
  out[2] = utz
  out[3] = ny * utz - nz * uty
  out[4] = nz * utx - nx * utz
  out[5] = nx * uty - ny * utx
}

/** Perturb unit normal `(nx, ny, nz)` by tangent bump slope `[bu, bv]`, orthonormalizing `(T, B)` if curved. */
export function perturbNormal(
  nx: number,
  ny: number,
  nz: number,
  tx: number,
  ty: number,
  tz: number,
  bx: number,
  by: number,
  bz: number,
  bu: number,
  bv: number,
  out: [number, number, number],
): void {
  if (bu === 0 && bv === 0) {
    out[0] = nx
    out[1] = ny
    out[2] = nz
    return
  }
  let ptx = tx
  let pty = ty
  let ptz = tz
  let pbx = bx
  let pby = by
  let pbz = bz
  const tDotN = tx * nx + ty * ny + tz * nz
  if (Math.abs(tDotN) > 1e-4) {
    ptx -= nx * tDotN
    pty -= ny * tDotN
    ptz -= nz * tDotN
    const tl = Math.hypot(ptx, pty, ptz) || 1
    ptx /= tl
    pty /= tl
    ptz /= tl
  }
  const bDotN = bx * nx + by * ny + bz * nz
  if (Math.abs(bDotN) > 1e-4) {
    pbx -= nx * bDotN
    pby -= ny * bDotN
    pbz -= nz * bDotN
    const bl = Math.hypot(pbx, pby, pbz) || 1
    pbx /= bl
    pby /= bl
    pbz /= bl
  }
  const gx = nx - bu * ptx - bv * pbx
  const gy = ny - bu * pty - bv * pby
  const gz = nz - bu * ptz - bv * pbz
  const gl = Math.hypot(gx, gy, gz) || 1
  out[0] = gx / gl
  out[1] = gy / gl
  out[2] = gz / gl
}

/** Analytic architectural AO for wall-floor seams, intact canopy shadow, and viaduct underside. */
export function architecturalAo(wx: number, wy: number, wz: number, ny: number, canopyIntact: boolean): number {
  let ao = 1.0
  if (Math.abs(ny) < 0.5 && wy >= 0 && wy < 0.22) {
    ao *= 0.88 + 0.12 * (wy / 0.22)
  }
  if (ny > 0.5 && wy < 0.2 && wx > -10 && wx < 35 && wz > 3.55 && wz < 4.05) {
    ao *= 0.78 + 0.22 * ((4.05 - wz) / 0.50)
  }
  if (canopyIntact && wx >= -8.1 && wx <= -3.9 && wy < 2.68 && wz >= 1.9 && wz <= 4.08) {
    const fx = smooth(clamp(Math.min(wx + 8.1, -3.9 - wx) / 0.35))
    const fz = smooth(clamp((wz - 1.9) / 0.35))
    const fy = smooth(clamp((2.68 - wy) / 0.35))
    ao *= 1 - 0.28 * fx * fz * fy
  }
  if (wz >= -7.4 && wz <= -1.6 && wy < 0.35) {
    const fs = smooth(clamp((-1.6 - wz) / 0.65))
    const fn = smooth(clamp((wz + 7.4) / 0.40))
    ao *= 1 - 0.22 * fs * fn
  }
  return Math.max(0.68, ao)
}

/** Smooth vertical grounding gradient: exterior sidewalk splash & cornice overhang; interior floor/ceiling coves. */
export function verticalGrounding(
  wy: number,
  ny: number,
  inside: boolean,
  yBot: number,
  yTop: number,
): number {
  if (Math.abs(ny) >= 0.5) return 1.0
  let g = 1.0
  if (inside) {
    const floorY = Number.isFinite(yBot) ? yBot : wy < 2.5 ? 0.12 : 3.2
    const ceilY = Number.isFinite(yTop) ? yTop : wy < 3.1 ? 3.0 : 6.2
    if (wy >= floorY && wy - floorY < 0.32) {
      g *= 0.86 + 0.14 * smooth(clamp((wy - floorY) / 0.32))
    }
    if (wy <= ceilY && ceilY - wy < 0.28) {
      g *= 0.89 + 0.11 * smooth(clamp((ceilY - wy) / 0.28))
    }
  } else {
    if (wy >= 0 && wy < 0.45) {
      g *= 0.84 + 0.16 * smooth(clamp(wy / 0.45))
    }
    if (Number.isFinite(yTop) && wy <= yTop && yTop - wy < 0.35) {
      g *= 0.87 + 0.13 * smooth(clamp((yTop - wy) / 0.35))
    }
  }
  return g
}

/** Directional studio softbox + cool side-reflector + view Fresnel specular response per material. */
export function studioSpecular(
  material: string,
  pnx: number,
  pny: number,
  pnz: number,
  vx: number,
  vy: number,
  vz: number,
  lx: number,
  ly: number,
  lz: number,
  keyGain: number,
  mul: number,
  wet: boolean,
  dusk: boolean,
  out: [number, number, number],
  roughness?: number,
  sunVis = 1,
): void {
  const z = Math.abs(pnz)
  const h = clamp(-0.272 * pnx + 0.385 * pny + 0.882 * z)
  const h2 = h * h
  const h4 = h2 * h2
  const h8 = h4 * h4
  const h16 = h8 * h8
  const h32 = h16 * h16
  const side = clamp(0.89 * pnx + 0.18 * pny + 0.417 * z)
  const side4 = side * side * side * side
  const side8 = side4 * side4
  const ndotv = clamp(pnx * vx + pny * vy + pnz * vz)
  const fresnel = Math.pow(1 - ndotv, 3)

  let hx = lx + vx
  let hy = ly + vy
  let hz = lz + vz
  const hLen = Math.hypot(hx, hy, hz) || 1
  hx /= hLen
  hy /= hLen
  hz /= hLen
  const ndoth = clamp(pnx * hx + pny * hy + pnz * hz)
  const ndotl = pnx * lx + pny * ly + pnz * lz
  const keyVis = (ndotl > -0.05 ? clamp((ndotl + 0.05) * 4) : 0) * clamp(keyGain / 1.35) * (dusk ? 0.55 : 1) * mul
  const sunKeyVis = keyVis * sunVis
  const fillVis = (dusk ? 0.45 : 1) * mul

  if (material === 'steel') {
    const sun = Math.pow(ndoth, 28) * 34 * sunKeyVis
    const box = (14 * h8 + 32 * h32) * keyVis
    const rim = (12 * side8 + 18 * fresnel) * fillVis
    out[0] = sun + box + rim * 0.86
    out[1] = sun * 0.98 + box * 0.99 + rim * 0.94
    out[2] = sun * 0.94 + box * 0.97 + rim * 1.06
    return
  }
  if (material === 'shutter') {
    const sun = Math.pow(ndoth, 24) * 32 * sunKeyVis
    const box = (18 * h8 + 30 * h32) * keyVis
    const rim = (11 * side8 + 15 * fresnel) * fillVis
    out[0] = sun + box + rim * 0.88
    out[1] = sun * 0.98 + box * 0.99 + rim * 0.95
    out[2] = sun * 0.95 + box * 0.98 + rim * 1.05
    return
  }
  if (material === 'tile') {
    const sun = Math.pow(ndoth, 36) * 24 * sunKeyVis
    const box = (10 * h8 + 22 * h32) * keyVis
    const rim = (6 * side8 + 10 * fresnel) * fillVis
    out[0] = sun + box + rim * 0.90
    out[1] = sun + box + rim * 0.96
    out[2] = sun * 0.98 + box + rim * 1.04
    return
  }
  if (material === 'wood') {
    const sun = Math.pow(ndoth, 20) * 14 * sunKeyVis
    const box = (7 * h8 + 14 * h32) * keyVis
    const rim = (5 * side8 + 6 * fresnel) * fillVis
    out[0] = sun + box + rim * 0.92
    out[1] = sun * 0.96 + box * 0.96 + rim * 0.96
    out[2] = sun * 0.90 + box * 0.92 + rim * 1.02
    return
  }
  if (material === 'timber') {
    const box = 4 * h8 * keyVis
    const rim = 3 * side8 * fillVis
    out[0] = box + rim * 0.92
    out[1] = box * 0.96 + rim * 0.96
    out[2] = box * 0.92 + rim * 1.02
    return
  }
  if (material === 'glass') {
    const sun = Math.pow(ndoth, 48) * 90 * sunKeyVis
    const box = (18 * h8 + 44 * h32) * keyVis
    const rim = (14 * side8 + 24 * fresnel) * fillVis
    out[0] = sun + box + rim * 0.88
    out[1] = sun + box + rim * 0.96
    out[2] = sun * 1.02 + box * 1.02 + rim * 1.08
    return
  }
  if (wet && (material === 'asphalt' || material === 'concrete' || material === 'brick' || (roughness !== undefined && roughness < 0.24))) {
    const rEff = roughness ?? 0.36
    const gloss = clamp((0.24 - rEff) / 0.16)
    const exp = 28 + 72 * gloss
    const wSpec =
      Math.pow(ndoth, exp) * (14 + 34 * gloss) * sunKeyVis +
      (4 * h8 + (12 + 14 * gloss) * h32) * 0.5 * fillVis +
      (4 * side8 + (8 + 10 * gloss) * fresnel) * fillVis
    out[0] = wSpec * 0.90
    out[1] = wSpec * 0.95
    out[2] = wSpec * 1.04
    return
  }
  if (material === 'brick' || material === 'concrete' || material === 'asphalt') {
    const roughAtten = clamp(1.15 - (roughness ?? 0.85) * 0.25)
    const rim = (material === 'brick' ? 2.5 : 2.0) * side8 * fillVis * roughAtten
    out[0] = rim * 0.88
    out[1] = rim * 0.95
    out[2] = rim * 1.04
    return
  }
  if (material === 'fabric') {
    const sheen = 10 * Math.pow(1 - ndotv, 2) * fillVis
    out[0] = sheen * 0.94
    out[1] = sheen * 0.97
    out[2] = sheen * 1.03
    return
  }
  out[0] = 0
  out[1] = 0
  out[2] = 0
}

/** Blend Fresnel sky/storefront mirror reflection and water-film darkening inside organic wet puddles (`roughness < 0.24`). */
export function applyWetPuddleReflection(
  litR: number,
  litG: number,
  litB: number,
  roughness: number,
  wx: number,
  wz: number,
  nx: number,
  ny: number,
  nz: number,
  pnx: number,
  pny: number,
  pnz: number,
  vx: number,
  vy: number,
  vz: number,
  bgR: number,
  bgG: number,
  bgB: number,
  dusk: boolean,
  ptWarm: number,
  sceneR: number,
  sceneG: number,
  sceneB: number,
  out: [number, number, number],
): void {
  const puddleMix = smooth(clamp((0.24 - roughness) / 0.16))
  if (puddleMix <= 0.001) {
    out[0] = litR
    out[1] = litG
    out[2] = litB
    return
  }

  // Standing water flattens micro-bump toward upward geometric normal
  const wnx = pnx + (nx - pnx) * puddleMix * 0.88
  const wny = pny + (ny - pny) * puddleMix * 0.88
  const wnz = pnz + (nz - pnz) * puddleMix * 0.88
  const wnLen = Math.hypot(wnx, wny, wnz) || 1
  const rnx = wnx / wnLen
  const rny = wny / wnLen
  const rnz = wnz / wnLen

  const ndotv = clamp(rnx * vx + rny * vy + rnz * vz)
  const rvx = 2 * ndotv * rnx - vx
  const rvy = 2 * ndotv * rny - vy
  const rvz = 2 * ndotv * rnz - vz

  const horizonBand = Math.exp(-rvy * rvy * 14)
  const zenith = clamp(rvy * 1.5)
  let reflR = bgR * (0.78 + 0.16 * horizonBand - 0.08 * zenith) + 16 * horizonBand
  let reflG = bgG * (0.82 + 0.15 * horizonBand - 0.04 * zenith) + 18 * horizonBand
  let reflB = bgB * (0.90 + 0.12 * horizonBand + 0.04 * zenith) + 22 * horizonBand

  if (rvz > -0.1 && rvy < 0.55) {
    const sil = smooth(clamp((rvz + 0.1) / 0.4)) * smooth(clamp((0.55 - rvy) / 0.3))
    const facadeMask = smooth(clamp((4.5 - wz) / 5.0))
    reflR *= 1 - 0.32 * sil * facadeMask
    reflG *= 1 - 0.32 * sil * facadeMask
    reflB *= 1 - 0.26 * sil * facadeMask
    if (wx > -10 && wx < 28) {
      const bayWarm = wx < 0 || wx > 14 ? 1 : 0.25
      const bayCool = wx >= 1.5 && wx <= 12.5 ? 1 : 0.15
      const atmCyan = Math.exp(-Math.pow((wx + 1.2) / 1.4, 2))
      const bounceGain = (dusk ? 0.55 : 0.35) * sil * facadeMask
      reflR += (42 * bayWarm + 16 * bayCool + 12 * atmCyan) * bounceGain
      reflG += (30 * bayWarm + 28 * bayCool + 44 * atmCyan) * bounceGain
      reflB += (14 * bayWarm + 38 * bayCool + 46 * atmCyan) * bounceGain
    }
  }

  reflR = Math.min(255, reflR + sceneR * 0.42 + ptWarm * 0.22)
  reflG = Math.min(255, reflG + sceneG * 0.42 + ptWarm * 0.16)
  reflB = Math.min(255, reflB + sceneB * 0.42 + ptWarm * 0.06)

  const fresnel = 0.08 + 0.72 * Math.pow(1 - ndotv, 4)
  const reflWeight = puddleMix * fresnel
  const filmDarken = 1 - 0.26 * puddleMix
  out[0] = Math.min(255, litR * filmDarken * (1 - reflWeight) + reflR * reflWeight)
  out[1] = Math.min(255, litG * filmDarken * (1 - reflWeight) + reflG * reflWeight)
  out[2] = Math.min(255, litB * filmDarken * (1 - reflWeight) + reflB * reflWeight)
}

/**
 * Evaluate Schlick Fresnel glass shading with opposing sky + cityline horizon reflection,
 * UV frame-edge AO vignette, and crisp sun + sceneLights specular catchlights into `[r, g, b, alpha]`.
 */
export function shadeGlassPixel(
  baseR: number,
  baseG: number,
  baseB: number,
  opacity: number,
  wx: number,
  wy: number,
  wz: number,
  nx: number,
  ny: number,
  nz: number,
  vx: number,
  vy: number,
  vz: number,
  lx: number,
  ly: number,
  lz: number,
  keyGain: number,
  dusk: boolean,
  bgR: number,
  bgG: number,
  bgB: number,
  nu: number,
  nv: number,
  sceneLights: readonly ScenePointLight[] | undefined,
  out: [number, number, number, number],
): void {
  let gnx = nx
  let gny = ny
  let gnz = nz
  let dotNV = gnx * vx + gny * vy + gnz * vz
  if (dotNV < 0) {
    gnx = -gnx
    gny = -gny
    gnz = -gnz
    dotNV = -dotNV
  }
  const ndotv = clamp(dotNV)
  const fresnel = 0.06 + 0.56 * Math.pow(1 - ndotv, 4)

  const rvx = 2 * dotNV * gnx - vx
  const rvy = 2 * dotNV * gny - vy
  const rvz = 2 * dotNV * gnz - vz

  const az = rvx * 2.8 - rvz * 1.9
  const roofH = 0.03 + 0.13 * hashInt01(Math.floor(az * 3.6))
  const skyMix = smooth(clamp((rvy - 0.02) / 0.28))
  const horizonBand = Math.exp(-Math.pow((rvy - 0.03) * 8.5, 2))
  const skyR = bgR * 0.88 + 14 + (dusk ? 18 : 8) * horizonBand
  const skyG = bgG * 0.92 + 16 + (dusk ? 10 : 12) * horizonBand
  const skyB = Math.min(255, bgB * 1.04 + 22)
  const horR = dusk ? bgR * 0.62 + 88 : bgR * 0.54 + 104
  const horG = dusk ? bgG * 0.54 + 64 : bgG * 0.56 + 98
  const horB = dusk ? bgB * 0.66 + 68 : bgB * 0.60 + 92

  let envR = horR + (skyR - horR) * skyMix
  let envG = horG + (skyG - horG) * skyMix
  let envB = horB + (skyB - horB) * skyMix

  if (rvy < roofH) {
    const silMask = smooth(clamp((roofH - rvy) / 0.025))
    const lowFade = smooth(clamp((-rvy) / 0.18))
    const cityR = (bgR * 0.24 + 34) * (1 - 0.35 * lowFade)
    const cityG = (bgG * 0.25 + 36) * (1 - 0.35 * lowFade)
    const cityB = (bgB * 0.30 + 44) * (1 - 0.32 * lowFade)
    envR = envR * (1 - silMask) + cityR * silMask
    envG = envG * (1 - silMask) + cityG * silMask
    envB = envB * (1 - silMask) + cityB * silMask
  }

  const edgeDist = Math.min(clamp(nu), clamp(1 - nu), clamp(nv), clamp(1 - nv))
  const vignette = 0.80 + 0.20 * smooth(clamp(edgeDist / 0.09))

  let hx = lx + vx
  let hy = ly + vy
  let hz = lz + vz
  const hLen = Math.hypot(hx, hy, hz) || 1
  hx /= hLen
  hy /= hLen
  hz /= hLen
  const ndotl = gnx * lx + gny * ly + gnz * lz
  const ndoth = clamp(gnx * hx + gny * hy + gnz * hz)
  const sunCatch = ndotl > 0 ? Math.pow(ndoth, 72) * 165 * clamp(keyGain / 1.35) * (dusk ? 0.65 : 1) : 0

  let lSpecR = 0
  let lSpecG = 0
  let lSpecB = 0
  if (sceneLights && sceneLights.length > 0) {
    for (let i = 0; i < sceneLights.length; i++) {
      const l = sceneLights[i]!
      const rad = l.radius
      const dx = l.x - wx
      if (dx >= rad || dx <= -rad) continue
      const dy = l.y - wy
      if (dy >= rad || dy <= -rad) continue
      const dz = l.z - wz
      if (dz >= rad || dz <= -rad) continue
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 >= rad * rad || d2 < 1e-8) continue
      const d = Math.sqrt(d2)
      const invD = 1 / d
      const ldx = dx * invD
      const ldy = dy * invD
      const ldz = dz * invD
      if (gnx * ldx + gny * ldy + gnz * ldz <= 0) continue
      let lhx = ldx + vx
      let lhy = ldy + vy
      let lhz = ldz + vz
      const lhLen = Math.hypot(lhx, lhy, lhz) || 1
      lhx /= lhLen
      lhy /= lhLen
      lhz /= lhLen
      const lNdoth = clamp(gnx * lhx + gny * lhy + gnz * lhz)
      const fall = 1 - d / rad
      const specGain = Math.pow(lNdoth, 48) * fall * fall * l.intensity * 0.65
      lSpecR += l.r * specGain
      lSpecG += l.g * specGain
      lSpecB += l.b * specGain
    }
  }

  const tintScale = 1 - fresnel * 0.65
  const gr = Math.min(255, (baseR * 0.82 * tintScale + envR * fresnel + sunCatch * 1.04 + lSpecR) * vignette)
  const gg = Math.min(255, (baseG * 0.82 * tintScale + envG * fresnel + sunCatch * 0.99 + lSpecG) * vignette)
  const gb = Math.min(255, (baseB * 0.84 * tintScale + envB * fresnel + sunCatch * 0.94 + lSpecB) * vignette)
  const specBoost = clamp((sunCatch + (lSpecR + lSpecG + lSpecB) * 0.33) / 255)
  out[0] = gr
  out[1] = gg
  out[2] = gb
  out[3] = clamp(opacity + fresnel * 0.48 + specBoost * 0.35)
}

const MATERIAL_DEBUG_COLORS: Record<string, [number, number, number]> = {
  brick: [184, 78, 62],
  concrete: [164, 174, 178],
  asphalt: [78, 82, 92],
  stucco: [188, 168, 142],
  tile: [195, 224, 210],
  wood: [196, 128, 72],
  timber: [162, 114, 78],
  plaster: [232, 218, 198],
  steel: [94, 114, 134],
  shutter: [128, 138, 152],
  canvas: [224, 88, 66],
  glass: [108, 188, 236],
  fabric: [48, 162, 168],
}

export function buildCameraBasis(view: View3d): CameraBasis {
  const { width: w, height: h, eye, target } = view
  const ortho = view.orthographicHeight !== undefined
  const f = h / (view.orthographicHeight ?? 2 * Math.tan((view.fov ?? 0.7) / 2))
  const len = Math.hypot(target[0]! - eye[0]!, target[1]! - eye[1]!, target[2]! - eye[2]!)
  if (!Number.isFinite(len + f) || !len || !(w > 0 && h > 0 && f > 0)) {
    throw new Error('invalid camera')
  }
  const fx = (target[0]! - eye[0]!) / len
  const fy = (target[1]! - eye[1]!) / len
  const fz = (target[2]! - eye[2]!) / len
  const side = Math.hypot(fx, fz)
  const rx = side ? -fz / side : 1
  const rz = side ? fx / side : 0
  const ux = -rz * fy
  const uy = rz * fx - rx * fz
  const uz = rx * fy
  return { w, h, ortho, f, eye, fx, fy, fz, rx, rz, ux, uy, uz }
}

/** Exact projection parity with @automataframework/splat/browser project3d. */
export function projectPoint(view: View3d, p: Vec3): { sx: number; sy: number; cz: number } {
  const b = buildCameraBasis(view)
  const X = p[0] - b.eye[0]!
  const Y = p[1] - b.eye[1]!
  const Z = p[2] - b.eye[2]!
  const cz = X * b.fx + Y * b.fy + Z * b.fz
  const cx = X * b.rx + Z * b.rz
  const cy = X * b.ux + Y * b.uy + Z * b.uz
  const inv = b.ortho ? b.f : b.f / Math.max(0.03, cz)
  return {
    sx: b.w * 0.5 + inv * cx,
    sy: b.h * 0.5 - inv * cy,
    cz,
  }
}

function toClipVert(b: CameraBasis, p: Vec3, uv: [number, number]): ClipVert {
  const X = p[0] - b.eye[0]!
  const Y = p[1] - b.eye[1]!
  const Z = p[2] - b.eye[2]!
  return {
    cx: X * b.rx + Z * b.rz,
    cy: X * b.ux + Y * b.uy + Z * b.uz,
    cz: X * b.fx + Y * b.fy + Z * b.fz,
    u: uv[0],
    v: uv[1],
    wx: p[0],
    wy: p[1],
    wz: p[2],
  }
}

function lerpClip(a: ClipVert, b: ClipVert, t: number): ClipVert {
  return {
    cx: a.cx + (b.cx - a.cx) * t,
    cy: a.cy + (b.cy - a.cy) * t,
    cz: a.cz + (b.cz - a.cz) * t,
    u: a.u + (b.u - a.u) * t,
    v: a.v + (b.v - a.v) * t,
    wx: a.wx + (b.wx - a.wx) * t,
    wy: a.wy + (b.wy - a.wy) * t,
    wz: a.wz + (b.wz - a.wz) * t,
  }
}

function clipNear(tri: [ClipVert, ClipVert, ClipVert]): ClipVert[] {
  const out: ClipVert[] = []
  for (let i = 0; i < 3; i++) {
    const a = tri[i]!
    const b = tri[(i + 1) % 3]!
    const aIn = a.cz >= Z_NEAR
    const bIn = b.cz >= Z_NEAR
    if (aIn) out.push(a)
    if (aIn !== bIn) {
      const t = (Z_NEAR - a.cz) / (b.cz - a.cz)
      out.push(lerpClip(a, b, t))
    }
  }
  return out
}

function transformPointInto(t: readonly number[], p: Vec3, out: [number, number, number]): void {
  out[0] = t[0]! * p[0] + t[4]! * p[1] + t[8]! * p[2] + t[12]!
  out[1] = t[1]! * p[0] + t[5]! * p[1] + t[9]! * p[2] + t[13]!
  out[2] = t[2]! * p[0] + t[6]! * p[1] + t[10]! * p[2] + t[14]!
}

function transformNormalInto(t: readonly number[], n: Vec3, out: [number, number, number]): void {
  const nx = t[0]! * n[0] + t[4]! * n[1] + t[8]! * n[2]
  const ny = t[1]! * n[0] + t[5]! * n[1] + t[9]! * n[2]
  const nz = t[2]! * n[0] + t[6]! * n[1] + t[10]! * n[2]
  const l = Math.hypot(nx, ny, nz) || 1
  out[0] = nx / l
  out[1] = ny / l
  out[2] = nz / l
}

const MATERIAL_LIST = Object.keys(MATERIAL_DEBUG_COLORS)
const MATERIAL_INDEX = new Map(MATERIAL_LIST.map((k, i) => [k, i]))

function weatherRoleOf(q: Pick<SurfaceQuad, 'role' | 'sector' | 'exposure'>): 'track' | 'outside' | 'inside' | 'shop' | 'other' {
  if (q.exposure) return q.exposure
  if (q.sector === 'rail') return 'track'
  if (['street', 'sidewalk', 'west', 'east', 'rear', 'courtyard', 'passage', 'alley'].includes(q.sector)) return 'outside'
  if (['grocery', 'laundry', 'apartment', 'landing', 'vestibule'].includes(q.sector) || q.sector.startsWith('stair')) {
    return q.role === 'sign' || q.role === 'canopy' ? 'shop' : 'inside'
  }
  return 'other'
}

interface SurfaceSortEntry {
  isQuad: boolean
  meta: SurfaceQuad | SurfaceTri
  v0: Vec3
  v1: Vec3
  v2: Vec3
  v3: Vec3
  n: Vec3
  tv0: [number, number, number]
  tv1: [number, number, number]
  tv2: [number, number, number]
  tv3: [number, number, number]
  tn: [number, number, number]
  yBot: number
  yTop: number
}

const tanScratch = new Float32Array(6)
const normScratch: [number, number, number] = [0, 1, 0]
const celScratch: [number, number, number] = [1, 1, 1]
const specScratch: [number, number, number] = [0, 0, 0]
const sceneLightScratch: [number, number, number] = [0, 0, 0]
const puddleOutScratch: [number, number, number] = [0, 0, 0]
const glassOutScratch: [number, number, number, number] = [0, 0, 0, 0]
const glassV0Scratch: [number, number, number] = [0, 0, 0]
const glassV1Scratch: [number, number, number] = [0, 0, 0]
const glassV2Scratch: [number, number, number] = [0, 0, 0]
const glassV3Scratch: [number, number, number] = [0, 0, 0]
const glassNormScratch: [number, number, number] = [0, 0, 1]
const activeLightsScratch: ScenePointLight[] = []
const surfacePoolScratch: SurfaceSortEntry[] = []
let surfaceOrderScratch = new Int32Array(0)
let surfaceMinCzScratch = new Float32Array(0)

function ensureSurfaceSortSlot(index: number, fallbackMeta: SurfaceQuad | SurfaceTri, dummyVert: Vec3): SurfaceSortEntry {
  if (index >= surfaceOrderScratch.length) {
    const nextCap = Math.max(index + 1, surfaceOrderScratch.length * 2, 256)
    const nextOrder = new Int32Array(nextCap)
    const nextCz = new Float32Array(nextCap)
    if (surfaceOrderScratch.length > 0) {
      nextOrder.set(surfaceOrderScratch)
      nextCz.set(surfaceMinCzScratch)
    }
    surfaceOrderScratch = nextOrder
    surfaceMinCzScratch = nextCz
    while (surfacePoolScratch.length < nextCap) {
      surfacePoolScratch.push({
        isQuad: true,
        meta: fallbackMeta,
        v0: dummyVert,
        v1: dummyVert,
        v2: dummyVert,
        v3: dummyVert,
        n: dummyVert,
        tv0: [0, 0, 0],
        tv1: [0, 0, 0],
        tv2: [0, 0, 0],
        tv3: [0, 0, 0],
        tn: [0, 0, 1],
        yBot: NaN,
        yTop: NaN,
      })
    }
  }
  return surfacePoolScratch[index]!
}

/** Zero-GC stable front-to-back sort on `order[left..right]` by `minCz`, breaking exact ties by insertion index. */
function sortFrontToBack(order: Int32Array, minCz: Float32Array, left: number, right: number): void {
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
      if (left < j) sortFrontToBack(order, minCz, left, j)
      left = i
    } else {
      if (i < right) sortFrontToBack(order, minCz, i, right)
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

/** Populate `out` without allocation using only active point lights whose sphere overlaps the world AABB. */
function cullLightsForAabb(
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

export function renderBackdrop(
  view: View3d,
  surfaces: CompiledSurfaces,
  world: Pick<World, 'transform' | 'snapshot'>,
  sky: SkyState,
  materials: MaterialProvider,
  options: SurfaceRenderOptions = {},
): BackdropBuffer {
  const b = buildCameraBasis(view)
  const size = b.w * b.h
  const data = new Uint8ClampedArray(size * 4)
  const depth = new Float32Array(size).fill(Infinity)
  const materialIds = new Int16Array(size).fill(-1)
  const bg = view.background
  new Uint32Array(data.buffer).fill(0xff000000 | ((bg & 255) << 16) | (bg & 65280) | (bg >> 16))

  if (options.debugMode === 'splats') return { data, depth, materialIds }

  const light = sky.view.light
  const lightLen = Math.hypot(light[0]!, light[1]!, light[2]!) || 1
  const lx = light[0]! / lightLen, ly = light[1]! / lightLen, lz = light[2]! / lightLen
  const ambient = sky.view.ambient
  const keyGain = sky.keyGain
  const haze = view.haze ?? sky.view.haze
  const bgR = (bg >> 16) & 255
  const bgG = (bg >> 8) & 255
  const bgB = bg & 255
  const texScale = options.textureScale ?? 0.5
  const relief = options.reliefStrength ?? 1.0
  const rgbSigns = options.rgbSigns ?? true
  const maxLayer = options.cutawayLayer ?? 99
  const hideCeilings = options.hideCeilings ?? false
  const debugMode = options.debugMode ?? 'hybrid'
  const applyAo = debugMode === 'hybrid' || debugMode === 'surfaces'
  const shadowMap = options.shadowMap
  const sceneLights = options.sceneLights
  const hasSceneLights = Boolean(sceneLights && sceneLights.length > 0)
  const occlusion = options.occlusion
  const canopyTr = world.transform('canopy')
  const canopyIntact = Boolean(canopyTr && canopyTr[13]! > -0.5)
  const ex = b.eye[0]!
  const ey = b.eye[1]!
  const ez = b.eye[2]!

  function rasterize(
    v0: Vec3,
    v1: Vec3,
    v2: Vec3,
    uv0: [number, number],
    uv1: [number, number],
    uv2: [number, number],
    normal: Vec3,
    meta: Pick<SurfaceQuad, 'sector' | 'role' | 'exposure' | 'material' | 'tint' | 'scale' | 'condition' | 'atlas' | 'signKey' | 'opacity' | 'emissive' | 'doubleSided'>,
    yBot = NaN,
    yTop = NaN,
    activeLights: readonly ScenePointLight[] = activeLightsScratch,
  ) {
    const dxEye = ex - v0[0]
    const dyEye = ey - v0[1]
    const dzEye = ez - v0[2]
    let nx = normal[0], ny = normal[1], nz = normal[2]
    const facing = dxEye * nx + dyEye * ny + dzEye * nz
    if (!meta.doubleSided && facing <= -1e-4) return
    if (meta.doubleSided && facing < 0) {
      nx = -nx; ny = -ny; nz = -nz
    }

    const clipped = clipNear([toClipVert(b, v0, uv0), toClipVert(b, v1, uv1), toClipVert(b, v2, uv2)])
    if (clipped.length < 3) return

    const eyeLen = Math.hypot(dxEye, dyEye, dzEye) || 1
    const cosine = Math.abs((dxEye * nx + dyEye * ny + dzEye * nz) / eyeLen)
    const matIdx = MATERIAL_INDEX.get(meta.material) ?? 0
    const matColor = MATERIAL_DEBUG_COLORS[meta.material] ?? [160, 160, 160]
    const wRole = weatherRoleOf(meta)
    const isInside = wRole === 'inside'
    const isSign = Boolean(meta.atlas === 'rgb' && meta.signKey && rgbSigns && materials.sampleSign)
    const spanU = Math.hypot(v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]) || 1
    const cond = sky.wet && wRole === 'outside' ? 'wet' : meta.condition

    computeTangentBasis(
      v0[0], v0[1], v0[2],
      v1[0], v1[1], v1[2],
      v2[0], v2[1], v2[2],
      uv0[0], uv0[1],
      uv1[0], uv1[1],
      uv2[0], uv2[1],
      nx, ny, nz,
      tanScratch,
    )
    const tx = tanScratch[0]!, ty = tanScratch[1]!, tz = tanScratch[2]!
    const bx = tanScratch[3]!, by = tanScratch[4]!, bz = tanScratch[5]!

    for (let ti = 1; ti < clipped.length - 1; ti++) {
      const a = clipped[0]!, p1 = clipped[ti]!, p2 = clipped[ti + 1]!
      const invA = b.ortho ? b.f : b.f / a.cz
      const invB = b.ortho ? b.f : b.f / p1.cz
      const invC = b.ortho ? b.f : b.f / p2.cz
      const ax = b.w * 0.5 + invA * a.cx, ay = b.h * 0.5 - invA * a.cy
      const bxScreen = b.w * 0.5 + invB * p1.cx, byScreen = b.h * 0.5 - invB * p1.cy
      const cxp = b.w * 0.5 + invC * p2.cx, cyp = b.h * 0.5 - invC * p2.cy

      const dx1 = bxScreen - ax, dy1 = byScreen - ay
      const dx2 = cxp - ax, dy2 = cyp - ay
      const det = dx1 * dy2 - dy1 * dx2
      if (Math.abs(det) < 1e-6) continue

      const minX = Math.max(0, Math.ceil(Math.min(ax, bxScreen, cxp) - 0.5))
      const maxX = Math.min(b.w - 1, Math.floor(Math.max(ax, bxScreen, cxp) - 0.5))
      const minY = Math.max(0, Math.ceil(Math.min(ay, byScreen, cyp) - 0.5))
      const maxY = Math.min(b.h - 1, Math.floor(Math.max(ay, byScreen, cyp) - 0.5))
      if (maxX < minX || maxY < minY) continue

      const invDet = 1 / det
      const zA = b.ortho ? 1 : 1 / a.cz, zB = b.ortho ? 1 : 1 / p1.cz, zC = b.ortho ? 1 : 1 / p2.cz
      const uA = a.u * zA, uB = p1.u * zB, uC = p2.u * zC
      const vA = a.v * zA, vB = p1.v * zB, vC = p2.v * zC
      const wxA = a.wx * zA, wxB = p1.wx * zB, wxC = p2.wx * zC
      const wyA = a.wy * zA, wyB = p1.wy * zB, wyC = p2.wy * zC
      const wzA = a.wz * zA, wzB = p1.wz * zB, wzC = p2.wz * zC

      for (let row = minY; row <= maxY; row++) {
        const py = row + 0.5 - ay
        for (let col = minX; col <= maxX; col++) {
          const px = col + 0.5 - ax
          const alpha = (px * dy2 - py * dx2) * invDet
          const beta = (py * dx1 - px * dy1) * invDet
          const t = 1 - alpha - beta
          if (alpha < -1e-5 || beta < -1e-5 || t < -1e-5) continue

          let z: number, u: number, v: number, wx: number, wy: number, wz: number
          if (b.ortho) {
            z = a.cz * t + p1.cz * alpha + p2.cz * beta
            u = a.u * t + p1.u * alpha + p2.u * beta
            v = a.v * t + p1.v * alpha + p2.v * beta
            wx = a.wx * t + p1.wx * alpha + p2.wx * beta
            wy = a.wy * t + p1.wy * alpha + p2.wy * beta
            wz = a.wz * t + p1.wz * alpha + p2.wz * beta
          } else {
            const invZp = zA * t + zB * alpha + zC * beta
            if (invZp <= 0) continue
            z = 1 / invZp
            u = (uA * t + uB * alpha + uC * beta) * z
            v = (vA * t + vB * alpha + vC * beta) * z
            wx = (wxA * t + wxB * alpha + wxC * beta) * z
            wy = (wyA * t + wyB * alpha + wyC * beta) * z
            wz = (wzA * t + wzB * alpha + wzC * beta) * z
          }
          const q = row * b.w + col
          if (z <= 0.03 || z >= depth[q]!) continue
          depth[q] = z
          materialIds[q] = matIdx

          const d = q * 4
          if (debugMode === 'material') {
            data[d] = matColor[0]
            data[d + 1] = matColor[1]
            data[d + 2] = matColor[2]
            continue
          }
          if (debugMode === 'depth') {
            const shade = Math.round(clamp(1 - z / 32) * 255)
            data[d] = shade; data[d + 1] = shade; data[d + 2] = shade
            continue
          }
          if (debugMode === 'normal') {
            data[d] = Math.round((nx * 0.5 + 0.5) * 255)
            data[d + 1] = Math.round((ny * 0.5 + 0.5) * 255)
            data[d + 2] = Math.round((nz * 0.5 + 0.5) * 255)
            continue
          }

          const pixelM = (b.ortho ? 1 / b.f : z / b.f) / Math.max(0.22, cosine)
          let r: number, g: number, bl: number
          let pnx = nx, pny = ny, pnz = nz
          let usedRgbSign = false

          if (isSign) {
            const rgb = materials.sampleSign!(meta.signKey!, u, v, pixelM / spanU)
            if (rgb) {
              ;[r, g, bl] = rgb
              usedRgbSign = true
            } else {
              matInputScratch.material = meta.material
              matInputScratch.tint = meta.tint
              matInputScratch.u = u
              matInputScratch.v = v
              matInputScratch.pixelM = pixelM
              matInputScratch.nx = nx
              matInputScratch.ny = ny
              matInputScratch.nz = nz
              matInputScratch.textureScale = texScale
              matInputScratch.reliefStrength = relief
              matInputScratch.condition = cond
              ;[r, g, bl] = materials.sampleSurface(matInputScratch)
            }
          } else {
            matInputScratch.material = meta.material
            matInputScratch.tint = meta.tint
            matInputScratch.u = u
            matInputScratch.v = v
            matInputScratch.pixelM = pixelM
            matInputScratch.nx = nx
            matInputScratch.ny = ny
            matInputScratch.nz = nz
            matInputScratch.textureScale = texScale
            matInputScratch.reliefStrength = relief
            matInputScratch.condition = cond
            ;[r, g, bl] = materials.sampleSurface(matInputScratch)
            if (materials.sampleBump && relief > 0) {
              const [bu, bv] = materials.sampleBump(matInputScratch)
              if (bu !== 0 || bv !== 0) {
                perturbNormal(nx, ny, nz, tx, ty, tz, bx, by, bz, bu, bv, normScratch)
                pnx = normScratch[0]
                pny = normScratch[1]
                pnz = normScratch[2]
              }
            }
          }

          const pt = sky.pointTerm(wx, wy, wz, wRole, meta.sector)
          const em = meta.emissive * (sky.dusk ? 1.05 : 0.42)
          const ao = applyAo && sky?.orchard !== false ? architecturalAo(wx, wy, wz, ny, canopyIntact) : 1
          const secAo = applyAo && occlusion ? sampleSectorAo(occlusion, wx, wy, wz, nx, ny, nz) : 1
          const combinedAo =
            occlusion && applyAo ? Math.max(0.60, Math.min(ao, secAo) * 0.72 + ao * secAo * 0.28) : ao
          const ground = applyAo && sky?.orchard !== false ? verticalGrounding(wy, ny, isInside, yBot, yTop) : 1
          const mul = Math.max(0.66, combinedAo * ground) * pt.strength
          const sunVis = shadowMap?.valid ? sampleSunShadow(shadowMap, wx, wy, wz, nx, ny, nz) : 1
          const celSunVis = usedRgbSign ? 0.60 + 0.40 * sunVis : sunVis
          const roughness =
            !usedRgbSign && materials.sampleRoughness
              ? materials.sampleRoughness(matInputScratch)
              : cond === 'wet'
                ? 0.4
                : 0.75

          celLightingOut(pnx, pny, pnz, lx, ly, lz, ambient, keyGain, isInside, celScratch, celSunVis)

          let slR = 0
          let slG = 0
          let slB = 0
          if (activeLights.length > 0) {
            evalSceneLights(activeLights, wx, wy, wz, pnx, pny, pnz, isInside, sceneLightScratch, occlusion)
            slR = sceneLightScratch[0]
            slG = sceneLightScratch[1]
            slB = sceneLightScratch[2]
          }

          let shadeR: number
          let shadeG: number
          let shadeB: number
          let specR = 0
          let specG = 0
          let specB = 0
          let vx = 0
          let vy = 0
          let vz = 1

          if (usedRgbSign) {
            if (sky.dusk) {
              if (meta.emissive >= 0.15) {
                shadeR = Math.max(0.92, celScratch[0] * mul) * 1.05
                shadeG = Math.max(0.90, celScratch[1] * mul) * 0.99
                shadeB = Math.max(0.84, celScratch[2] * mul) * 0.92
              } else {
                shadeR = Math.max(0.42, celScratch[0] * mul)
                shadeG = Math.max(0.40, celScratch[1] * mul)
                shadeB = Math.max(0.38, celScratch[2] * mul)
              }
            } else {
              const dayFloor = meta.signKey === 'sign-posters' ? 0.88 : 0.94
              shadeR = Math.max(dayFloor, celScratch[0] * mul)
              shadeG = Math.max(dayFloor, celScratch[1] * mul)
              shadeB = Math.max(dayFloor, celScratch[2] * mul)
            }
          } else {
            shadeR = Math.max(em, celScratch[0] * mul)
            shadeG = Math.max(em, celScratch[1] * mul)
            shadeB = Math.max(em, celScratch[2] * mul)

            if (b.ortho) {
              vx = -b.fx; vy = -b.fy; vz = -b.fz
            } else {
              const dxV = ex - wx, dyV = ey - wy, dzV = ez - wz
              const vLen = Math.hypot(dxV, dyV, dzV) || 1
              vx = dxV / vLen; vy = dyV / vLen; vz = dzV / vLen
            }
            studioSpecular(
              meta.material,
              pnx, pny, pnz,
              vx, vy, vz,
              lx, ly, lz,
              keyGain,
              mul,
              cond === 'wet',
              sky.dusk,
              specScratch,
              roughness,
              sunVis,
            )
            specR = specScratch[0]
            specG = specScratch[1]
            specB = specScratch[2]
          }

          const ptWarmScale = hasSceneLights ? (wRole === 'track' ? 1 : isInside && !sky.dusk && !sky.wet ? 0.85 : 0.42) : 1
          const ptCoolScale = cond === 'wet' && ny > 0.7 ? 0 : 1
          const ptW = pt.warm * ptWarmScale
          const ptC = pt.cool * ptCoolScale

          let litR = r * shadeR + slR + ptW + ptC * 0.58
          let litG = g * shadeG + slG + ptW * 0.70 + ptC * 0.86
          let litB = bl * shadeB + slB + ptW * 0.23 + ptC
          if (!usedRgbSign && cond === 'wet' && ny > 0.7 && roughness < 0.24) {
            applyWetPuddleReflection(
              litR, litG, litB,
              roughness,
              wx, wz,
              nx, ny, nz,
              pnx, pny, pnz,
              vx, vy, vz,
              bgR, bgG, bgB,
              sky.dusk,
              ptW,
              slR, slG, slB,
              puddleOutScratch,
            )
            litR = puddleOutScratch[0]
            litG = puddleOutScratch[1]
            litB = puddleOutScratch[2]
          }
          litR = Math.min(255, litR + specR)
          litG = Math.min(255, litG + specG)
          litB = Math.min(255, litB + specB)

          const fog = Math.min(0.9, haze * Math.max(0, z - 3))
          data[d] = litR * (1 - fog) + bgR * fog
          data[d + 1] = litG * (1 - fog) + bgG * fog
          data[d + 2] = litB * (1 - fog) + bgB * fog
        }
      }
    }
  }

  let sortCount = 0
  const { fx, fy, fz } = b

  for (let i = 0; i < surfaces.tris.length; i++) {
    const tri = surfaces.tris[i]!
    if (tri.layer > maxLayer) continue
    if (hideCeilings && tri.role === 'ceiling') continue
    const v0 = tri.verts[0], v1 = tri.verts[1], v2 = tri.verts[2]
    const n = tri.normal
    const facing = (ex - v0[0]) * n[0] + (ey - v0[1]) * n[1] + (ez - v0[2]) * n[2]
    if (facing <= -1e-4) continue

    const cz0 = (v0[0] - ex) * fx + (v0[1] - ey) * fy + (v0[2] - ez) * fz
    const cz1 = (v1[0] - ex) * fx + (v1[1] - ey) * fy + (v1[2] - ez) * fz
    const cz2 = (v2[0] - ex) * fx + (v2[1] - ey) * fy + (v2[2] - ez) * fz
    let minCz = Infinity
    let hasBehind = false
    if (cz0 >= Z_NEAR) { if (cz0 < minCz) minCz = cz0 } else hasBehind = true
    if (cz1 >= Z_NEAR) { if (cz1 < minCz) minCz = cz1 } else hasBehind = true
    if (cz2 >= Z_NEAR) { if (cz2 < minCz) minCz = cz2 } else hasBehind = true
    if (minCz === Infinity) continue
    if (hasBehind) minCz = Z_NEAR

    const slot = ensureSurfaceSortSlot(sortCount, tri, v0)
    slot.isQuad = false
    slot.meta = tri
    slot.v0 = v0
    slot.v1 = v1
    slot.v2 = v2
    slot.v3 = v2
    slot.n = n
    slot.yBot = NaN
    slot.yTop = NaN
    surfaceOrderScratch[sortCount] = sortCount
    surfaceMinCzScratch[sortCount] = minCz
    sortCount++
  }

  for (let i = 0; i < surfaces.quads.length; i++) {
    const quad = surfaces.quads[i]!
    if (quad.opacity < 1) continue
    if (quad.layer > maxLayer) continue
    if (hideCeilings && quad.role === 'ceiling') continue

    const slot = ensureSurfaceSortSlot(sortCount, quad, quad.verts[0])
    let v0: Vec3 = quad.verts[0]
    let v1: Vec3 = quad.verts[1]
    let v2: Vec3 = quad.verts[2]
    let v3: Vec3 = quad.verts[3]
    let n: Vec3 = quad.normal
    if (quad.pieceId) {
      const tr = world.transform(quad.pieceId)
      if (!tr) continue
      transformPointInto(tr, v0, slot.tv0)
      transformPointInto(tr, v1, slot.tv1)
      transformPointInto(tr, v2, slot.tv2)
      transformPointInto(tr, v3, slot.tv3)
      transformNormalInto(tr, n, slot.tn)
      v0 = slot.tv0; v1 = slot.tv1; v2 = slot.tv2; v3 = slot.tv3
      n = slot.tn
    }

    const facing = (ex - v0[0]) * n[0] + (ey - v0[1]) * n[1] + (ez - v0[2]) * n[2]
    if (!quad.doubleSided && facing <= -1e-4) continue

    const cz0 = (v0[0] - ex) * fx + (v0[1] - ey) * fy + (v0[2] - ez) * fz
    const cz1 = (v1[0] - ex) * fx + (v1[1] - ey) * fy + (v1[2] - ez) * fz
    const cz2 = (v2[0] - ex) * fx + (v2[1] - ey) * fy + (v2[2] - ez) * fz
    const cz3 = (v3[0] - ex) * fx + (v3[1] - ey) * fy + (v3[2] - ez) * fz
    let minCz = Infinity
    let hasBehind = false
    if (cz0 >= Z_NEAR) { if (cz0 < minCz) minCz = cz0 } else hasBehind = true
    if (cz1 >= Z_NEAR) { if (cz1 < minCz) minCz = cz1 } else hasBehind = true
    if (cz2 >= Z_NEAR) { if (cz2 < minCz) minCz = cz2 } else hasBehind = true
    if (cz3 >= Z_NEAR) { if (cz3 < minCz) minCz = cz3 } else hasBehind = true
    if (minCz === Infinity) continue
    if (hasBehind) minCz = Z_NEAR

    const isWall =
      quad.role === 'wall' ||
      quad.role === 'wall-lower' ||
      quad.role === 'wall-upper' ||
      quad.role === 'wall-mid'
    slot.isQuad = true
    slot.meta = quad
    slot.v0 = v0
    slot.v1 = v1
    slot.v2 = v2
    slot.v3 = v3
    slot.n = n
    slot.yBot = isWall ? Math.min(v0[1], v1[1], v2[1], v3[1]) : NaN
    slot.yTop = isWall ? Math.max(v0[1], v1[1], v2[1], v3[1]) : NaN
    surfaceOrderScratch[sortCount] = sortCount
    surfaceMinCzScratch[sortCount] = minCz
    sortCount++
  }

  if (sortCount > 1) {
    sortFrontToBack(surfaceOrderScratch, surfaceMinCzScratch, 0, sortCount - 1)
  }

  for (let si = 0; si < sortCount; si++) {
    const item = surfacePoolScratch[surfaceOrderScratch[si]!]!
    const v0 = item.v0
    const v1 = item.v1
    const v2 = item.v2
    const v3 = item.v3
    if (item.isQuad) {
      const quad = item.meta as SurfaceQuad
      const minX = Math.min(v0[0], v1[0], v2[0], v3[0])
      const maxX = Math.max(v0[0], v1[0], v2[0], v3[0])
      const minY = Math.min(v0[1], v1[1], v2[1], v3[1])
      const maxY = Math.max(v0[1], v1[1], v2[1], v3[1])
      const minZ = Math.min(v0[2], v1[2], v2[2], v3[2])
      const maxZ = Math.max(v0[2], v1[2], v2[2], v3[2])
      cullLightsForAabb(
        sceneLights,
        minX, minY, minZ, maxX, maxY, maxZ,
        true,
        weatherRoleOf(quad) === 'inside',
        activeLightsScratch,
      )
      rasterize(v0, v1, v2, quad.uv[0], quad.uv[1], quad.uv[2], item.n, quad, item.yBot, item.yTop, activeLightsScratch)
      rasterize(v0, v2, v3, quad.uv[0], quad.uv[2], quad.uv[3], item.n, quad, item.yBot, item.yTop, activeLightsScratch)
    } else {
      const tri = item.meta as SurfaceTri
      const minX = Math.min(v0[0], v1[0], v2[0])
      const maxX = Math.max(v0[0], v1[0], v2[0])
      const minY = Math.min(v0[1], v1[1], v2[1])
      const maxY = Math.max(v0[1], v1[1], v2[1])
      const minZ = Math.min(v0[2], v1[2], v2[2])
      const maxZ = Math.max(v0[2], v1[2], v2[2])
      cullLightsForAabb(
        sceneLights,
        minX, minY, minZ, maxX, maxY, maxZ,
        true,
        weatherRoleOf(tri) === 'inside',
        activeLightsScratch,
      )
      rasterize(v0, v1, v2, tri.uv[0], tri.uv[1], tri.uv[2], item.n, tri, NaN, NaN, activeLightsScratch)
    }
  }

  return { data, depth, materialIds }
}

/** Depth-tested translucent storefront & apartment glazing pass rendered after splats & actors. */
export function renderGlassPass(
  view: View3d,
  surfaces: CompiledSurfaces,
  world: Pick<World, 'transform'>,
  sky: SkyState,
  frame: { data: Uint8ClampedArray; depth: Float32Array },
  options: SurfaceRenderOptions = {},
) {
  if (options.debugMode === 'splats' || options.debugMode === 'material' || options.debugMode === 'depth' || options.debugMode === 'normal') {
    return
  }
  const b = buildCameraBasis(view)
  const { data, depth } = frame
  const bg = view.background
  const haze = view.haze ?? sky.view.haze
  const maxLayer = options.cutawayLayer ?? 99
  const bgR = (bg >> 16) & 255
  const bgG = (bg >> 8) & 255
  const bgB = bg & 255
  const light = sky.view.light
  const lLen = Math.hypot(light[0]!, light[1]!, light[2]!) || 1
  const lx = light[0]! / lLen
  const ly = light[1]! / lLen
  const lz = light[2]! / lLen
  const keyGain = sky.keyGain
  const dusk = sky.dusk
  const sceneLights = options.sceneLights
  const ex = b.eye[0]!
  const ey = b.eye[1]!
  const ez = b.eye[2]!

  for (const quad of surfaces.quads) {
    if (quad.opacity >= 1 || quad.layer > maxLayer) continue
    let v0: Vec3 = quad.verts[0], v1: Vec3 = quad.verts[1], v2: Vec3 = quad.verts[2], v3: Vec3 = quad.verts[3]
    let qn: Vec3 = quad.normal
    if (quad.pieceId) {
      const tr = world.transform(quad.pieceId)
      if (!tr) continue
      transformPointInto(tr, v0, glassV0Scratch)
      transformPointInto(tr, v1, glassV1Scratch)
      transformPointInto(tr, v2, glassV2Scratch)
      transformPointInto(tr, v3, glassV3Scratch)
      transformNormalInto(tr, qn, glassNormScratch)
      v0 = glassV0Scratch; v1 = glassV1Scratch; v2 = glassV2Scratch; v3 = glassV3Scratch
      qn = glassNormScratch
    }
    const gMinX = Math.min(v0[0], v1[0], v2[0], v3[0])
    const gMaxX = Math.max(v0[0], v1[0], v2[0], v3[0])
    const gMinY = Math.min(v0[1], v1[1], v2[1], v3[1])
    const gMaxY = Math.max(v0[1], v1[1], v2[1], v3[1])
    const gMinZ = Math.min(v0[2], v1[2], v2[2], v3[2])
    const gMaxZ = Math.max(v0[2], v1[2], v2[2], v3[2])
    cullLightsForAabb(sceneLights, gMinX, gMinY, gMinZ, gMaxX, gMaxY, gMaxZ, false, false, activeLightsScratch)
    const glassLights = activeLightsScratch.length > 0 ? activeLightsScratch : undefined
    const qnLen = Math.hypot(qn[0], qn[1], qn[2]) || 1
    const qnx = qn[0] / qnLen
    const qny = qn[1] / qnLen
    const qnz = qn[2] / qnLen

    let uMin = Infinity
    let uMax = -Infinity
    let vMin = Infinity
    let vMax = -Infinity
    for (let k = 0; k < 4; k++) {
      const qu = quad.uv[k]![0]
      const qv = quad.uv[k]![1]
      if (qu < uMin) uMin = qu
      if (qu > uMax) uMax = qu
      if (qv < vMin) vMin = qv
      if (qv > vMax) vMax = qv
    }
    const uSpan = uMax - uMin > 1e-4 ? uMax - uMin : 1
    const vSpan = vMax - vMin > 1e-4 ? vMax - vMin : 1

    const baseR = (quad.tint >> 16) & 255
    const baseG = (quad.tint >> 8) & 255
    const baseB = quad.tint & 255

    const tris: [[Vec3, [number, number]], [Vec3, [number, number]], [Vec3, [number, number]]][] = [
      [[v0, quad.uv[0]], [v1, quad.uv[1]], [v2, quad.uv[2]]],
      [[v0, quad.uv[0]], [v2, quad.uv[2]], [v3, quad.uv[3]]],
    ]
    for (const [p0, p1, p2] of tris) {
      const clipped = clipNear([toClipVert(b, p0[0], p0[1]), toClipVert(b, p1[0], p1[1]), toClipVert(b, p2[0], p2[1])])
      if (clipped.length < 3) continue
      for (let ti = 1; ti < clipped.length - 1; ti++) {
        const a = clipped[0]!, c1 = clipped[ti]!, c2 = clipped[ti + 1]!
        const invA = b.ortho ? b.f : b.f / a.cz
        const invB = b.ortho ? b.f : b.f / c1.cz
        const invC = b.ortho ? b.f : b.f / c2.cz
        const ax = b.w * 0.5 + invA * a.cx, ay = b.h * 0.5 - invA * a.cy
        const bx = b.w * 0.5 + invB * c1.cx, by = b.h * 0.5 - invB * c1.cy
        const cxp = b.w * 0.5 + invC * c2.cx, cyp = b.h * 0.5 - invC * c2.cy
        const dx1 = bx - ax, dy1 = by - ay
        const dx2 = cxp - ax, dy2 = cyp - ay
        const det = dx1 * dy2 - dy1 * dx2
        if (Math.abs(det) < 1e-6) continue
        const minX = Math.max(0, Math.ceil(Math.min(ax, bx, cxp) - 0.5))
        const maxX = Math.min(b.w - 1, Math.floor(Math.max(ax, bx, cxp) - 0.5))
        const minY = Math.max(0, Math.ceil(Math.min(ay, by, cyp) - 0.5))
        const maxY = Math.min(b.h - 1, Math.floor(Math.max(ay, by, cyp) - 0.5))
        if (maxX < minX || maxY < minY) continue
        const invDet = 1 / det
        const zA = b.ortho ? 1 : 1 / a.cz, zB = b.ortho ? 1 : 1 / c1.cz, zC = b.ortho ? 1 : 1 / c2.cz
        const uA = a.u * zA, uB = c1.u * zB, uC = c2.u * zC
        const vA = a.v * zA, vB = c1.v * zB, vC = c2.v * zC
        const wxA = a.wx * zA, wxB = c1.wx * zB, wxC = c2.wx * zC
        const wyA = a.wy * zA, wyB = c1.wy * zB, wyC = c2.wy * zC
        const wzA = a.wz * zA, wzB = c1.wz * zB, wzC = c2.wz * zC

        for (let row = minY; row <= maxY; row++) {
          const py = row + 0.5 - ay
          for (let col = minX; col <= maxX; col++) {
            const px = col + 0.5 - ax
            const alpha = (px * dy2 - py * dx2) * invDet
            const beta = (py * dx1 - px * dy1) * invDet
            const t = 1 - alpha - beta
            if (alpha < -1e-5 || beta < -1e-5 || t < -1e-5) continue
            let z: number, u: number, v: number, wx: number, wy: number, wz: number
            if (b.ortho) {
              z = a.cz * t + c1.cz * alpha + c2.cz * beta
              u = a.u * t + c1.u * alpha + c2.u * beta
              v = a.v * t + c1.v * alpha + c2.v * beta
              wx = a.wx * t + c1.wx * alpha + c2.wx * beta
              wy = a.wy * t + c1.wy * alpha + c2.wy * beta
              wz = a.wz * t + c1.wz * alpha + c2.wz * beta
            } else {
              const invZp = zA * t + zB * alpha + zC * beta
              if (invZp <= 0) continue
              z = 1 / invZp
              u = (uA * t + uB * alpha + uC * beta) * z
              v = (vA * t + vB * alpha + vC * beta) * z
              wx = (wxA * t + wxB * alpha + wxC * beta) * z
              wy = (wyA * t + wyB * alpha + wyC * beta) * z
              wz = (wzA * t + wzB * alpha + wzC * beta) * z
            }
            const q = row * b.w + col
            if (z <= 0.03 || z >= depth[q]!) continue

            let vx: number, vy: number, vz: number
            if (b.ortho) {
              vx = -b.fx; vy = -b.fy; vz = -b.fz
            } else {
              const dxV = ex - wx, dyV = ey - wy, dzV = ez - wz
              const vLen = Math.hypot(dxV, dyV, dzV) || 1
              vx = dxV / vLen; vy = dyV / vLen; vz = dzV / vLen
            }
            const nu = (u - uMin) / uSpan
            const nv = (v - vMin) / vSpan
            shadeGlassPixel(
              baseR, baseG, baseB,
              quad.opacity,
              wx, wy, wz,
              qnx, qny, qnz,
              vx, vy, vz,
              lx, ly, lz,
              keyGain,
              dusk,
              bgR, bgG, bgB,
              nu, nv,
              glassLights,
              glassOutScratch,
            )
            const glA = glassOutScratch[3]
            const fog = Math.min(0.9, haze * Math.max(0, z - 3))
            const gr = glassOutScratch[0] * (1 - fog) + bgR * fog
            const gg = glassOutScratch[1] * (1 - fog) + bgG * fog
            const gb = glassOutScratch[2] * (1 - fog) + bgB * fog
            const d = q * 4
            data[d] = data[d]! * (1 - glA) + gr * glA
            data[d + 1] = data[d + 1]! * (1 - glA) + gg * glA
            data[d + 2] = data[d + 2]! * (1 - glA) + gb * glA
          }
        }
      }
    }
  }
}
