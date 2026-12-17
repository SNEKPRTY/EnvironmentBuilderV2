import type { View3d } from '@automataframework/splat/browser'
import { skinCloud, type Cloud, type Pose } from '@portable-scene/player'
import type { ScenePointLight } from '../../../src/render/scene-lights.ts'
import { sampleActorPointLight } from '../../../src/render/scene-lights.ts'
import type { SectorOcclusionIndex } from '../../../src/render/sector-occlusion.ts'
import type {
  GlActorMeshSet,
  GlActorShadowPool,
  GlBloomMode,
  GlCardMeshData,
  GlCastBridge,
  GlClothLampsUniform,
  GlGarmentAtlasData,
  GlGarmentMeshData,
  GlPreparedActorFrame,
  GlWeatherMode,
} from '../../../src/render/gl/types.ts'
import type { HairCards } from './card-render.ts'
import type { WardrobeBundle } from './cast-bundle.ts'
import { fabricAtlas } from './fabric-atlas.ts'
import {
  applySceneLighting,
  colors as lightingColors,
  lightingFromScene,
  type LitView,
} from './lighting.ts'
import { studioInk } from './palette.ts'
import { buildCameraBasis, projectPoint } from './projection.ts'
import { castRim, shadeCastBody } from './skin-ink.ts'
import {
  conditionIds,
  hardwareIds,
  isHardware,
  materials,
  patchIds,
  patternIds,
  withFinishRole,
  type Finish,
} from './textiles.ts'
import { computePatchNormals } from './wardrobe-raster.ts'

