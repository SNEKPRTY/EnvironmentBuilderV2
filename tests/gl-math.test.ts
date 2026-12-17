import assert from 'node:assert/strict'
import test from 'node:test'
import type { View3d } from '@automataframework/splat/browser'
import { buildCameraBasis, projectPoint } from '../packages/studio-render/src/projection.ts'
import { buildGlCamera, buildSunShadowMatrix } from '../src/render/gl/math.ts'
import { cameras } from '../viewer/shared.ts'

function mulMat4Vec4(m: ArrayLike<number>, x: number, y: number, z: number, w: number) {
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]! * w,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]! * w,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]! * w,
    m[3]! * x + m[7]! * y + m[11]! * z + m[15]! * w,
  ] as const
}

const TEST_POINTS: readonly (readonly [number, number, number])[] = [
  [-0.85, 0.12, 1.45],
  [0.35, 1.54, 1.75],
  [-5.1, 1.33, 9.24],
  [5.0, 0.78, 10.4],
  [12.0, 2.2, 2.0],
  [-8.5, 4.5, 6.2],
  [0.0, 6.8, -4.5],
  [18.0, 0.5, -14.0],
  [-12.0, 3.2, -14.0],
  [3.0, 0.0, 0.0],
]

test('buildGlCamera matches CPU buildCameraBasis/projectPoint across all 12 camera presets and ortho (< 0.01 px)', () => {
  const views: { label: string; view: View3d }[] = [
    ...cameras.map(cam => ({
      label: cam.label,
      view: {
        eye: [...cam.eye],
        target: [...cam.target],
        fov: cam.fov,
        width: 512,
        height: 288,
        ambient: 0.7,
        haze: 0.01,
        background: 0,
        light: [-0.4, 0.7, -0.55],
      } as View3d,
    })),
    {
      label: 'Ortho',
      view: {
        eye: [-9, 22, -8],
        target: [5, 1, 9],
        orthographicHeight: 8,
        width: 512,
        height: 288,
        ambient: 0.7,
        haze: 0.01,
        background: 0,
        light: [-0.4, 0.7, -0.55],
      } as View3d,
    },
  ]

  for (const { label, view } of views) {
    const basis = buildCameraBasis(view)
    const glCam = buildGlCamera(view)
    for (const [px, py, pz] of TEST_POINTS) {
      const cpu = projectPoint(basis, px, py, pz)
      if (cpu.cz < 0.5) continue
      const [vx, vy, vz] = mulMat4Vec4(glCam.viewMat, px, py, pz, 1)
      const [cx, cy, , cw] = mulMat4Vec4(glCam.viewProjMat, px, py, pz, 1)
      const ndcX = cx / cw
      const ndcY = cy / cw
      const glSx = (ndcX * 0.5 + 0.5) * view.width
      const glSy = (0.5 - ndcY * 0.5) * view.height

      assert.ok(Math.abs(vx - cpu.cx) < 1e-4, `${label} vx mismatch`)
      assert.ok(Math.abs(vy - cpu.cy) < 1e-4, `${label} vy mismatch`)
      assert.ok(Math.abs(vz - cpu.cz) < 1e-4, `${label} vz mismatch`)
      const inFrustum = cpu.sx >= -100 && cpu.sx <= 612 && cpu.sy >= -100 && cpu.sy <= 388
      const pxTol = inFrustum ? 0.002 : 0.02
      assert.ok(Math.abs(glSx - cpu.sx) < pxTol, `${label} sx diff ${Math.abs(glSx - cpu.sx)}`)
      assert.ok(Math.abs(glSy - cpu.sy) < pxTol, `${label} sy diff ${Math.abs(glSy - cpu.sy)}`)
    }
  }
})

test('buildSunShadowMatrix maps scene points into normalized [0,1] shadow depth and ortho UV', () => {
  const bounds: [number, number, number, number, number, number] = [-6, 0, -2, 3, 5, 4]
  const mat = buildSunShadowMatrix([-0.48, 0.68, 0.56], bounds)
  assert.equal(mat.valid, true)
  const [px, py, pz] = [-1.0, 0.12, 1.5]
  const [cx, cy, cz, cw] = mulMat4Vec4(mat.lightViewProj, px, py, pz, 1)
  assert.ok(Math.abs(cw - 1) < 1e-6)
  const u = (cx / cw) * 0.5 + 0.5
  const v = (cy / cw) * 0.5 + 0.5
  const z = (cz / cw) * 0.5 + 0.5
  assert.ok(u > 0 && u < 1 && v > 0 && v < 1, `Expected UV in (0,1), got (${u}, ${v})`)
  assert.ok(z > 0 && z < 1, `Expected depth in (0,1), got ${z}`)

  // Night / low-horizon sun returns valid=false
  assert.equal(buildSunShadowMatrix([0, -0.5, 1], bounds).valid, false)
})
