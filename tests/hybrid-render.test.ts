import assert from 'node:assert/strict'
import test from 'node:test'
import { project3d, render3d, type Draw3d, type View3d } from '@automataframework/splat/browser'
import { World } from '@portable-scene/player'
import { queens } from '../src/block.ts'
import { compileBlock } from '../src/sectors.ts'
import { compileSurfaces, DEFAULT_SURFACE_SCALE, type CompiledSurfaces, type SurfaceQuad, type Vec3 } from '../src/surfaces.ts'
import { weather } from '../src/weather.ts'
import { automataMaterials } from '../src/automata/materials.ts'
import { resurrect64 } from '../src/automata/palette.ts'
import { duelPalette } from '../src/private/duel-palette.ts'
import { projectPoint, renderBackdrop, renderGlassPass } from '../src/render/surfaces.ts'
import { finishFrame, resolveResolution } from '../src/render/profile.ts'

function makePointsGroup(points: Vec3[], color = 0xffffff, radius = 0.08): Draw3d {
  const positions = new Float32Array(points.length * 3)
  const normals = new Float32Array(points.length * 3)
  const radii = new Float32Array(points.length)
  const colors = new Uint8Array(points.length * 4)
  const r = (color >> 16) & 255
  const g = (color >> 8) & 255
  const b = color & 255
  for (let i = 0; i < points.length; i++) {
    positions[3 * i] = points[i]![0]
    positions[3 * i + 1] = points[i]![1]
    positions[3 * i + 2] = points[i]![2]
    normals[3 * i + 2] = -1
    radii[i] = radius
    colors[4 * i] = r
    colors[4 * i + 1] = g
    colors[4 * i + 2] = b
    colors[4 * i + 3] = 255
  }
  return { positions, normals, radii, colors, unlit: true }
}

function makeQuad(
  id: string,
  z: number,
  tint: number,
  opacity = 1,
  x0 = -3,
  x1 = 3,
  y0 = 0,
  y1 = 3,
): SurfaceQuad {
  return {
    id,
    sector: 'sidewalk',
    region: 'sidewalk',
    layer: 0,
    role: 'wall',
    verts: [
      [x0, y0, z],
      [x1, y0, z],
      [x1, y1, z],
      [x0, y1, z],
    ],
    normal: [0, 0, -1],
    uv: [
      [0, 0],
      [x1 - x0, 0],
      [x1 - x0, y1 - y0],
      [0, y1 - y0],
    ],
    material: opacity < 1 ? 'glass' : 'plaster',
    tint,
    scale: DEFAULT_SURFACE_SCALE,
    condition: 'pristine',
    atlas: 'residual',
    opacity,
    emissive: 1,
  }
}

function makeQuadSurfaces(quads: SurfaceQuad[]): CompiledSurfaces {
  return {
    version: '1.0',
    revision: 'synthetic',
    quads,
    tris: [],
    fallbackAssemblyIds: [],
  }
}

function pixelRgb(data: Uint8ClampedArray, width: number, x: number, y: number): [number, number, number] {
  const idx = (y * width + x) * 4
  return [data[idx]!, data[idx + 1]!, data[idx + 2]!]
}

test('projectPoint maintains exact projection parity with @automataframework/splat/browser project3d', () => {
  const cases: { name: string; view: View3d; points: Vec3[] }[] = [
    {
      name: 'Street wide',
      view: { eye: [-7.5, 1.8, -6], target: [-1.8, 2.35, 4], fov: 0.88, width: 512, height: 288, background: 0x8fd3ff },
      points: [
        [-1.8, 2.35, 4],
        [-3.0, 1.2, 4],
        [0.4, 3.1, 6.2],
        [-4.5, 0.5, 2.5],
        [1.2, 5.8, 8.0],
      ],
    },
    {
      name: 'Grocery close',
      view: { eye: [-3, 1.8, 4.9], target: [-5.1, 1.33, 9.24], fov: 1.2, width: 228, height: 128, background: 0x8fd3ff },
      points: [
        [-5.1, 1.33, 9.24],
        [-5.8, 1.9, 9.5],
        [-4.4, 0.8, 8.7],
        [-6.2, 1.2, 10.6],
      ],
    },
    {
      name: 'Oblique angle',
      view: { eye: [9.5, 6.4, -5.2], target: [-2.0, 1.8, 5.5], fov: 0.96, width: 512, height: 288, background: 0x8fd3ff },
      points: [
        [-2.0, 1.8, 5.5],
        [-4.0, 2.8, 4.0],
        [1.5, 0.5, 3.2],
        [-6.0, 4.1, 7.2],
      ],
    },
    {
      name: 'Orthographic aerial',
      view: { eye: [-9, 22, -8], target: [5, 1, 9], orthographicHeight: 16, width: 512, height: 288, background: 0x8fd3ff },
      points: [
        [5, 1, 9],
        [-2, 0.12, 6],
        [9, 5.5, -4],
        [0, 3.2, 11],
      ],
    },
  ]

  for (const { name, view, points } of cases) {
    const group = makePointsGroup(points)
    const proj = project3d(view, [group])
    assert.equal(proj.count, points.length, `${name}: all test points must stay inside frustum`)
    for (let i = 0; i < points.length; i++) {
      const actual = projectPoint(view, points[i]!)
      const sx = proj.coords[4 * i]!
      const sy = proj.coords[4 * i + 1]!
      const cz = proj.coords[4 * i + 2]!
      assert.ok(Math.abs(actual.sx - sx) < 1e-4, `${name}[${i}] sx diff ${Math.abs(actual.sx - sx)}`)
      assert.ok(Math.abs(actual.sy - sy) < 1e-4, `${name}[${i}] sy diff ${Math.abs(actual.sy - sy)}`)
      assert.ok(Math.abs(actual.cz - cz) < 1e-4, `${name}[${i}] cz diff ${Math.abs(actual.cz - cz)}`)
    }
  }
})

