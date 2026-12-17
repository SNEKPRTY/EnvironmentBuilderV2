import type { Draw3d, View3d } from '@automataframework/splat/browser'
import type { Pose } from '@portable-scene/player'
import type { ScenePointLight } from '../scene-lights.ts'

export type GlDebugMode = 'hybrid' | 'splats' | 'surfaces' | 'material' | 'depth' | 'normal'
export type GlBloomMode = 'duel' | 'optical' | 'off'
export type GlWeatherMode = 'Day' | 'Dusk' | 'Night' | 'Rain' | 'Fog'

export interface GlSurfaceLayerData {
  key: string
  rgb: Uint8Array
  meanRgb: readonly [number, number, number]
  meanLum: number
  nominalMm: number
  tuning: {
    tintStrength: number
    detailContrast: number
    lodBias: number
    bumpStrength: number
    bumpCutoffMm: number
  }
  roughnessBase: number
}

export interface GlSignTextureData {
  key: string
  width: number
  height: number
  rgb: Uint8Array
}

export interface GlSurfaceAtlasData {
  size: number
  cropScale: number
  layers: readonly GlSurfaceLayerData[]
  signs: readonly GlSignTextureData[]
}

export interface GlGarmentAtlasData {
  size: number
  layers: readonly Uint8Array[]
}

export interface GlGarmentMeshData {
  /** Interleaved float data per unrolled corner: pos(3), norm(3), uv(2), joints(4), weights(4), patchIdx(1) => 17 floats. */
  vertices: Float32Array
  /** Compacted opaque triangle indices into vertices. */
  opaqueIndices: Uint32Array
  /** Compacted translucent triangle indices into vertices. */
  translucentIndices: Uint32Array
  /** Per-patch parameters packed 4 vec4s per patch (width=4, height=patchCount, RGBA32F). */
  patchParams: Float32Array
  patchCount: number
}

export interface GlCardMeshData {
  positions: Float32Array
  normals: Float32Array
  uv: Float32Array
  indices: Uint16Array
  texture: {
    width: number
    height: number
    data: Uint8Array
  }
}

export interface GlActorMeshSet {
  id: string
  base: string
  headJointIndex: number
  garment: GlGarmentMeshData
  hairCards: GlCardMeshData
  lashCards?: GlCardMeshData
}

export interface GlActorRimSpec {
  ownerId: number
  outline: number
  ink: number
  hair: number
  localLight?: {
    r: number
    g: number
    b: number
    strength: number
  }
}

export interface GlActorShadowPool {
  cx: number
  groundY: number
  cz: number
  rx: number
  ry: number
  strength: number
  darkness: number
  centerZ: number
}

export interface GlClothLampsUniform {
  active: boolean
  lookIdx: number
  key: number
  fill: number
  rim: number
  amount: number
  lightDir: readonly [number, number, number]
  viewDir: readonly [number, number, number]
  fillTint: readonly [number, number, number]
  keyTint: readonly [number, number, number]
  edgeTint: readonly [number, number, number]
}

export interface GlPreparedActorFrame {
  id: string
  ownerId: number
  isInside: boolean
  jointPalette: Float32Array
  jointCount: number
  headMatrix: Float32Array
  bodyDraw: Draw3d
  bodyVersion?: number
  rim: GlActorRimSpec
  shadowPools: readonly GlActorShadowPool[]
  clothLamps: GlClothLampsUniform
}

export interface GlActorInput {
  id: string
  ownerId: number
  baseCloud: {
    positions: Float32Array
    normals: Float32Array
    radii: Float32Array
    colors: Uint8Array
    joints?: Uint8Array | Uint16Array
    weights?: Float32Array
    regions?: Uint8Array
  }
  pose: Pose
  groundY: number
  height: number
  tick: number
  isInside?: boolean
}

export interface GlCastBridge {
  readonly id: string
  readonly garmentAtlas: GlGarmentAtlasData
  getActorMeshes(id: string): GlActorMeshSet | undefined
  prepareFrame(params: {
    actors: readonly GlActorInput[]
    view: View3d
    weather: string
    outline: boolean
    key?: number
    fill?: number
    sceneLights?: readonly ScenePointLight[]
    occlusion?: import('../sector-occlusion.ts').SectorOcclusionIndex
    castMode: string
    bloomMode?: GlBloomMode
  }): {
    actors: readonly GlPreparedActorFrame[]
    outline: boolean
    envOutlineColor: number
    weather: GlWeatherMode
    bloomMode: GlBloomMode
    sharpness: number
    grade: boolean
  }
}
