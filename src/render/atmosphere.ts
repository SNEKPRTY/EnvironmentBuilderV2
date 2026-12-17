import { usesOrchard } from '../scene.ts'
/**
 * Browser-safe depth-tested volumetric atmosphere pass:
 * - Apartment sun window shafts (Day, Dusk)
 * - Open storefront doorway spill cones (Dusk, Night, Rain, Fog when spillEnabled)
 * - Streetlamp sodium & storefront gooseneck / vestibule halos & cones (Dusk, Night, Rain, Fog)
 * Runs cleanly in both private studio and public Automata browser bundles.
 */

import type { View3d } from '@automataframework/splat/browser'
import type { World, WorldBlock } from '@portable-scene/player'
import type { ScenePointLight } from './scene-lights.ts'
import { buildCameraBasis, type SkyState, type SurfaceDebugMode } from './surfaces.ts'

export interface AtmosphereOptions {
  spillEnabled?: boolean
  debugMode?: SurfaceDebugMode
}

interface ClipVert {
  cx: number
  cy: number
  cz: number
  u: number
  v: number
}

type QuadMode = 'beam' | 'halo'

const Z_NEAR = 0.05
const DEFAULT_LAMP_BOUNDS: readonly [number, number, number, number, number, number] = [
  12.6, 0, -0.81, 12.9, 3.8, -0.51,
]
const DEFAULT_APT_WINDOWS: readonly (readonly [number, number, number, number, number])[] = [
  [-8.8, -7.2, 4.0, 4.0, 5.74],
  [-5.8, -4.2, 4.0, 4.0, 5.74],
  [-2.8, -1.2, 4.0, 4.0, 5.74],
]

function makeClipVert(): ClipVert {
  return { cx: 0, cy: 0, cz: 0, u: 0, v: 0 }
}

const triScratch: [ClipVert, ClipVert, ClipVert] = [makeClipVert(), makeClipVert(), makeClipVert()]
const clipOut: ClipVert[] = Array.from({ length: 8 }, makeClipVert)

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
const clampRange = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x)

function sectorExtents(
  block: WorldBlock,
  id: string,
  fallback: { x0: number; z0: number; x1: number; z1: number; floor: number; ceiling: number },
) {
  const sec = block.sectors.find(s => s.id === id)
  if (!sec || sec.loop.length === 0) return fallback
  let x0 = Infinity
  let z0 = Infinity
  let x1 = -Infinity
  let z1 = -Infinity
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
  return {
    offset: Math.hypot(tx - cx, ty - cy, tz - cz),
    dx: tx - cx,
  }
}

function clipNearCount(): number {
  let outLen = 0
  for (let i = 0; i < 3; i++) {
    const a = triScratch[i]!
    const b = triScratch[(i + 1) % 3]!
    const aIn = a.cz >= Z_NEAR
    const bIn = b.cz >= Z_NEAR
    if (aIn) {
      const dst = clipOut[outLen++]!
      dst.cx = a.cx
      dst.cy = a.cy
      dst.cz = a.cz
      dst.u = a.u
      dst.v = a.v
    }
    if (aIn !== bIn) {
      const t = (Z_NEAR - a.cz) / (b.cz - a.cz)
      const dst = clipOut[outLen++]!
      dst.cx = a.cx + (b.cx - a.cx) * t
      dst.cy = a.cy + (b.cy - a.cy) * t
      dst.cz = a.cz + (b.cz - a.cz) * t
      dst.u = a.u + (b.u - a.u) * t
      dst.v = a.v + (b.v - a.v) * t
    }
  }
  return outLen
}

/**
 * Depth-tested additive/screen-blended volumetric atmosphere pass:
 * window sun shafts, open doorway spill cones, and streetlamp/storefront volumetric halos.
 */
