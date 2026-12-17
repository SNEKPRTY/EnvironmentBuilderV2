import assert from 'node:assert/strict'
import test from 'node:test'
import { project3d, type Draw3d, type View3d } from '@automataframework/splat/browser'
import type { Cloud, Pose } from '@portable-scene/player'
import {
  applySceneLighting,
  buildCameraBasis,
  castRim,
  computePatchNormals,
  decodeCardsBundle,
  decodeWardrobeBundle,
  drawHairCards,
  duelPalette,
  encodeCardsBundle,
  encodeWardrobeBundle,
  finishStudioFrame,
  hardwareFinish,
  isHardware,
  lightingFromScene,
  patchFinish,
  prepareSkinInk,
  projectPoint,
  projectPoints,
  renderWardrobeTriangles,
  shade,
  shadeCastBody,
  stitchFinish,
  studioInk,
  studioLight,
  transformCardMesh,
  type Finish,
  type HairCards,
  type LitView,
  type WardrobeBundle,
  type WardrobePatch,
} from '../packages/studio-render/src/index.ts'
import { shadeStudioActor } from '../src/private/cast-stage.ts'

function makeView(ortho: boolean, overrides: Partial<View3d> = {}): View3d {
  const base: View3d = {
    eye: [0, 0, 0],
    target: [0, 0, 1],
    width: 128,
    height: 96,
    background: 0x204060,
    light: [0, 0, -1],
    ...(ortho ? { orthographicHeight: 2.0 } : { fov: 0.9 }),
  }
  return { ...base, ...overrides }
}

function makePose(overrides: Partial<Pose> = {}): Pose {
  const palette = new Float32Array(16)
  palette[0] = 1
  palette[5] = 1
  palette[10] = 1
  palette[15] = 1
  return {
    joints: {
      pelvis: [0, 0.95, 2],
      head: [0, 1.55, 2],
    },
    palette,
    grips: { l: [0, 0, 0], r: [0, 0, 0] },
    reachError: { l: 0, r: 0 },
    feet: {
      l: { point: [-0.1, 0, 2], normal: [0, 1, 0], yaw: 0, surface: 'sidewalk', planted: true },
      r: { point: [0.1, 0, 2], normal: [0, 1, 0], yaw: 0, surface: 'sidewalk', planted: true },
    },
    face: { blink: 0, squint: 0, gazeX: 0, gazeY: 0 },
    height: 1.65,
    ...overrides,
  }
}

function makeGridPatch(
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z: number,
  finish: Finish,
  opacity = 1,
  nu = 2,
  nv = 2,
): { patch: WardrobePatch; cloud: Cloud } {
  const cols = nu + 1
  const rows = nv + 1
  const count = cols * rows
  const positions = new Float32Array(count * 3)
  const normals = new Float32Array(count * 3)
  const radii = new Float32Array(count).fill(0.02)
  const colors = new Uint8Array(count * 4).fill(255)
  const joints = new Uint16Array(count * 4)
  const weights = new Float32Array(count * 4)
  const regions = new Uint8Array(count).fill(5)
  const uv = new Float32Array(count * 2)
  const indices = new Uint32Array(count)

  for (let y = 0; y < rows; y++) {
    const ty = y / nv
    const wy = y0 + (y1 - y0) * ty
    for (let x = 0; x < cols; x++) {
      const tx = x / nu
      const wx = x0 + (x1 - x0) * tx
      const k = y * cols + x
      positions[3 * k] = wx
      positions[3 * k + 1] = wy
      positions[3 * k + 2] = z
      normals[3 * k + 2] = -1
      weights[4 * k] = 1
      uv[2 * k] = tx
      uv[2 * k + 1] = ty
      indices[k] = k
    }
  }

  const cloud: Cloud = { positions, normals, radii, colors, joints, weights, regions }
  const patch: WardrobePatch = {
    name: 'panel',
    finish,
    uv,
    indices,
    nu,
    nv,
    flip: true,
    opacity,
  }
  return { patch, cloud }
}

const BASE_FINISH: Finish = {
  material: 'denim',
  color: '#2b4a78',
  trim: '#1d2b45',
  thread: '#d5a39a',
  hardware: 'silver',
  pattern: 'solid',
  patch: 'none',
  condition: 'pristine',
  textureScale: 1,
}