test('hybrid depth buffer occlusion lets closer splats win and lets closer backdrop walls occlude farther splats', () => {
  const block = compileBlock(queens())
  const world = new World(block)
  const sky = weather(block, world, 'Day')
  const view: View3d = {
    eye: [0, 1.5, 0],
    target: [0, 1.5, 10],
    fov: 0.9,
    width: 128,
    height: 72,
    background: 0x000000,
    ambient: 1,
    light: [0, 0, -1],
  }

  const wallBackdrop = renderBackdrop(view, makeQuadSurfaces([makeQuad('wall-6', 6, 0x2060c0)]), world, sky, automataMaterials)
  const cx = 64
  const cy = 36
  const centerIdx = cy * view.width + cx
  const wallRgb = pixelRgb(wallBackdrop.data, view.width, cx, cy)
  assert.ok(Math.abs(wallBackdrop.depth[centerIdx]! - 6) < 1e-4)
  assert.ok(wallRgb[2] > wallRgb[0] + 40, 'backdrop wall pixel should reflect blue wall tint')

  // Closer splat at z=3 beats wall at z=6
  const closerSplat = makePointsGroup([[0, 1.5, 3]], 0xf02828, 0.45)
  const frontResult = render3d(view, [closerSplat], wallBackdrop)
  assert.equal(frontResult.owner[centerIdx], 0, 'closer splat must claim pixel ownership')
  assert.ok(frontResult.visible[0]! > 0)
  assert.ok(Math.abs(frontResult.depth[centerIdx]! - 3) < 1e-4)
  assert.deepEqual(pixelRgb(frontResult.data, view.width, cx, cy), [240, 40, 40])

  // Farther splat at z=9 is occluded by wall at z=6
  const fartherSplat = makePointsGroup([[0, 1.5, 9]], 0xf02828, 0.45)
  const backResult = render3d(view, [fartherSplat], wallBackdrop)
  assert.equal(backResult.owner[centerIdx], -1, 'occluded splat must not overwrite wall owner')
  assert.equal(backResult.visible[0], 0, 'occluded splat must have zero visible pixels')
  assert.ok(Math.abs(backResult.depth[centerIdx]! - 6) < 1e-4)
  assert.deepEqual(pixelRgb(backResult.data, view.width, cx, cy), wallRgb)
})

test('renderGlassPass blends translucent glazing over background geometry while preserving foreground splat and wall occlusion', () => {
  const block = compileBlock(queens())
  const world = new World(block)
  const sky = weather(block, world, 'Day')
  const view: View3d = {
    eye: [0, 1.5, 0],
    target: [0, 1.5, 10],
    fov: 0.9,
    width: 160,
    height: 90,
    background: 0x000000,
    ambient: 1,
    light: [0, 0, -1],
  }

  const opaqueSurfaces = makeQuadSurfaces([
    makeQuad('left-fg-wall', 2.5, 0xd05020, 1, -3, -1, 0, 3),
    makeQuad('back-wall', 7.0, 0x203868, 1, -3, 3, 0, 3),
  ])
  const glassSurfaces = makeQuadSurfaces([
    makeQuad('mid-glass', 4.5, 0x50e8ff, 0.55, -3, 3, 0, 3),
  ])

  const backdrop = renderBackdrop(view, opaqueSurfaces, world, sky, automataMaterials)
  const fgSplat = makePointsGroup([[0, 1.5, 2.8]], 0xe82020, 0.35)
  const frame = render3d(view, [fgSplat], backdrop)

  const ptLeftWall = projectPoint(view, [-1.6, 1.5, 2.5])
  const ptFgSplat = projectPoint(view, [0, 1.5, 2.8])
  const ptBgWall = projectPoint(view, [1.5, 1.5, 7.0])

  const pxLeft = [Math.floor(ptLeftWall.sx), Math.floor(ptLeftWall.sy)] as const
  const pxSplat = [Math.floor(ptFgSplat.sx), Math.floor(ptFgSplat.sy)] as const
  const pxBg = [Math.floor(ptBgWall.sx), Math.floor(ptBgWall.sy)] as const

  const beforeLeft = pixelRgb(frame.data, view.width, ...pxLeft)
  const beforeSplat = pixelRgb(frame.data, view.width, ...pxSplat)
  const beforeBg = pixelRgb(frame.data, view.width, ...pxBg)
  const bgIdx = pxBg[1] * view.width + pxBg[0]
  const bgDepthBefore = frame.depth[bgIdx]!
  assert.ok(Math.abs(bgDepthBefore - 7.0) < 1e-4)

  renderGlassPass(view, glassSurfaces, world, sky, frame)

  const afterLeft = pixelRgb(frame.data, view.width, ...pxLeft)
  const afterSplat = pixelRgb(frame.data, view.width, ...pxSplat)
  const afterBg = pixelRgb(frame.data, view.width, ...pxBg)

  // Foreground opaque wall (z=2.5) and foreground splat (z=2.8) occlude glass at z=4.5
  assert.deepEqual(afterLeft, beforeLeft, 'closer opaque wall must occlude translucent glass')
  assert.deepEqual(afterSplat, beforeSplat, 'closer opaque splat must occlude translucent glass')

  // Exposed background wall (z=7.0 > z=4.5) blends toward cyan glass tint while preserving opaque depth
  assert.ok(afterBg[1] > beforeBg[1] + 20, 'glass pass increases green channel toward cyan tint')
  assert.ok(afterBg[2] > beforeBg[2] + 20, 'glass pass increases blue channel toward cyan tint')
  assert.equal(frame.depth[bgIdx], bgDepthBefore, 'translucent glass must preserve underlying opaque depth')
})