export interface StudioGlActorRuntime {
  id: string
  base: 'studio-m' | 'studio-f'
  headJointIndex: number
  wardrobe: WardrobeBundle
  cards: HairCards
  lashes?: HairCards
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  const n = parseInt(hex.startsWith('#') ? hex.slice(1) : hex, 16)
  if (!Number.isFinite(n)) return [0, 0, 0]
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function buildGarmentAtlas(): GlGarmentAtlasData {
  const layers = materials.map(mat => {
    const bytes = atob(fabricAtlas[mat])
    const out = new Uint8Array(128 * 128)
    for (let i = 0; i < out.length; i++) out[i] = bytes.charCodeAt(i)
    return out
  })
  return { size: 128, layers }
}

function finishRoleId(f: Finish): number {
  const withRole = withFinishRole(f)
  const r = withRole._role
  if (r === 'hardware' || isHardware(withRole)) return 1
  if (r === 'u') return 2
  if (r === 'v') return 3
  if (r === 'patch') return 4
  return 0
}

function buildGlGarmentMesh(bundle: WardrobeBundle): GlGarmentMeshData {
  const { cloud, patches } = bundle
  const restNormals = new Float32Array(cloud.normals.length)
  computePatchNormals(patches, { positions: cloud.positions, normals: restNormals })

  let totalCorners = 0
  for (const p of patches) totalCorners += p.indices.length
  const vertices = new Float32Array(totalCorners * 17)
  const patchParams = new Float32Array(Math.max(1, patches.length) * 16)

  const opaqueIdx: number[] = []
  const transIdx: number[] = []

  const pos = cloud.positions
  const colors = cloud.colors
  const joints = cloud.joints
  const weights = cloud.weights

  let vWrite = 0
  let cornerOffset = 0
  for (let pIdx = 0; pIdx < patches.length; pIdx++) {
    const patch = patches[pIdx]!
    const { finish, indices: id, uv, nu, nv, opacity } = patch

    const dye = parseHexRgb(finish.color)
    const trim = parseHexRgb(finish.trim)
    const thread = parseHexRgb(finish.thread)
    const roleId = finishRoleId(finish)
    const matIdx = Math.max(0, materials.indexOf(finish.material))
    const patIdx = Math.max(0, patternIds.indexOf(finish.pattern))
    const condIdx = Math.max(0, conditionIds.indexOf(finish.condition))
    const hwIdx = Math.max(0, hardwareIds.indexOf(finish.hardware))
    const patchStyleIdx = Math.max(0, patchIds.indexOf(finish.patch))
    const packedFlags = matIdx + (patIdx << 4) + (condIdx << 6) + (hwIdx << 8) + (patchStyleIdx << 10)

    const pBase = pIdx * 16
    patchParams[pBase] = dye[0]
    patchParams[pBase + 1] = dye[1]
    patchParams[pBase + 2] = dye[2]
    patchParams[pBase + 3] = finish.textureScale || 1
    patchParams[pBase + 4] = trim[0]
    patchParams[pBase + 5] = trim[1]
    patchParams[pBase + 6] = trim[2]
    patchParams[pBase + 7] = roleId
    patchParams[pBase + 8] = thread[0]
    patchParams[pBase + 9] = thread[1]
    patchParams[pBase + 10] = thread[2]
    patchParams[pBase + 11] = packedFlags
    patchParams[pBase + 12] = opacity
    patchParams[pBase + 13] = 0
    patchParams[pBase + 14] = 0
    patchParams[pBase + 15] = 0

    for (let k = 0; k < id.length; k++) {
      const vid = id[k]!
      const j3 = vid * 3
      const j4 = vid * 4
      const uv2 = k * 2
      vertices[vWrite++] = pos[j3]!
      vertices[vWrite++] = pos[j3 + 1]!
      vertices[vWrite++] = pos[j3 + 2]!
      vertices[vWrite++] = restNormals[j3]!
      vertices[vWrite++] = restNormals[j3 + 1]!
      vertices[vWrite++] = restNormals[j3 + 2]!
      vertices[vWrite++] = uv[uv2]!
      vertices[vWrite++] = uv[uv2 + 1]!
      vertices[vWrite++] = joints[j4] ?? 0
      vertices[vWrite++] = joints[j4 + 1] ?? 0
      vertices[vWrite++] = joints[j4 + 2] ?? 0
      vertices[vWrite++] = joints[j4 + 3] ?? 0
      const w0 = weights[j4] ?? 0
      const w1 = weights[j4 + 1] ?? 0
      const w2 = weights[j4 + 2] ?? 0
      const w3 = weights[j4 + 3] ?? 0
      if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0) {
        vertices[vWrite++] = 1
        vertices[vWrite++] = 0
        vertices[vWrite++] = 0
        vertices[vWrite++] = 0
      } else {
        vertices[vWrite++] = w0
        vertices[vWrite++] = w1
        vertices[vWrite++] = w2
        vertices[vWrite++] = w3
      }
      vertices[vWrite++] = pIdx
    }

    if (opacity > 0.01) {
      const dst = opacity >= 0.995 ? opaqueIdx : transIdx
      const tri = (i: number, j: number, k: number) => {
        const vi = id[i]!, vj = id[j]!, vk = id[k]!
        if (!colors[4 * vi + 3] || !colors[4 * vj + 3] || !colors[4 * vk + 3]) return
        dst.push(cornerOffset + i, cornerOffset + j, cornerOffset + k)
      }
      for (let y = 0; y < nv; y++) {
        for (let x = 0; x < nu; x++) {
          const i = y * (nu + 1) + x
          const b = i + nu + 1
          tri(i, i + 1, b)
          tri(b, i + 1, b + 1)
        }
      }
    }
    cornerOffset += id.length
  }

  return {
    vertices,
    opaqueIndices: new Uint32Array(opaqueIdx),
    translucentIndices: new Uint32Array(transIdx),
    patchParams,
    patchCount: patches.length,
  }
}

function packageCardMesh(cards: HairCards): GlCardMeshData {
  return {
    positions: cards.positions,
    normals: cards.normals,
    uv: cards.uv,
    indices: cards.indices,
    texture: cards.texture,
  }
}