test('projectPoints matches @automataframework/splat project3d in both ortho and perspective modes', () => {
  const cases: { name: string; view: View3d; pts: [number, number, number][] }[] = [
    {
      name: 'perspective close',
      view: { eye: [-0.25, 1.28, -1.55], target: [-0.25, 0.96, 1.60], fov: 0.62, width: 228, height: 128, background: 0x8fd3ff },
      pts: [
        [-0.25, 0.96, 1.60],
        [-0.85, 1.55, 1.45],
        [0.35, 0.25, 1.75],
        [-0.45, 1.20, 2.20],
      ],
    },
    {
      name: 'perspective oblique',
      view: { eye: [7.5, 4.2, -4.5], target: [-1.5, 1.6, 4.5], fov: 0.92, width: 512, height: 288, background: 0x8fd3ff },
      pts: [
        [-1.5, 1.6, 4.5],
        [-3.0, 2.4, 3.8],
        [0.8, 0.5, 5.1],
        [-2.2, 3.1, 6.2],
      ],
    },
    {
      name: 'orthographic studio front',
      view: { eye: [0, 1.0, -3.5], target: [0, 1.0, 0], orthographicHeight: 2.2, width: 228, height: 128, background: 0x202020 },
      pts: [
        [0, 1.0, 0],
        [-0.7, 1.7, 0.2],
        [0.7, 0.3, -0.3],
        [0.2, 1.25, 0.5],
      ],
    },
    {
      name: 'orthographic aerial',
      view: { eye: [-9, 22, -8], target: [5, 1, 9], orthographicHeight: 16, width: 512, height: 288, background: 0x8fd3ff },
      pts: [
        [5, 1, 9],
        [-2, 0.12, 6],
        [8, 4.5, -2],
        [1, 3.0, 11],
      ],
    },
  ]

  for (const { name, view, pts } of cases) {
    const positions = new Float32Array(pts.length * 3)
    const normals = new Float32Array(pts.length * 3)
    const radii = new Float32Array(pts.length).fill(0.02)
    const colors = new Uint8Array(pts.length * 4).fill(255)
    for (let i = 0; i < pts.length; i++) {
      positions[3 * i] = pts[i]![0]
      positions[3 * i + 1] = pts[i]![1]
      positions[3 * i + 2] = pts[i]![2]
      normals[3 * i + 2] = -1
    }
    const group: Draw3d = { positions, normals, radii, colors, unlit: true }
    const splatProj = project3d(view, [group])
    assert.equal(splatProj.count, pts.length, `${name}: expected all points unculled`)

    const out = new Float32Array(positions.length)
    projectPoints(view, positions, out)

    for (let i = 0; i < pts.length; i++) {
      assert.ok(
        Math.abs(out[3 * i]! - splatProj.coords[4 * i]!) < 1e-4,
        `${name}[${i}] sx mismatch: ${out[3 * i]} vs ${splatProj.coords[4 * i]}`,
      )
      assert.ok(
        Math.abs(out[3 * i + 1]! - splatProj.coords[4 * i + 1]!) < 1e-4,
        `${name}[${i}] sy mismatch: ${out[3 * i + 1]} vs ${splatProj.coords[4 * i + 1]}`,
      )
      assert.ok(
        Math.abs(out[3 * i + 2]! - splatProj.coords[4 * i + 2]!) < 1e-4,
        `${name}[${i}] cz mismatch: ${out[3 * i + 2]} vs ${splatProj.coords[4 * i + 2]}`,
      )
    }
  }
})