test('resolveResolution maps close vs wide views and always honors explicit preset overrides', () => {
  const closeEye = [-3.4, 1.5, 0.7]
  const closeTarget = [-3.4, 1.52, 4.0] // dist = 3.30 m
  const streetEye = [-7.5, 1.8, -6]
  const streetTarget = [-1.8, 2.35, 4] // dist = 11.52 m

  assert.deepEqual(resolveResolution('auto', closeEye, closeTarget), {
    width: 228,
    height: 128,
    tier: 'pixel128',
  })
  assert.deepEqual(resolveResolution('auto', [0, 0, 0], [0, 0, 2.0]), {
    width: 228,
    height: 128,
    tier: 'pixel128',
  })
  assert.deepEqual(resolveResolution('auto', streetEye, streetTarget), {
    width: 512,
    height: 288,
    tier: 'kof288',
  })
  assert.deepEqual(resolveResolution('auto', [0, 0, 0], [0, 0, 5.5]), {
    width: 512,
    height: 288,
    tier: 'kof288',
  })

  // Explicit presets override camera distance
  assert.deepEqual(resolveResolution('pixel128', streetEye, streetTarget), {
    width: 228,
    height: 128,
    tier: 'pixel128',
  })
  assert.deepEqual(resolveResolution('kof288', closeEye, closeTarget), {
    width: 512,
    height: 288,
    tier: 'kof288',
  })
})

test('finishFrame quantizes all output pixels strictly into duelPalette or resurrect64 with outline true and false', () => {
  const block = compileBlock(queens())
  const world = new World(block)
  const surfaces = compileSurfaces(block)
  const sky = weather(block, world, 'Day')
  const view: View3d = {
    eye: [-7.5, 1.8, -6],
    target: [-1.8, 2.35, 4],
    fov: 0.88,
    width: 228,
    height: 128,
    ...sky.view,
  }

  const backdrop = renderBackdrop(view, surfaces, world, sky, automataMaterials)
  const postBoxSplat = makePointsGroup([[-3.5, 1.2, 2.0], [-2.5, 2.0, 3.0]], 0xea4f36, 0.35)
  const rendered = render3d(view, [postBoxSplat], backdrop)
  renderGlassPass(view, surfaces, world, sky, rendered)

  const checkPalette = (palette: readonly number[], name: string, outline: boolean) => {
    const allowed = new Set(palette)
    const buf = rendered.data.slice()
    finishFrame(buf, rendered.depth, view.width, view.height, palette, { outline })
    for (let i = 0; i < buf.length; i += 4) {
      const rgb = (buf[i]! << 16) | (buf[i + 1]! << 8) | buf[i + 2]!
      assert.ok(allowed.has(rgb), `${name} (outline=${outline}) produced out-of-palette pixel 0x${rgb.toString(16)}`)
    }
    return buf
  }

  const duelNoOutline = checkPalette(duelPalette, 'duelPalette', false)
  const duelWithOutline = checkPalette(duelPalette, 'duelPalette', true)
  const resNoOutline = checkPalette(resurrect64, 'resurrect64', false)
  const resWithOutline = checkPalette(resurrect64, 'resurrect64', true)

  // Depth discontinuities in the Queens scene should trigger visible ink edges when outline=true
  assert.notDeepEqual(duelWithOutline, duelNoOutline, 'outline=true should mark depth edges for duelPalette')
  assert.notDeepEqual(resWithOutline, resNoOutline, 'outline=true should mark depth edges for resurrect64')
})