export function renderAtmospherePass(
  view: View3d,
  block: WorldBlock,
  world: Pick<World, 'transform'>,
  sky: SkyState,
  mode: string,
  sceneLights: readonly ScenePointLight[],
  frame: { data: Uint8ClampedArray; depth: Float32Array },
  options: AtmosphereOptions = {},
): void {
  if (!usesOrchard(block)) return
  const debugMode = options.debugMode ?? 'hybrid'
  if (debugMode === 'splats' || debugMode === 'material' || debugMode === 'depth' || debugMode === 'normal') {
    return
  }

  const b = buildCameraBasis(view)
  const { data, depth } = frame
  const ex = b.eye[0]!
  const ey = b.eye[1]!
  const ez = b.eye[2]!
  const spillEnabled = options.spillEnabled ?? true

  function setClipFromWorld(slot: ClipVert, wx: number, wy: number, wz: number, u: number, v: number): void {
    const X = wx - ex
    const Y = wy - ey
    const Z = wz - ez
    slot.cx = X * b.rx + Z * b.rz
    slot.cy = X * b.ux + Y * b.uy + Z * b.uz
    slot.cz = X * b.fx + Y * b.fy + Z * b.fz
    slot.u = u
    slot.v = v
  }

  function rasterVolTri(
    p0x: number, p0y: number, p0z: number, u0: number, v0: number,
    p1x: number, p1y: number, p1z: number, u1: number, v1: number,
    p2x: number, p2y: number, p2z: number, u2: number, v2: number,
    rCol: number, gCol: number, bCol: number, baseAlpha: number,
    quadMode: QuadMode,
  ): void {
    setClipFromWorld(triScratch[0], p0x, p0y, p0z, u0, v0)
    setClipFromWorld(triScratch[1], p1x, p1y, p1z, u1, v1)
    setClipFromWorld(triScratch[2], p2x, p2y, p2z, u2, v2)

    const count = clipNearCount()
    if (count < 3) return

    for (let ti = 1; ti < count - 1; ti++) {
      const a = clipOut[0]!
      const c1 = clipOut[ti]!
      const c2 = clipOut[ti + 1]!
      const invA = b.ortho ? b.f : b.f / a.cz
      const invB = b.ortho ? b.f : b.f / c1.cz
      const invC = b.ortho ? b.f : b.f / c2.cz

      const ax = b.w * 0.5 + invA * a.cx
      const ay = b.h * 0.5 - invA * a.cy
      const bx = b.w * 0.5 + invB * c1.cx
      const by = b.h * 0.5 - invB * c1.cy
      const cxp = b.w * 0.5 + invC * c2.cx
      const cyp = b.h * 0.5 - invC * c2.cy

      const dx1 = bx - ax
      const dy1 = by - ay
      const dx2 = cxp - ax
      const dy2 = cyp - ay
      const det = dx1 * dy2 - dy1 * dx2
      if (Math.abs(det) < 1e-6) continue

      const minX = Math.max(0, Math.ceil(Math.min(ax, bx, cxp) - 0.5))
      const maxX = Math.min(b.w - 1, Math.floor(Math.max(ax, bx, cxp) - 0.5))
      const minY = Math.max(0, Math.ceil(Math.min(ay, by, cyp) - 0.5))
      const maxY = Math.min(b.h - 1, Math.floor(Math.max(ay, by, cyp) - 0.5))
      if (maxX < minX || maxY < minY) continue

      const invDet = 1 / det
      const zA = b.ortho ? 1 : 1 / a.cz
      const zB = b.ortho ? 1 : 1 / c1.cz
      const zC = b.ortho ? 1 : 1 / c2.cz
      const uA = a.u * zA
      const uB = c1.u * zB
      const uC = c2.u * zC
      const vA = a.v * zA
      const vB = c1.v * zB
      const vC = c2.v * zC

      for (let row = minY; row <= maxY; row++) {
        const py = row + 0.5 - ay
        const rowOff = row * b.w
        for (let col = minX; col <= maxX; col++) {
          const px = col + 0.5 - ax
          const alpha = (px * dy2 - py * dx2) * invDet
          const beta = (py * dx1 - px * dy1) * invDet
          const t = 1 - alpha - beta
          if (alpha < -1e-5 || beta < -1e-5 || t < -1e-5) continue

          let z: number
          let u: number
          let v: number
          if (b.ortho) {
            z = a.cz * t + c1.cz * alpha + c2.cz * beta
            u = a.u * t + c1.u * alpha + c2.u * beta
            v = a.v * t + c1.v * alpha + c2.v * beta
          } else {
            const invZp = zA * t + zB * alpha + zC * beta
            if (invZp <= 0) continue
            z = 1 / invZp
            u = (uA * t + uB * alpha + uC * beta) * z
            v = (vA * t + vB * alpha + vC * beta) * z
          }

          if (z <= 0.03) continue
          const q = rowOff + col
          const sceneDepth = depth[q]!
          if (!Number.isFinite(sceneDepth) || z >= sceneDepth) continue

          let weight: number
          if (quadMode === 'halo') {
            const du = 2 * u - 1
            const dv = 2 * v - 1
            const r2 = du * du + dv * dv
            if (r2 >= 1) continue
            const fall = 1 - r2
            weight = fall * fall * fall
          } else {
            const uc = clamp01(u)
            const vc = clamp01(v)
            const edgeU = Math.sin(Math.PI * uc)
            const entry = vc < 0.12 ? vc / 0.12 : 1
            const tail = 1 - vc
            weight = edgeU * entry * tail * Math.sqrt(tail)
          }

          if (weight <= 1e-4) continue
          const depthDiff = sceneDepth - z
          const depthFade = depthDiff < 0.35 ? depthDiff / 0.35 : 1
          const aMix = baseAlpha * weight * depthFade
          if (aMix <= 1e-4) continue

          const d = q * 4
          const curR = data[d]!
          const curG = data[d + 1]!
          const curB = data[d + 2]!
          const addR = rCol * aMix * (1 - curR / 510)
          const addG = gCol * aMix * (1 - curG / 510)
          const addB = bCol * aMix * (1 - curB / 510)
          data[d] = curR + addR >= 255 ? 255 : curR + addR
          data[d + 1] = curG + addG >= 255 ? 255 : curG + addG
          data[d + 2] = curB + addB >= 255 ? 255 : curB + addB
        }
      }
    }
  }

  function drawVolQuad(
    p0x: number, p0y: number, p0z: number,
    p1x: number, p1y: number, p1z: number,
    p2x: number, p2y: number, p2z: number,
    p3x: number, p3y: number, p3z: number,
    rCol: number, gCol: number, bCol: number, baseAlpha: number,
    quadMode: QuadMode,
  ): void {
    rasterVolTri(
      p0x, p0y, p0z, 0, 0,
      p1x, p1y, p1z, 1, 0,
      p2x, p2y, p2z, 1, 1,
      rCol, gCol, bCol, baseAlpha, quadMode,
    )
    rasterVolTri(
      p0x, p0y, p0z, 0, 0,
      p2x, p2y, p2z, 1, 1,
      p3x, p3y, p3z, 0, 1,
      rCol, gCol, bCol, baseAlpha, quadMode,
    )
  }

  function drawBillboardHalo(cx: number, cy: number, cz: number, radius: number, rCol: number, gCol: number, bCol: number, alpha: number): void {
    const rx = b.rx * radius
    const rz = b.rz * radius
    const ux = b.ux * radius
    const uy = b.uy * radius
    const uz = b.uz * radius
    drawVolQuad(
      cx - rx - ux, cy - uy, cz - rz - uz,
      cx + rx - ux, cy - uy, cz + rz - uz,
      cx + rx + ux, cy + uy, cz + rz + uz,
      cx - rx + ux, cy + uy, cz - rz + uz,
      rCol, gCol, bCol, alpha, 'halo',
    )
  }

  function drawVerticalCone(
    topX: number, topY: number, topZ: number,
    botY: number, topR: number, botR: number,
    rCol: number, gCol: number, bCol: number, alpha: number,
  ): void {
    drawVolQuad(
      topX - b.rx * topR, topY, topZ - b.rz * topR,
      topX + b.rx * topR, topY, topZ + b.rz * topR,
      topX + b.rx * botR, botY, topZ + b.rz * botR,
      topX - b.rx * botR, botY, topZ - b.rz * botR,
      rCol, gCol, bCol, alpha, 'beam',
    )
  }

  // 1. Apartment sun window shafts (Day, Dusk)
  if (mode === 'Day' || mode === 'Dusk') {
    const light = sky.view.light
    const lLen = Math.hypot(light[0]!, light[1]!, light[2]!) || 1
    const dx = -light[0]! / lLen
    const dy = -light[1]! / lLen
    const dz = -light[2]! / lLen
    if (dz > 0.05 && dy < -0.05) {
      const apt = sectorExtents(block, 'apartment', {
        x0: -10,
        z0: 4,
        x1: 0,
        z1: 12,
        floor: 3.2,
        ceiling: 6.2,
      })
      const aptPortals = block.portals.filter(
        p => (p.from === 'apartment' || p.to === 'apartment') && p.kind === 'window',
      )
      const isDay = mode === 'Day'
      const beamR = isDay ? 255 : 255
      const beamG = isDay ? 226 : 190
      const beamB = isDay ? 178 : 138
      const beamAlpha = isDay ? 0.13 : 0.11

      const windows: readonly (readonly [number, number, number, number, number])[] =
        aptPortals.length > 0
          ? aptPortals.map(p => [
              Math.min(p.a[0], p.b[0]),
              Math.max(p.a[0], p.b[0]),
              (p.a[1] + p.b[1]) * 0.5,
              p.bottom,
              p.top,
            ])
          : DEFAULT_APT_WINDOWS

      const floorLim = apt.floor + 0.04
      const xMin = apt.x0 + 0.1
      const xMax = apt.x1 - 0.1
      const zMax = apt.z1 - 0.15
      const invNegDy = 1 / Math.max(0.05, -dy)

      for (let i = 0; i < windows.length; i++) {
        const w = windows[i]!
        const wx0 = w[0] + 0.06
        const wx1 = w[1] - 0.06
        const wz = w[2] + 0.05
        const wy0 = w[3]
        const wy1 = w[4]
        const wyMid = (wy0 + wy1) * 0.5
        const wxMid = (wx0 + wx1) * 0.5
        const tZMax = Math.min(2.8, Math.max(0.2, (zMax - wz) / dz))

        // Upper slanted sun sheet
        const yUpper = wy1 - 0.18
        const tUpper = Math.min(tZMax, Math.max(0.2, (yUpper - floorLim) * invNegDy))
        drawVolQuad(
          wx0, yUpper, wz,
          wx1, yUpper, wz,
          clampRange(wx1 + dx * tUpper, xMin, xMax), yUpper + dy * tUpper, wz + dz * tUpper,
          clampRange(wx0 + dx * tUpper, xMin, xMax), yUpper + dy * tUpper, wz + dz * tUpper,
          beamR, beamG, beamB, beamAlpha, 'beam',
        )

        // Lower slanted sun sheet toward apartment floor
        const yLower = wyMid - 0.15
        const tLower = Math.min(tZMax, Math.max(0.2, (yLower - floorLim) * invNegDy))
        drawVolQuad(
          wx0, yLower, wz,
          wx1, yLower, wz,
          clampRange(wx1 + dx * tLower, xMin, xMax), yLower + dy * tLower, wz + dz * tLower,
          clampRange(wx0 + dx * tLower, xMin, xMax), yLower + dy * tLower, wz + dz * tLower,
          beamR, beamG, beamB, beamAlpha * 0.85, 'beam',
        )

        // Vertical spine curtain for side/eye-level views inside the room
        const tSpine = Math.min(tZMax, Math.max(0.2, (wy0 + 0.15 - floorLim) * invNegDy))
        const endX = clampRange(wxMid + dx * tSpine, xMin, xMax)
        const endZ = wz + dz * tSpine
        drawVolQuad(
          wxMid, wy0 + 0.15, wz,
          wxMid, wy1 - 0.15, wz,
          endX, Math.max(floorLim, wy1 - 0.15 + dy * tSpine), endZ,
          endX, Math.max(floorLim, wy0 + 0.15 + dy * tSpine), endZ,
          beamR, beamG, beamB, beamAlpha * 0.72, 'beam',
        )
      }
    }
  }

  const moody = mode === 'Dusk' || mode === 'Night' || mode === 'Rain' || mode === 'Fog'
  if (!moody) return

  // 2. Open doorway spill cones onto the sidewalk (Dusk, Night, Rain, Fog when spillEnabled)
  if (spillEnabled) {
    const grocery = sectorExtents(block, 'grocery', { x0: -10, z0: 4, x1: 0, z1: 12, floor: 0.12, ceiling: 3 })
    const laundry = sectorExtents(block, 'laundry', { x0: 2, z0: 4, x1: 12, z1: 12, floor: 0.12, ceiling: 3 })
    const doorGrocery = pieceBounds(block, 'door-grocery', [
      grocery.x1 - 3.8, grocery.floor, grocery.z0 - 0.04,
      grocery.x1 - 2.2, grocery.floor + 2.28, grocery.z0 + 0.04,
    ])
    const doorLaundry = pieceBounds(block, 'door-laundry', [
      laundry.x0 + 3.2, laundry.floor, laundry.z0 - 0.04,
      laundry.x0 + 4.8, laundry.floor + 2.28, laundry.z0 + 0.04,
    ])
    const doorAlpha = mode === 'Night' ? 0.14 : mode === 'Fog' ? 0.12 : mode === 'Dusk' ? 0.11 : 0.10
    const doors: readonly {
      id: string
      bounds: readonly [number, number, number, number, number, number]
      r: number
      g: number
      b: number
    }[] = [
      { id: 'door-grocery', bounds: doorGrocery, r: 255, g: 214, b: 152 },
      { id: 'door-laundry', bounds: doorLaundry, r: 216, g: 238, b: 255 },
    ]
    for (let i = 0; i < doors.length; i++) {
      const d = doors[i]!
      const slide = doorSlideX(world, d.id, d.bounds)
      if (slide.offset <= 0.15) continue
      const rb = d.bounds
      const gapX0 = slide.dx >= 0 ? rb[0] : Math.max(rb[0], rb[3] - slide.offset)
      const gapX1 = slide.dx >= 0 ? Math.min(rb[3], rb[0] + slide.offset) : rb[3]
      const gapCx = (gapX0 + gapX1) * 0.5
      const doorZ = (rb[2] + rb[5]) * 0.5 - 0.04
      const topY = rb[4] - 0.12
      const botY = 0.04
      const outZ = doorZ - 2.25
      drawVolQuad(
        gapX0, topY, doorZ,
        gapX1, topY, doorZ,
        gapX1 + 0.42, botY, outZ,
        gapX0 - 0.42, botY, outZ,
        d.r, d.g, d.b, doorAlpha, 'beam',
      )
      drawVolQuad(
        gapCx, rb[1] + 0.05, doorZ,
        gapCx, topY, doorZ,
        gapCx, botY + 0.25, outZ,
        gapCx, botY, outZ,
        d.r, d.g, d.b, doorAlpha * 0.72, 'beam',
      )
    }
  }

  // 3. Streetlamp & storefront volumetric halos / cones (Dusk, Night, Rain, Fog)
  const haloAlpha = mode === 'Fog' ? 0.18 : mode === 'Night' ? 0.16 : mode === 'Rain' ? 0.13 : 0.11
  const coneAlpha = mode === 'Fog' ? 0.16 : mode === 'Night' ? 0.13 : mode === 'Rain' ? 0.10 : 0.09

  const lampBounds = pieceBounds(block, 'lamp-central', DEFAULT_LAMP_BOUNDS)
  const lampHx = (lampBounds[0] + lampBounds[3]) * 0.5
  const lampHy = lampBounds[4] - 0.15
  const lampHz = (lampBounds[2] + lampBounds[5]) * 0.5 - 1.24
  const lampRadius = mode === 'Fog' || mode === 'Night' ? 1.35 : 1.05

  drawBillboardHalo(lampHx, lampHy, lampHz, lampRadius, 255, 200, 118, haloAlpha)
  drawVerticalCone(lampHx, lampHy, lampHz, 0.04, 0.28, 1.85, 255, 198, 114, coneAlpha)

  // Vestibule & storefront gooseneck fixture halos/cones from sceneLights
  for (let i = 0; i < sceneLights.length; i++) {
    const l = sceneLights[i]!
    if (l.role === 'any' && l.coneDown === 0.25) {
      drawBillboardHalo(l.x, l.y, l.z, 0.85, l.r, l.g, l.b, haloAlpha * 0.75)
      drawVerticalCone(l.x, l.y, l.z, 0.08, 0.20, 1.15, l.r, l.g, l.b, coneAlpha * 0.65)
    } else if (l.role === 'outside' && l.coneDown === 0.45) {
      drawBillboardHalo(l.x, l.y, l.z, 0.68, l.r, l.g, l.b, haloAlpha * 0.62)
    }
  }
}