test('renderWardrobeTriangles + finishStudioFrame enforce 1px owner-boundary silhouette ink vs un-outlined interior in ortho and perspective', () => {
  const allowed = new Set(duelPalette)
  const expectedSilhouetteInk = studioInk(0x171627)
  const rim = castRim({ base: 'studio-f' })
  const expectedRimInk = studioInk(rim.ink)
  const actorRims = new Map([[1000, rim]])

  for (const ortho of [false, true]) {
    const view = makeView(ortho)
    const { width: w, height: h } = view
    const { patch, cloud } = makeGridPatch(-0.5, 0.5, -0.4, 0.4, 2.0, BASE_FINISH, 1)
    computePatchNormals([patch], cloud)
    for (let i = 0; i < cloud.normals.length; i += 3) {
      const len = Math.hypot(cloud.normals[i]!, cloud.normals[i + 1]!, cloud.normals[i + 2]!)
      assert.ok(Math.abs(len - 1) < 1e-4, 'computePatchNormals must emit unit normals')
      assert.ok(cloud.normals[i + 2]! < -0.99, 'flipped grid normal should face -Z camera')
    }

    const run = (outline: boolean) => {
      const data = new Uint8ClampedArray(w * h * 4)
      for (let i = 0; i < data.length; i += 4) {
        data[i] = 0x8f
        data[i + 1] = 0xd3
        data[i + 2] = 0xff
        data[i + 3] = 255
      }
      const depth = new Float32Array(w * h).fill(20.0)
      const owner = new Int32Array(w * h).fill(-1)

      renderWardrobeTriangles(view, [patch], cloud, { data, depth, owner }, 1000, false)

      // Translucent overlay in front must blend RGB without claiming depth or owner.
      const { patch: overlayPatch, cloud: overlayCloud } = makeGridPatch(
        -0.15,
        0.15,
        -0.15,
        0.15,
        1.5,
        { ...BASE_FINISH, color: '#f4a380' },
        0.45,
        1,
        1,
      )
      computePatchNormals([overlayPatch], overlayCloud)
      const centerPixel = (h >> 1) * w + (w >> 1)
      const depthBeforeOverlay = depth[centerPixel]!
      renderWardrobeTriangles(view, [overlayPatch], overlayCloud, { data, depth, owner }, 1000, true)
      assert.equal(depth[centerPixel], depthBeforeOverlay, 'translucent triangle must preserve opaque depth')
      assert.equal(owner[centerPixel], 1000, 'translucent triangle must preserve opaque owner')

      finishStudioFrame(data, owner, depth, w, h, { outline, actorRims })

      for (let p = 0; p < data.length; p += 4) {
        const rgb = (data[p]! << 16) | (data[p + 1]! << 8) | data[p + 2]!
        assert.ok(allowed.has(rgb), `pixel must be quantized into duelPalette, got 0x${rgb.toString(16)}`)
      }
      return { data, owner, depth }
    }

    const withOutline = run(true)
    const withoutOutline = run(false)

    let leftBoundaryCount = 0
    let rightRimCount = 0
    let interiorCount = 0

    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x
        if (withOutline.owner[idx] !== 1000) continue
        const p = idx * 4
        const rgbOut = (withOutline.data[p]! << 16) | (withOutline.data[p + 1]! << 8) | withOutline.data[p + 2]!
        const rgbNoOut = (withoutOutline.data[p]! << 16) | (withoutOutline.data[p + 1]! << 8) | withoutOutline.data[p + 2]!

        const leftBg = withOutline.owner[idx - 1] !== 1000
        const rightBg = withOutline.owner[idx + 1] !== 1000
        const topBg = withOutline.owner[idx - w] !== 1000
        const botBg = withOutline.owner[idx + w] !== 1000

        if (!leftBg && !rightBg && !topBg && !botBg) {
          interiorCount++
          assert.equal(rgbOut, rgbNoOut, 'interior pixels must not be altered by outline pass')
          assert.notEqual(rgbOut, expectedSilhouetteInk, 'interior cloth pixel must not be silhouette ink')
        } else if (leftBg && !rightBg) {
          leftBoundaryCount++
          assert.equal(rgbOut, expectedSilhouetteInk, 'left owner-boundary pixel must receive 0x171627 quantized ink')
        } else if (rightBg) {
          rightRimCount++
          assert.equal(rgbOut, expectedRimInk, 'right owner-boundary pixel must receive castRim ink')
        }
      }
    }

    assert.ok(interiorCount > 100, `ortho=${ortho}: expected substantial interior area`)
    assert.ok(leftBoundaryCount > 10, `ortho=${ortho}: expected left silhouette border pixels`)
    assert.ok(rightRimCount > 10, `ortho=${ortho}: expected right rim border pixels`)
  }
})