function extractActorShadowPools(
  view: View3d,
  pose: Pose,
  groundY: number,
  height: number,
  darkness: number,
): GlActorShadowPool[] {
  const pelvis = pose.joints.pelvis
  if (!pelvis || !(height > 0)) return []

  const { eye, target } = view
  const eyeDist = Math.hypot(eye[0]! - target[0]!, eye[1]! - target[1]!, eye[2]! - target[2]!) || 1
  const slope = (eye[1]! - target[1]!) / eyeDist
  if (slope <= -0.18) return []
  const exposure = Math.min(1, 1 + slope / 0.18)

  const basis = buildCameraBasis(view)
  const [px, pyWorld, pz] = pelvis
  const shadowCenterZ = projectPoint(basis, px, groundY, pz).cz
  if (shadowCenterZ < -1.1) return []

  const pools: GlActorShadowPool[] = []
  const addPool = (sx: number, sz: number, radius: number, softness: number, strength: number) => {
    const sEff = strength * exposure
    if (sEff < 0.001) return
    const pt = projectPoint(basis, sx, groundY, sz)
    if (pt.cz < 0.05) return
    const scale = basis.ortho ? basis.f : basis.f / Math.max(0.5, pt.cz)
    const rx = radius * scale
    const ry = Math.hypot(slope * rx, softness * scale)
    if (!(rx > 0 && ry > 0)) return
    pools.push({
      cx: pt.sx,
      groundY: pt.sy,
      cz: shadowCenterZ,
      rx,
      ry,
      strength: sEff,
      darkness,
      centerZ: shadowCenterZ,
    })
  }

  const py = Math.max(0, pyWorld - groundY)
  addPool(px + 0.13 * py, pz - 0.15 * py, height * 0.27, height * 0.028, 0.09)

  if (py < height * 0.25) {
    const neck = pose.joints.neck_01
    if (neck) {
      const ny = Math.max(0, neck[1] - groundY)
      for (let i = 0; i <= 6; i++) {
        const t = i / 6
        const s = 1 - t
        const lift = Math.max(0, (py * s + ny * t) / height - 0.08)
        addPool(
          px * s + neck[0] * t,
          pz * s + neck[2] * t,
          height * 0.147,
          height * 0.019,
          0.21 / (1 + (lift / 0.052) ** 2),
        )
      }
    }
  }

  for (const side of ['l', 'r'] as const) {
    const elbow = pose.joints['elbow_' + side]
    const wrist = pose.joints['wrist_' + side]
    if (elbow && wrist) {
      const ey = Math.max(0, elbow[1] - groundY)
      const wy = Math.max(0, wrist[1] - groundY)
      for (let i = 0; i <= 4; i++) {
        const t = i / 4
        const s = 1 - t
        const lift = (s * ey + t * wy) / height
        addPool(
          s * elbow[0] + t * wrist[0],
          s * elbow[2] + t * wrist[2],
          height * 0.061,
          height * 0.012,
          0.095 / (1 + (lift / 0.055) ** 2),
        )
      }
    }
    if (pose.joints['burst_' + side]) continue
    const foot = pose.joints['foot_' + side]
    const calf = pose.joints['calf_' + side]
    if (foot && calf) {
      const fy = Math.max(0, foot[1] - groundY)
      const ky = Math.max(0, calf[1] - groundY)
      const a = (foot[0] + calf[0]) * 0.5
      const b = (fy + ky) * 0.5
      const c = (foot[2] + calf[2]) * 0.5
      addPool(
        a + 0.13 * b,
        c - 0.15 * b,
        height * 0.17,
        height * 0.021,
        0.087 / (1 + (b / height / 0.31) ** 2),
      )
      addPool((a + px) * 0.5 + 0.1 * py, (c + pz) * 0.5 - 0.12 * py, height * 0.21, height * 0.025, 0.058)
    }

    const contact = pose.feet?.[side]
    if (contact) {
      const [fx, fyWorld, fz] = contact.point
      const sy = Math.max(0, fyWorld - groundY)
      const lift = Math.max(0, sy / height - 0.004)
      const near = 1 / (1 + (lift / 0.024) ** 2)
      const dirX = Math.sin(contact.yaw)
      const dirZ = Math.cos(contact.yaw)
      for (const offset of [-0.03, 0.015, 0.055]) {
        const sx = fx + dirX * offset * height
        const sz = fz + dirZ * offset * height
        addPool(
          sx + 0.13 * sy,
          sz - 0.15 * sy,
          height * (0.082 + lift * 0.25),
          height * 0.018,
          0.042 / (1 + (lift / 0.075) ** 2),
        )
        addPool(sx, sz, height * 0.062, height * 0.011, 0.145 * near)
      }
    } else if (foot) {
      const sy = Math.max(0, foot[1] - groundY - height * 0.045)
      const lift = Math.max(0, sy / height - 0.004)
      const near = 1 / (1 + (lift / 0.024) ** 2)
      addPool(
        foot[0] + 0.13 * sy,
        foot[2] - 0.15 * sy,
        height * (0.103 + lift * 0.32),
        height * 0.021,
        0.06 / (1 + (lift / 0.075) ** 2),
      )
      addPool(foot[0], foot[2], height * 0.072, height * 0.013, 0.22 * near)
    }
  }

  return pools
}