test('renderWardrobeTriangles clips perspective triangles crossing Z_NEAR cleanly', () => {
  const view = makeView(false)
  const { width: w, height: h } = view
  const finish = BASE_FINISH
  const patch: WardrobePatch = {
    name: 'near-clip',
    finish,
    uv: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    indices: new Uint32Array([0, 1, 2, 3]),
    nu: 1,
    nv: 1,
    flip: true,
    opacity: 1,
  }
  const positions = new Float32Array([
    -0.5, -0.5, 0.01, // Behind Z_NEAR (0.05)
    0.5, -0.5, 0.01,  // Behind Z_NEAR (0.05)
    -0.5, 0.5, 1.5,   // In front
    0.5, 0.5, 1.5,    // In front
  ])
  const normals = new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1])
  const cloud: Cloud = {
    positions,
    normals,
    radii: new Float32Array(4).fill(0.02),
    colors: new Uint8Array(16).fill(255),
    joints: new Uint16Array(16),
    weights: new Float32Array(16).fill(0.25),
    regions: new Uint8Array(4).fill(5),
  }
  const frame = {
    data: new Uint8ClampedArray(w * h * 4),
    depth: new Float32Array(w * h).fill(Infinity),
    owner: new Int32Array(w * h).fill(-1),
  }
  renderWardrobeTriangles(view, [patch], cloud, frame, 1000, false)
  let claimed = 0
  for (let i = 0; i < frame.owner.length; i++) {
    if (frame.owner[i] === 1000) {
      claimed++
      assert.ok(frame.depth[i]! >= 0.05 - 1e-4 && Number.isFinite(frame.depth[i]!))
    }
  }
  assert.ok(claimed > 100, 'near-clipped triangle must still rasterize visible portion')
})

test('drawHairCards composites front-to-back regardless of triangle order and trims isolated wisps', () => {
  const makeTex = (r: number, g: number, b: number, a: number) => ({
    width: 2,
    height: 2,
    data: new Uint8Array([
      r, g, b, a, r, g, b, a,
      r, g, b, a, r, g, b, a,
    ]),
  })

  for (const ortho of [false, true]) {
    const view = makeView(ortho)
    const { width: w, height: h } = view

    // Two overlapping 2x2 cards at z=2.0 (semi-transparent red) and z=2.5 (opaque blue)
    // Texture encodes both halves via UV: u < 0.5 -> red (alpha 128), u >= 0.5 -> blue (alpha 255)
    const tex = {
      width: 4,
      height: 2,
      data: new Uint8Array([
        240, 30, 30, 128, 240, 30, 30, 128, 30, 30, 240, 255, 30, 30, 240, 255,
        240, 30, 30, 128, 240, 30, 30, 128, 30, 30, 240, 255, 30, 30, 240, 255,
      ]),
    }

    const positions = new Float32Array([
      // Front quad (z = 2.0)
      -0.3, -0.3, 2.0,
      0.3, -0.3, 2.0,
      0.3, 0.3, 2.0,
      -0.3, 0.3, 2.0,
      // Back quad (z = 2.5)
      -0.3, -0.3, 2.5,
      0.3, -0.3, 2.5,
      0.3, 0.3, 2.5,
      -0.3, 0.3, 2.5,
    ])
    const normals = new Float32Array(8 * 3)
    for (let i = 0; i < 8; i++) normals[3 * i + 2] = -1
    const uv = new Float32Array([
      0.1, 0.1, 0.4, 0.1, 0.4, 0.9, 0.1, 0.9,
      0.6, 0.1, 0.9, 0.1, 0.9, 0.9, 0.6, 0.9,
    ])

    const runOrder = (frontFirst: boolean) => {
      const indices = frontFirst
        ? new Uint16Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7])
        : new Uint16Array([4, 5, 6, 4, 6, 7, 0, 1, 2, 0, 2, 3])
      const cards: HairCards = { positions, normals, indices, uv, texture: tex }
      const data = new Uint8ClampedArray(w * h * 4)
      const depth = new Float32Array(w * h).fill(10.0)
      const owner = new Int32Array(w * h).fill(1000)
      drawHairCards(cards, view as LitView, { data, depth, owner }, 1000, undefined, 'hair')
      return { data, depth, owner }
    }

    const resA = runOrder(true)
    const resB = runOrder(false)
    assert.deepEqual(resA.data, resB.data, `ortho=${ortho}: front-to-back compositing must be order-independent`)
    assert.deepEqual(resA.depth, resB.depth, `ortho=${ortho}: composite depth must match frontmost card`)

    const centerIdx = (h >> 1) * w + (w >> 1)
    const p = centerIdx * 4
    // Red (240, a~0.5) over Blue (240) -> both R and B ~ 120
    assert.ok(resA.data[p]! > 90 && resA.data[p + 2]! > 90, 'front semi-transparent red must blend over back opaque blue')
    assert.ok(Math.abs(resA.depth[centerIdx]! - 2.0) < 1e-4, 'depth at overlap must be front card z=2.0')

    // Verify trim(ownerId): attach main lock (>= 32 pixels) to owner===1000, plus isolated 2x2 wisp (<= 12 px)
    const trimPositions = new Float32Array([
      // Main lock: x in [-0.5, 0.0], y in [-0.3, 0.3], z = 2.0
      -0.5, -0.3, 2.0,
      0.0, -0.3, 2.0,
      0.0, 0.3, 2.0,
      -0.5, 0.3, 2.0,
      // Tiny isolated wisp: x in [0.45, 0.49], y in [0.0, 0.04], z = 2.0 (~2x2 = 4 px <= 12 px)
      0.45, 0.0, 2.0,
      0.49, 0.0, 2.0,
      0.49, 0.04, 2.0,
      0.45, 0.04, 2.0,
    ])
    const trimNormals = new Float32Array(8 * 3)
    for (let i = 0; i < 8; i++) trimNormals[3 * i + 2] = -1
    const trimUv = new Float32Array([
      0.2, 0.2, 0.8, 0.2, 0.8, 0.8, 0.2, 0.8,
      0.2, 0.2, 0.8, 0.2, 0.8, 0.8, 0.2, 0.8,
    ])
    const trimCards: HairCards = {
      positions: trimPositions,
      normals: trimNormals,
      indices: new Uint16Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
      uv: trimUv,
      texture: makeTex(60, 80, 150, 255),
    }

    const trimData = new Uint8ClampedArray(w * h * 4)
    const trimDepth = new Float32Array(w * h).fill(10.0)
    const trimOwner = new Int32Array(w * h).fill(-1)
    const basis = buildCameraBasis(view)
    const lockCenter = projectPoint(basis, -0.25, 0, 2.0)
    const wispCenter = projectPoint(basis, 0.47, 0.02, 2.0)
    const lockCx = Math.round(lockCenter.sx)
    const lockCy = Math.round(lockCenter.sy)
    // Mark a small anchor patch inside the main lock as owner=1000
    for (let y = lockCy - 3; y <= lockCy + 3; y++) {
      for (let x = lockCx - 3; x <= lockCx + 3; x++) {
        trimOwner[y * w + x] = 1000
      }
    }

    drawHairCards(trimCards, view as LitView, { data: trimData, depth: trimDepth, owner: trimOwner }, 1000, undefined, 'hair')

    // Main lock was retained outside the original anchor patch too
    const mainIdx = (lockCy + 5) * w + lockCx
    assert.equal(trimOwner[mainIdx], 1000, `ortho=${ortho}: attached hair lock must survive trim()`)

    // Isolated wisp region (<= 12 px, detached from owner=1000 and border) must have zero owner=1000 pixels
    const wx0 = Math.max(0, Math.floor(wispCenter.sx) - 5)
    const wx1 = Math.min(w - 1, Math.ceil(wispCenter.sx) + 5)
    const wy0 = Math.max(0, Math.floor(wispCenter.sy) - 5)
    const wy1 = Math.min(h - 1, Math.ceil(wispCenter.sy) + 5)
    let wispRemaining = 0
    for (let y = wy0; y <= wy1; y++) {
      for (let x = wx0; x <= wx1; x++) {
        if (trimOwner[y * w + x] === 1000) wispRemaining++
      }
    }
    assert.equal(wispRemaining, 0, `ortho=${ortho}: isolated tiny wisp (<=12 px) must be trimmed`)
  }

  // Also test transformCardMesh rotation + translation + in-place buffer reuse
  const rest: HairCards = {
    positions: new Float32Array([1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 1, 0]),
    indices: new Uint16Array([0, 1, 0]),
    uv: new Float32Array([0, 0, 1, 1]),
    texture: makeTex(10, 20, 30, 255),
  }
  const palette = new Float32Array(32)
  // Joint 1: 90 deg rotation around Z + translation (2, 3, 4)
  palette[16] = 0
  palette[17] = 1
  palette[18] = 0
  palette[20] = -1
  palette[21] = 0
  palette[22] = 0
  palette[24] = 0
  palette[25] = 0
  palette[26] = 1
  palette[28] = 2
  palette[29] = 3
  palette[30] = 4
  palette[31] = 1
  const out: HairCards = {
    positions: new Float32Array(rest.positions.length),
    normals: new Float32Array(rest.normals.length),
    indices: rest.indices,
    uv: rest.uv,
    texture: rest.texture,
  }
  const transformed = transformCardMesh(rest, palette, 1, out)
  assert.equal(transformed, out, 'transformCardMesh must reuse provided output buffer')
  assert.ok(Math.abs(transformed.positions[0]! - 2) < 1e-5)
  assert.ok(Math.abs(transformed.positions[1]! - 4) < 1e-5)
  assert.ok(Math.abs(transformed.positions[2]! - 4) < 1e-5)
  assert.ok(Math.abs(transformed.normals[3]! - -1) < 1e-5)
  assert.ok(Math.abs(transformed.normals[4]! - 0) < 1e-5)
})