const LOOK_TO_IDX: Record<keyof typeof lightingColors, number> = {
  Studio: 0,
  Portrait: 1,
  Sunset: 2,
  Neon: 3,
}

interface ActorBodyCacheEntry {
  skinKey: string
  shadeKey: string
  posed: Cloud
  colors: Uint8Array
  jointPalette: Float32Array
  headMatrix: Float32Array
  version: number
}

/**
 * Create a hardware-accelerated Studio Cast bridge for the WebGL2 renderer:
 * uploads static wardrobe/card geometry and textile atlas once, and caches posed/shaded bodies
 * so orbiting or paused frames perform zero redundant CPU skinning/shading.
 */
export function createStudioGlCastBridge(
  runtimes: ReadonlyMap<string, StudioGlActorRuntime>,
  options?: { bloomMode?: GlBloomMode },
): GlCastBridge {
  const garmentAtlas = buildGarmentAtlas()
  const meshSets = new Map<string, GlActorMeshSet>()
  for (const [id, rt] of runtimes) {
    meshSets.set(id, {
      id,
      base: rt.base,
      headJointIndex: rt.headJointIndex,
      garment: buildGlGarmentMesh(rt.wardrobe),
      hairCards: packageCardMesh(rt.cards),
      lashCards: rt.lashes ? packageCardMesh(rt.lashes) : undefined,
    })
  }

  const actorCaches = new Map<string, ActorBodyCacheEntry>()
  const envOutlineColor = studioInk(0x222323)

  return {
    id: 'studio-cast-gl',
    garmentAtlas,

    getActorMeshes(id: string): GlActorMeshSet | undefined {
      return meshSets.get(id)
    },

    prepareFrame(params): ReturnType<GlCastBridge['prepareFrame']> {
      const { actors, view, weather, outline, key, fill, sceneLights, occlusion, castMode } = params
      const hasOverrides = key !== undefined || fill !== undefined
      const lampsActive = weather === 'Dusk' || weather === 'Night' || hasOverrides

      const rawLight = view.light ?? [-0.48, 0.68, 0.56]
      const litView: LitView = {
        ...view,
        light: [rawLight[0]!, rawLight[1]!, rawLight[2]!],
      }
      let clothLamps: GlClothLampsUniform
      if (lampsActive) {
        const s = lightingFromScene(weather, litView.light!, { key, fill })
        if (!hasOverrides) {
          if (weather === 'Night') {
            s.key = 62
            s.fill = 32
            s.rim = 72
          } else if (weather === 'Dusk') {
            s.key = 84
            s.fill = 42
            s.rim = 76
          }
        }
        applySceneLighting(litView, s)
        const ll = litView.light!
        const lenL = Math.hypot(ll[0]!, ll[1]!, ll[2]!) || 1
        const ex = view.eye[0]! - view.target[0]!
        const ey = view.eye[1]! - view.target[1]!
        const ez = view.eye[2]! - view.target[2]!
        const lenV = Math.hypot(ex, ey, ez) || 1
        const tint = lightingColors[s.look]
        clothLamps = {
          active: true,
          lookIdx: LOOK_TO_IDX[s.look],
          key: s.key / 100,
          fill: s.fill / 100,
          rim: s.rim / 100,
          amount: 1,
          lightDir: [ll[0]! / lenL, ll[1]! / lenL, ll[2]! / lenL],
          viewDir: [ex / lenV, ey / lenV, ez / lenV],
          fillTint: tint.fill,
          keyTint: tint.key,
          edgeTint: tint.edge,
        }
      } else {
        clothLamps = {
          active: false,
          lookIdx: 0,
          key: 0.85,
          fill: 0.6,
          rim: 0.28,
          amount: 1,
          lightDir: [0, 1, 0],
          viewDir: [0, 0, 1],
          fillTint: lightingColors.Studio.fill,
          keyTint: lightingColors.Studio.key,
          edgeTint: lightingColors.Studio.edge,
        }
      }

      const shadowDarkness = weather === 'Night' ? 0.22 : 0.36
      const useLocalLights = Boolean(sceneLights?.length) && (weather === 'Dusk' || weather === 'Night')
      const lv = litView.light!
      const viewQuantKey = lampsActive
        ? `${Math.round(clothLamps.viewDir[0] * 25)}:${Math.round(clothLamps.viewDir[1] * 25)}:${Math.round(clothLamps.viewDir[2] * 25)}`
        : '0'
      const shadeBaseKey = `${weather}:${key ?? ''}:${fill ?? ''}:${Math.round(lv[0]! * 1000)}:${Math.round(lv[1]! * 1000)}:${Math.round(lv[2]! * 1000)}:${viewQuantKey}`

      const preparedActors: GlPreparedActorFrame[] = []
      for (const actor of actors) {
        const rt = runtimes.get(actor.id)
        const baseCloud = actor.baseCloud as Cloud
        const pose = actor.pose as Pose
        const skinKey = `${actor.tick}:${castMode}`
        const fullShadeKey = `${skinKey}|${shadeBaseKey}`

        let cache = actorCaches.get(actor.id)
        if (!cache) {
          const posed: Cloud = {
            ...baseCloud,
            positions: new Float32Array(baseCloud.positions.length),
            normals: new Float32Array(baseCloud.normals.length),
          }
          const jp = new Float32Array(pose.palette.length)
          for (let i = 0; i < jp.length; i++) jp[i] = pose.palette[i]!
          cache = {
            skinKey: '',
            shadeKey: '',
            posed,
            colors: baseCloud.colors.slice(),
            jointPalette: jp,
            headMatrix: new Float32Array(16),
            version: 0,
          }
          actorCaches.set(actor.id, cache)
        }

        if (cache.skinKey !== skinKey) {
          skinCloud(baseCloud, pose, cache.posed)
          const pal = pose.palette
          if (cache.jointPalette.length !== pal.length) {
            cache.jointPalette = new Float32Array(pal.length)
          }
          for (let i = 0; i < pal.length; i++) cache.jointPalette[i] = pal[i]!
          const hb = (rt?.headJointIndex ?? 0) * 16
          for (let i = 0; i < 16; i++) cache.headMatrix[i] = pal[hb + i] ?? (i % 5 === 0 ? 1 : 0)
          cache.skinKey = skinKey
          cache.shadeKey = ''
        }

        if (cache.shadeKey !== fullShadeKey) {
          cache.colors = shadeCastBody(
            cache.posed,
            litView,
            { end: baseCloud.radii.length, sourceColors: baseCloud.colors },
            pose,
          )
          cache.shadeKey = fullShadeKey
          cache.version++
        }

        const contour = litView.lamps ? litView.lamps.contour : castRim({ base: rt?.base ?? 'studio-m' })
        let localLight: { r: number; g: number; b: number; strength: number } | undefined
        if (useLocalLights && sceneLights) {
          const anchor = pose.joints.pelvis ?? pose.joints.head
          if (anchor) {
            const pt = sampleActorPointLight(sceneLights, [anchor[0], actor.groundY, anchor[2]], occlusion)
            if (pt.strength > 0) localLight = pt
          }
        }

        preparedActors.push({
          id: actor.id,
          ownerId: actor.ownerId,
          isInside: Boolean(actor.isInside),
          jointPalette: cache.jointPalette,
          jointCount: Math.floor(cache.jointPalette.length / 16),
          headMatrix: cache.headMatrix,
          bodyDraw: { ...cache.posed, scale: 1.31, colors: cache.colors, unlit: true },
          bodyVersion: cache.version,
          rim: {
            ownerId: actor.ownerId,
            outline: studioInk(contour.outline),
            ink: studioInk(contour.ink),
            hair: studioInk(contour.hair),
            localLight,
          },
          shadowPools: extractActorShadowPools(view, pose, actor.groundY, actor.height, shadowDarkness),
          clothLamps,
        })
      }

      const activeWeather = (
        weather === 'Day' || weather === 'Dusk' || weather === 'Night' || weather === 'Rain' || weather === 'Fog'
          ? weather
          : 'Day'
      ) as GlWeatherMode

      return {
        actors: preparedActors,
        outline,
        envOutlineColor,
        weather: activeWeather,
        bloomMode: params.bloomMode ?? options?.bloomMode ?? 'duel',
        sharpness: 0.24,
        grade: true,
      }
    },
  }
}