test('prepareSkinInk and shadeCastBody lock warm skin to the 5-tone ramp without turning sclera pink', () => {
  const FIVE_TONES = new Set([0xac6f6e, 0xd28d7a, 0xe59a7c, 0xfbaa84, 0xffd59b])
  const SCLERA_TONES = new Set([0xa6aeba, 0xcdd2da, 0xf5f7fa])

  // Build synthetic cloud with:
  // - 5 face skin splats (region=1) facing from shadow to full key
  // - 2 lid skin splats (region=8, warm skin color)
  // - 3 sclera splats (region=8, neutral off-white)
  // - 1 dark iris/lash splat (region=8, dark)
  const testNormals: [number, number, number][] = [
    [Math.sqrt(1 - 0.5 * 0.5), 0, 0.5],    // dot = -0.5  -> band 0 (0.66)
    [Math.sqrt(1 - 0.1 * 0.1), 0, 0.1],    // dot = -0.1  -> band 1 (0.80)
    [Math.sqrt(1 - 0.25 * 0.25), 0, -0.25], // dot = 0.25  -> band 2 (0.95)
    [0.8, 0, -0.6],                        // dot = 0.60  -> band 3 (1.06)
    [Math.sqrt(1 - 0.9 * 0.9), 0, -0.9],   // dot = 0.90  -> band 4 (1.18)
    [0, 0, 1],                             // lid shadow
    [0, 0, -1],                            // lid lit
    [0, 0, 1],                             // sclera shadow
    [0, 0, -0.5],                          // sclera mid
    [0, 0, -1],                            // sclera lit
    [0, 0, -1],                            // iris/brow dark
  ]
  const n = testNormals.length
  const positions = new Float32Array(n * 3)
  const normals = new Float32Array(n * 3)
  const radii = new Float32Array(n).fill(0.01)
  const colors = new Uint8Array(n * 4)
  const joints = new Uint16Array(n * 4)
  const weights = new Float32Array(n * 4)
  const regions = new Uint8Array([1, 1, 1, 1, 1, 8, 8, 8, 8, 8, 8])

  for (let i = 0; i < n; i++) {
    normals[3 * i] = testNormals[i]![0]
    normals[3 * i + 1] = testNormals[i]![1]
    normals[3 * i + 2] = testNormals[i]![2]
    weights[4 * i] = 1
    const p = i * 4
    if (i < 7) {
      // Warm anime skin tone
      colors[p] = 0xf3
      colors[p + 1] = 0xb4
      colors[p + 2] = 0x8a
    } else if (i < 10) {
      // Neutral sclera
      colors[p] = 236
      colors[p + 1] = 238
      colors[p + 2] = 242
    } else {
      // Dark iris/lash
      colors[p] = 40
      colors[p + 1] = 32
      colors[p + 2] = 62
    }
    colors[p + 3] = 255
  }

  const cloud: Cloud = { positions, normals, radii, colors, joints, weights, regions }
  const light = [0, 0, -1]
  const poseOpen = makePose({ face: { blink: 0, squint: 0, gazeX: 0, gazeY: 0 } })
  const poseBlink = makePose({ face: { blink: 1, squint: 0, gazeX: 0, gazeY: 0 } })

  // Direct studioLight + prepareSkinInk
  const lit = studioLight(cloud, light)
  const applyInk = prepareSkinInk(cloud, { end: n, sourceColors: cloud.colors })
  assert.ok(applyInk, 'expected prepareSkinInk callback for original warm complexion')
  applyInk!(cloud.colors, lit, poseOpen, light)

  const seenSkinTones = new Set<number>()
  for (let i = 0; i < 7; i++) {
    const p = i * 4
    const rgb = (lit[p]! << 16) | (lit[p + 1]! << 8) | lit[p + 2]!
    assert.ok(FIVE_TONES.has(rgb), `skin/lid splat ${i} got 0x${rgb.toString(16)} outside 5-tone ramp`)
    seenSkinTones.add(rgb)
  }
  assert.equal(seenSkinTones.size, 5, `expected all 5 warm tones across normal sweep, got ${seenSkinTones.size}`)

  for (let i = 7; i < 10; i++) {
    const p = i * 4
    const r = lit[p]!, g = lit[p + 1]!, b = lit[p + 2]!
    const rgb = (r << 16) | (g << 8) | b
    assert.ok(SCLERA_TONES.has(rgb), `sclera splat ${i} got 0x${rgb.toString(16)} outside neutral sclera ramp`)
    assert.ok(r <= g && g <= b, `sclera splat ${i} must stay neutral/cool, not pink (${r}, ${g}, ${b})`)
  }

  // Blinking darkens sclera toward shadow ink 0xa6aeba
  const viewDay: LitView = { ...makeView(false), light }
  const shadedBlink = shadeCastBody(cloud, viewDay, { end: n, sourceColors: cloud.colors }, poseBlink)
  const litScleraBlink = (shadedBlink[9 * 4]! << 16) | (shadedBlink[9 * 4 + 1]! << 8) | shadedBlink[9 * 4 + 2]!
  assert.equal(litScleraBlink, 0xa6aeba, 'full blink must shade sclera with neutral shadow ink')

  // Night / Sunset lamps path also keeps sclera neutral (never pink)
  for (const weatherName of ['Dusk', 'Night']) {
    const litView: LitView = { ...makeView(false), light: [...light] }
    applySceneLighting(litView, lightingFromScene(weatherName, light))
    const shaded = shadeCastBody(cloud, litView, { end: n, sourceColors: cloud.colors }, poseOpen)
    for (let i = 7; i < 10; i++) {
      const p = i * 4
      const r = shaded[p]!, g = shaded[p + 1]!, b = shaded[p + 2]!
      assert.ok(r <= b + 2 && Math.abs(r - g) <= 8, `${weatherName}: sclera[${i}] must not shift pink (${r}, ${g}, ${b})`)
    }
  }

  // Verify cast-stage shadeStudioActor delegates cleanly to studioLight
  const stageLit = shadeStudioActor(cloud, light)
  const directLit = studioLight(cloud, light)
  assert.deepEqual(stageLit, directLit, 'shadeStudioActor must match studioLight output')
})

test('encodeWardrobeBundle/decodeWardrobeBundle and encodeCardsBundle/decodeCardsBundle roundtrip including _role preservation', () => {
  const { cloud: c0, patches: _ignored } = (() => {
    const g = makeGridPatch(-0.4, 0.4, 0.1, 0.9, 0.1, BASE_FINISH, 1, 1, 1)
    return { cloud: g.cloud, patches: [g.patch] }
  })()
  const baseIndices = new Uint32Array([0, 1, 2, 3])
  const baseUv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1])

  const patches: WardrobePatch[] = [
    { name: 'cloth', finish: { ...BASE_FINISH }, uv: baseUv, indices: baseIndices, nu: 1, nv: 1, flip: false, opacity: 1 },
    { name: 'buckle', finish: hardwareFinish(BASE_FINISH), uv: baseUv, indices: baseIndices, nu: 1, nv: 1, flip: true, opacity: 1 },
    { name: 'seam-u', finish: stitchFinish(BASE_FINISH, 'u'), uv: baseUv, indices: baseIndices, nu: 1, nv: 1, flip: false, opacity: 1 },
    { name: 'seam-v', finish: stitchFinish(BASE_FINISH, 'v'), uv: baseUv, indices: baseIndices, nu: 1, nv: 1, flip: false, opacity: 1 },
    { name: 'badge', finish: patchFinish({ ...BASE_FINISH, patch: 'star' }), uv: baseUv, indices: baseIndices, nu: 1, nv: 1, flip: false, opacity: 0.85 },
  ]
  const bundle: WardrobeBundle = { cloud: c0, patches }

  const encodedWardrobe = encodeWardrobeBundle(bundle)
  const decodedWardrobe = decodeWardrobeBundle(encodedWardrobe)

  assert.deepEqual(decodedWardrobe.cloud.positions, c0.positions)
  assert.deepEqual(decodedWardrobe.cloud.normals, c0.normals)
  assert.deepEqual(decodedWardrobe.cloud.radii, c0.radii)
  assert.deepEqual(decodedWardrobe.cloud.colors, c0.colors)
  assert.deepEqual(decodedWardrobe.cloud.joints, c0.joints)
  assert.deepEqual(decodedWardrobe.cloud.weights, c0.weights)
  assert.deepEqual(decodedWardrobe.cloud.regions, c0.regions)

  assert.equal(decodedWardrobe.patches.length, patches.length)
  assert.equal(decodedWardrobe.patches[0]!.finish._role, undefined)
  assert.equal(isHardware(decodedWardrobe.patches[0]!.finish), false)
  assert.equal(decodedWardrobe.patches[1]!.finish._role, 'hardware')
  assert.equal(isHardware(decodedWardrobe.patches[1]!.finish), true)
  assert.equal(decodedWardrobe.patches[2]!.finish._role, 'u')
  assert.equal(decodedWardrobe.patches[3]!.finish._role, 'v')
  assert.equal(decodedWardrobe.patches[4]!.finish._role, 'patch')
  assert.ok(Math.abs(decodedWardrobe.patches[4]!.opacity - 0.85) < 1e-6)

  for (let i = 0; i < patches.length; i++) {
    const origColor = shade(patches[i]!.finish, 0.35, 0.5, 0, 0, 1, 0.002)
    const roundtripColor = shade(decodedWardrobe.patches[i]!.finish, 0.35, 0.5, 0, 0, 1, 0.002)
    assert.equal(roundtripColor, origColor, `shade() output must match for patch ${patches[i]!.name}`)
  }

  // Cards roundtrip
  const cards: HairCards = {
    positions: new Float32Array([0, 1.5, 0, 0.2, 1.5, 0, 0.2, 1.7, 0.05, 0, 1.7, 0.05]),
    normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    uv: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    texture: {
      width: 2,
      height: 2,
      data: new Uint8Array([
        10, 20, 30, 255, 40, 50, 60, 200,
        70, 80, 90, 100, 100, 110, 120, 0,
      ]),
    },
  }
  const encodedCards = encodeCardsBundle(cards)
  const decodedCards = decodeCardsBundle(encodedCards)
  assert.deepEqual(decodedCards.positions, cards.positions)
  assert.deepEqual(decodedCards.normals, cards.normals)
  assert.deepEqual(decodedCards.indices, cards.indices)
  assert.deepEqual(decodedCards.uv, cards.uv)
  assert.equal(decodedCards.texture.width, cards.texture.width)
  assert.equal(decodedCards.texture.height, cards.texture.height)
  assert.deepEqual(decodedCards.texture.data, cards.texture.data)

  assert.throws(() => decodeWardrobeBundle(new Uint8Array([1, 2, 3])), /Truncated/)
  assert.throws(() => decodeCardsBundle(new Uint8Array([1, 2, 3])), /Truncated/)
})
