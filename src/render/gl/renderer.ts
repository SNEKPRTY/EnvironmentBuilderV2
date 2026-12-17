import { shadowBounds } from '../shadows.ts'
import type { Draw3d, View3d } from '@automataframework/splat/browser'
import type { World, WorldBlock } from '@portable-scene/player'
import type { AnatomyPack } from '../../anatomy/mesh-codec.ts'
import type { CompiledSurfaces } from '../../surfaces.ts'
import { buildSceneLights, type ScenePointLight } from '../scene-lights.ts'
import { doorHingeOffsets, syncDoorOccluders, type SectorOcclusionIndex } from '../sector-occlusion.ts'
import type { PropShadowPool } from '../shadows.ts'
import type { SkyState } from '../surfaces.ts'
import {
  buildGlCamera,
  buildSunShadowMatrix,
  IDENTITY_MAT4,
  resolveGroupModelMatrix,
} from './math.ts'
import {
  buildAtmosphereGeometry,
  buildEnvGeometry,
  ENV_VERTEX_FLOATS,
  packSectorOcclusionTextures,
  packWeatherUniforms,
  type PackedEnvGeometry,
  type PackedOcclusionTextures,
} from './packers.ts'
import {
  ATMOSPHERE_FRAG,
  ATMOSPHERE_VERT,
  ENV_GLASS_FRAG,
  ENV_OPAQUE_FRAG,
  ENV_VERT,
  GARMENT_FRAG,
  GARMENT_VERT,
  SHADOW_FRAG,
  SHADOW_VERT,
  SPLAT_BLEND_FRAG,
  SPLAT_OPAQUE_FRAG,
  SPLAT_VERT,
} from './shaders-scene.ts'
import {
  BLIT_FRAG,
  BLOOM_BLUR_FRAG,
  BLOOM_EXTRACT_FRAG,
  CONTACT_AO_FRAG,
  FULLSCREEN_VERT,
  HAIR_CARD_FRAG,
  HAIR_CARD_VERT,
  HAIR_COMPOSITE_FRAG,
  OUTLINE_FRAG,
  PALETTE_LUT_BAKE_FRAG,
  PRE_FINISH_FRAG,
  QUANTIZE_PRESENT_FRAG,
} from './shaders-post.ts'
import type {
  GlActorInput,
  GlBloomMode,
  GlCardMeshData,
  GlCastBridge,
  GlDebugMode,
  GlGarmentMeshData,
  GlPreparedActorFrame,
  GlSurfaceAtlasData,
  GlWeatherMode,
} from './types.ts'

export interface GlRenderFrameInput {
  view: View3d
  world: World
  sky: SkyState
  weather: string
  debugMode: GlDebugMode
  palette: readonly number[]
  gpuAtlas?: GlSurfaceAtlasData
  glCastBridge?: GlCastBridge
  castMode: string
  vertexLighting: boolean
  outline: boolean
  bloomMode: GlBloomMode
  textureScale: number
  reliefStrength: number
  rgbSigns: boolean
  spillEnabled: boolean
  cutawayLayer: number
  hideCeilings: boolean
  sunKey?: number
  sunFill?: number
  useSunOverride: boolean
  splatGroups: readonly { draw: Draw3d; ownerId: number; isDynamic?: boolean }[]
  actorInputs: readonly GlActorInput[]
}

export interface GlSceneRenderer {
  readonly isWebGL2: true
  renderFrame(input: GlRenderFrameInput): void
  dispose(): void
}

const DEBUG_MODE_ID: Record<GlDebugMode, number> = {
  hybrid: 0,
  splats: 1,
  surfaces: 2,
  material: 3,
  depth: 4,
  normal: 5,
}

const BLOOM_MODE_ID: Record<GlBloomMode, number> = {
  off: 0,
  duel: 1,
  optical: 2,
}

const BLOOM_GAIN_BY_WEATHER: Record<string, number> = {
  Day: 0.12,
  Rain: 0.32,
  Fog: 0.38,
  Dusk: 0.48,
  Night: 0.64,
}

const GRADE_BY_WEATHER: Record<string, { contrast: number; highlights: number; saturation: number; vibrance: number; darkLift: number }> = {
  Day: { contrast: 1.02, highlights: 1.02, saturation: 1.03, vibrance: 0.06, darkLift: 0.0 },
  Dusk: { contrast: 1.06, highlights: 1.05, saturation: 1.06, vibrance: 0.1, darkLift: 0.008 },
  Night: { contrast: 1.05, highlights: 1.04, saturation: 1.05, vibrance: 0.08, darkLift: 0.02 },
  Rain: { contrast: 1.06, highlights: 1.03, saturation: 1.02, vibrance: 0.06, darkLift: 0.008 },
  Fog: { contrast: 0.98, highlights: 1.02, saturation: 0.96, vibrance: 0.04, darkLift: 0.012 },
}

function makeGaussianKernel9(radius: number, sigma: number): Float32Array {
  const out = new Float32Array(9)
  const denom = 2 * sigma * sigma
  let sum = 0
  for (let k = -radius; k <= radius; k++) {
    const w = Math.exp(-(k * k) / denom)
    out[k + radius] = w
    sum += w
  }
  for (let i = 0; i < radius * 2 + 1; i++) out[i] = out[i]! / sum
  return out
}

const KERNEL_R2_9 = makeGaussianKernel9(2, 1.05)
const KERNEL_R4_9 = makeGaussianKernel9(4, 2.0)

interface ProgramHandle {
  program: WebGLProgram
  uniforms: Map<string, WebGLUniformLocation | null>
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const sh = gl.createShader(type)
  if (!sh) throw new Error('Failed to create WebGL shader')
  gl.shaderSource(sh, source)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || 'unknown compile error'
    gl.deleteShader(sh)
    throw new Error(`Shader compile failed:\n${log}`)
  }
  return sh
}

function createProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): ProgramHandle {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc)
  const program = gl.createProgram()
  if (!program) throw new Error('Failed to create WebGL program')
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) || 'unknown link error'
    gl.deleteProgram(program)
    throw new Error(`Program link failed:\n${log}`)
  }
  return { program, uniforms: new Map() }
}

function uLoc(gl: WebGL2RenderingContext, p: ProgramHandle, name: string): WebGLUniformLocation | null {
  let loc = p.uniforms.get(name)
  if (loc === undefined) {
    loc = gl.getUniformLocation(p.program, name)
    p.uniforms.set(name, loc)
  }
  return loc
}

interface SplatGpuBuffer {
  vao: WebGLVertexArrayObject
  instVbo: WebGLBuffer
  count: number
  capacityFloats: number
  colorsRef: ArrayLike<number>
  hasOpaque: boolean
  hasTranslucent: boolean
  version: number
}

interface GarmentGpuResources {
  vao: WebGLVertexArrayObject
  vbo: WebGLBuffer
  ibo: WebGLBuffer
  opaqueCount: number
  translucentCount: number
  translucentOffsetBytes: number
  patchTex: WebGLTexture
  jointTex: WebGLTexture
  jointCount: number
}

interface CardGpuResources {
  vao: WebGLVertexArrayObject
  vbo: WebGLBuffer
  ibo: WebGLBuffer
  indexCount: number
  tex: WebGLTexture
}

/**
 * Create a hardware-accelerated WebGL2 scene renderer if supported in the active browser context.
 * Returns `null` cleanly on headless/Node or WebGL2-disabled environments so CPU fallback runs.
 */
export function createGlSceneRenderer(
  canvas: HTMLCanvasElement,
  init: {
    block: WorldBlock
    surfaces: CompiledSurfaces
    anatomy: AnatomyPack | null
    sectorOcclusion: SectorOcclusionIndex
    skySamples?: Uint8Array
    propShadowPools: readonly PropShadowPool[]
    signKeys?: readonly string[]
  },
): GlSceneRenderer | null {
  let gl: WebGL2RenderingContext | null = null
  try {
    gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    })
  } catch {
    return null
  }
  if (!gl) return null
  if (!gl.getExtension('EXT_color_buffer_float')) {
    return null
  }

  try {
    return buildRenderer(gl, init)
  } catch (err) {
    console.warn('WebGL2 renderer initialization failed, falling back to CPU:', err)
    return null
  }
}

function buildRenderer(
  gl: WebGL2RenderingContext,
  init: {
    block: WorldBlock
    surfaces: CompiledSurfaces
    anatomy: AnatomyPack | null
    sectorOcclusion: SectorOcclusionIndex
    skySamples?: Uint8Array
    propShadowPools: readonly PropShadowPool[]
    signKeys?: readonly string[]
  },
): GlSceneRenderer {
  const { block, surfaces, anatomy, sectorOcclusion, propShadowPools } = init

  const bounds = shadowBounds(surfaces, anatomy)
  const signKeyToIndex = new Map<string, number>()
  const signKeys = init.signKeys ?? ['sign-grocery', 'sign-laundry', 'sign-shops', 'sign-posters']
  signKeys.forEach((k, i) => signKeyToIndex.set(k, i))

  // Compile all shader programs once at startup
  const shadowProg = createProgram(gl, SHADOW_VERT, SHADOW_FRAG)
  const envOpaqueProg = createProgram(gl, ENV_VERT, ENV_OPAQUE_FRAG)
  const envGlassProg = createProgram(gl, ENV_VERT, ENV_GLASS_FRAG)
  const splatOpaqueProg = createProgram(gl, SPLAT_VERT, SPLAT_OPAQUE_FRAG)
  const splatBlendProg = createProgram(gl, SPLAT_VERT, SPLAT_BLEND_FRAG)
  const garmentProg = createProgram(gl, GARMENT_VERT, GARMENT_FRAG)
  const atmosProg = createProgram(gl, ATMOSPHERE_VERT, ATMOSPHERE_FRAG)
  const paletteBakeProg = createProgram(gl, FULLSCREEN_VERT, PALETTE_LUT_BAKE_FRAG)
  const blitProg = createProgram(gl, FULLSCREEN_VERT, BLIT_FRAG)
  const contactAoProg = createProgram(gl, FULLSCREEN_VERT, CONTACT_AO_FRAG)
  const preFinishProg = createProgram(gl, FULLSCREEN_VERT, PRE_FINISH_FRAG)
  const outlineProg = createProgram(gl, FULLSCREEN_VERT, OUTLINE_FRAG)
  const bloomExtractProg = createProgram(gl, FULLSCREEN_VERT, BLOOM_EXTRACT_FRAG)
  const bloomBlurProg = createProgram(gl, FULLSCREEN_VERT, BLOOM_BLUR_FRAG)
  const quantPresentProg = createProgram(gl, FULLSCREEN_VERT, QUANTIZE_PRESENT_FRAG)
  const hairCardProg = createProgram(gl, HAIR_CARD_VERT, HAIR_CARD_FRAG)
  const hairCompProg = createProgram(gl, FULLSCREEN_VERT, HAIR_COMPOSITE_FRAG)

  const emptyVao = gl.createVertexArray()!

  // Pack environment static + dynamic geometry
  const envGeom: PackedEnvGeometry = buildEnvGeometry(surfaces, anatomy, signKeyToIndex, sectorOcclusion, init.skySamples)
  const envVbo = gl.createBuffer()!
  gl.bindBuffer(gl.ARRAY_BUFFER, envVbo)
  gl.bufferData(gl.ARRAY_BUFFER, envGeom.vertices, gl.STATIC_DRAW)

  const envIbo = gl.createBuffer()!
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, envIbo)
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, envGeom.indices, gl.STATIC_DRAW)

  const envVao = gl.createVertexArray()!
  gl.bindVertexArray(envVao)
  gl.bindBuffer(gl.ARRAY_BUFFER, envVbo)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, envIbo)
  const strideBytes = ENV_VERTEX_FLOATS * 4
  const bindAttrF = (loc: number, size: number, floatOff: number) => {
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, strideBytes, floatOff * 4)
  }
  bindAttrF(0, 3, 0)
  bindAttrF(1, 3, 3)
  bindAttrF(2, 3, 6)
  bindAttrF(3, 3, 9)
  bindAttrF(4, 4, 12)
  bindAttrF(5, 4, 16)
  bindAttrF(6, 4, 20)
  bindAttrF(7, 4, 24)
  bindAttrF(8, 4, 28)
  bindAttrF(9, 4, 32)
  gl.bindVertexArray(null)

  const shadowVao = gl.createVertexArray()!
  gl.bindVertexArray(shadowVao)
  gl.bindBuffer(gl.ARRAY_BUFFER, envVbo)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, envIbo)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, strideBytes, 0)
  gl.bindVertexArray(null)

  // Label atlas texture (512x512 R8 NEAREST)
  const labelTex = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, labelTex)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, envGeom.labelAtlas.size, envGeom.labelAtlas.size, 0, gl.RED, gl.UNSIGNED_BYTE, envGeom.labelAtlas.pixels)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

  // Packed sector occlusion float textures
  const occData: PackedOcclusionTextures = packSectorOcclusionTextures(sectorOcclusion)
  const makeFloatTex = (w: number, h: number, internalFmt: number, fmt: number, data: Float32Array) => {
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFmt, w, h, 0, fmt, gl.FLOAT, data)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return tex
  }
  const wallTex = makeFloatTex(occData.wallTexWidth, 3, gl.RGBA32F, gl.RGBA, occData.wallData)
  const sectorTex = makeFloatTex(occData.sectorTexWidth, 2, gl.RGBA32F, gl.RGBA, occData.sectorData)
  const occGridTex = makeFloatTex(occData.gridCols, occData.gridRows * 2, gl.RGBA32F, gl.RGBA, occData.gridData)
  const occIndexTex = makeFloatTex(occData.indexWidth, occData.indexHeight, gl.R32F, gl.RED, occData.indexData)

  // Contact shadow pools texture (2 x maxPools RGBA32F, updated per frame with prop+actor pools)
  const maxPools = 512
  const poolsScratch = new Float32Array(maxPools * 2 * 4)
  const poolsTex = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, poolsTex)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 2, maxPools, 0, gl.RGBA, gl.FLOAT, poolsScratch)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

  // 1024x1024 Sun shadow FBO
  const shadowSize = 1024
  const shadowDepthTex = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, shadowDepthTex)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, shadowSize, shadowSize, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  const shadowFbo = gl.createFramebuffer()!
  gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadowDepthTex, 0)
  gl.drawBuffers([gl.NONE])
  gl.readBuffer(gl.NONE)

  // Atmosphere dynamic buffer
  const atmosVao = gl.createVertexArray()!
  const atmosVbo = gl.createBuffer()!
  const atmosScratch = new Float32Array(2048 * 10)
  gl.bindVertexArray(atmosVao)
  gl.bindBuffer(gl.ARRAY_BUFFER, atmosVbo)
  gl.bufferData(gl.ARRAY_BUFFER, atmosScratch.byteLength, gl.DYNAMIC_DRAW)
  const aStride = 10 * 4
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, aStride, 0)
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, aStride, 3 * 4)
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, aStride, 5 * 4)
  gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, aStride, 8 * 4)
  gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, aStride, 9 * 4)
  gl.bindVertexArray(null)

  // Shared splat quad corner VBO
  const splatQuadVbo = gl.createBuffer()!
  gl.bindBuffer(gl.ARRAY_BUFFER, splatQuadVbo)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW)

  const dynSplatVao = gl.createVertexArray()!
  const dynSplatVbo = gl.createBuffer()!
  let dynSplatCapacityFloats = 4096 * 11
  let dynSplatScratch = new Float32Array(dynSplatCapacityFloats)
  const setupSplatVao = (vao: WebGLVertexArrayObject, instVbo: WebGLBuffer, points = false) => {
    gl.bindVertexArray(vao)
    if (!points) {
      gl.bindBuffer(gl.ARRAY_BUFFER, splatQuadVbo)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
      gl.vertexAttribDivisor(0, 0)
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, instVbo)
    const sStride = 11 * 4
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, sStride, 0); gl.vertexAttribDivisor(1, points ? 0 : 1)
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, sStride, 3 * 4); gl.vertexAttribDivisor(2, points ? 0 : 1)
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, sStride, 6 * 4); gl.vertexAttribDivisor(3, points ? 0 : 1)
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.FLOAT, false, sStride, 7 * 4); gl.vertexAttribDivisor(4, points ? 0 : 1)
    gl.bindVertexArray(null)
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, dynSplatVbo)
  gl.bufferData(gl.ARRAY_BUFFER, dynSplatScratch.byteLength, gl.DYNAMIC_DRAW)
  setupSplatVao(dynSplatVao, dynSplatVbo)

  const staticSplatCache = new WeakMap<Float32Array, SplatGpuBuffer>()
  const castBodySplatCache = new Map<string, SplatGpuBuffer>()
  const packSplatFloats = (
    d: Draw3d,
    dst: Float32Array,
  ): { count: number; hasOpaque: boolean; hasTranslucent: boolean } => {
    const count = d.radii.length
    const p = d.positions, n = d.normals, r = d.radii, c = d.colors
    let k = 0
    let hasOpaque = false
    let hasTranslucent = false
    for (let i = 0; i < count; i++) {
      const q = i * 4, j = i * 3
      const a = c[q + 3]!
      if (a === 0) continue
      const aNorm = a / 255
      if (aNorm >= 0.995) hasOpaque = true
      else hasTranslucent = true
      dst[k++] = p[j]!; dst[k++] = p[j + 1]!; dst[k++] = p[j + 2]!
      dst[k++] = n[j]!; dst[k++] = n[j + 1]!; dst[k++] = n[j + 2]!
      dst[k++] = r[i]!
      dst[k++] = c[q]! / 255
      dst[k++] = c[q + 1]! / 255
      dst[k++] = c[q + 2]! / 255
      dst[k++] = aNorm
    }
    return { count: k / 11, hasOpaque, hasTranslucent }
  }

  // Resolution-dependent screen FBOs
  let curW = 0
  let curH = 0
  let opaqueFbo: WebGLFramebuffer | null = null
  let translucentFbo: WebGLFramebuffer | null = null
  let postAFbo: WebGLFramebuffer | null = null
  let postBFbo: WebGLFramebuffer | null = null
  let bloomAFbo: WebGLFramebuffer | null = null
  let bloomBFbo: WebGLFramebuffer | null = null
  let hairFbo: WebGLFramebuffer | null = null
  let texOpaqueCol: WebGLTexture | null = null
  let texBodyCenter: WebGLTexture | null = null
  let texBodyNormal: WebGLTexture | null = null
  let texMeta: WebGLTexture | null = null
  let texPostA: WebGLTexture | null = null
  let texPostB: WebGLTexture | null = null
  let texBloomA: WebGLTexture | null = null
  let texBloomB: WebGLTexture | null = null
  let texHairCol: WebGLTexture | null = null
  let texHairMeta: WebGLTexture | null = null
  let opaqueDepthRbo: WebGLRenderbuffer | null = null
  let hairDepthRbo: WebGLRenderbuffer | null = null

  const makeTex2D = (w: number, h: number, internalFmt: number, fmt: number, type: number) => {
    const t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFmt, w, h, 0, fmt, type, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return t
  }

  const ensureScreenFbos = (w: number, h: number) => {
    if (curW === w && curH === h && opaqueFbo) return
    curW = w; curH = h
    for (const f of [opaqueFbo, translucentFbo, postAFbo, postBFbo, bloomAFbo, bloomBFbo, hairFbo]) {
      if (f) gl.deleteFramebuffer(f)
    }
    for (const t of [texOpaqueCol, texMeta, texBodyCenter, texBodyNormal, texPostA, texPostB, texBloomA, texBloomB, texHairCol, texHairMeta]) {
      if (t) gl.deleteTexture(t)
    }
    for (const r of [opaqueDepthRbo, hairDepthRbo]) {
      if (r) gl.deleteRenderbuffer(r)
    }

    texOpaqueCol = makeTex2D(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
    texBodyCenter = makeTex2D(w, h, gl.RGBA32F, gl.RGBA, gl.FLOAT)
    texBodyNormal = makeTex2D(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT)
    texMeta = makeTex2D(w, h, gl.RG32F, gl.RG, gl.FLOAT)
    texPostA = makeTex2D(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
    texPostB = makeTex2D(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
    texBloomA = makeTex2D(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
    texBloomB = makeTex2D(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
    texHairCol = makeTex2D(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
    texHairMeta = makeTex2D(w, h, gl.RG32F, gl.RG, gl.FLOAT)

    opaqueDepthRbo = gl.createRenderbuffer()!
    gl.bindRenderbuffer(gl.RENDERBUFFER, opaqueDepthRbo)
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT32F, w, h)

    hairDepthRbo = gl.createRenderbuffer()!
    gl.bindRenderbuffer(gl.RENDERBUFFER, hairDepthRbo)
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT32F, w, h)

    opaqueFbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, opaqueFbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texOpaqueCol, 0)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, texMeta, 0)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, texBodyCenter, 0)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT3, gl.TEXTURE_2D, texBodyNormal, 0)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, opaqueDepthRbo)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('opaqueFbo incomplete')
    }

    translucentFbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, translucentFbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texPostA, 0)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, opaqueDepthRbo)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('translucentFbo incomplete')
    }

    const wrapColorFbo = (tex: WebGLTexture) => {
      const f = gl.createFramebuffer()!
      gl.bindFramebuffer(gl.FRAMEBUFFER, f)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
      return f
    }
    postAFbo = wrapColorFbo(texPostA)
    postBFbo = wrapColorFbo(texPostB)
    bloomAFbo = wrapColorFbo(texBloomA)
    bloomBFbo = wrapColorFbo(texBloomB)

    hairFbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, hairFbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texHairCol, 0)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, texHairMeta, 0)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, hairDepthRbo)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('hairFbo incomplete')
    }
  }

  // Lazy caches for palette LUTs, GPU material atlases, and optional actor bridges
  const paletteLutCache = new WeakMap<readonly number[], WebGLTexture>()
  const getPaletteLut = (palette: readonly number[]): WebGLTexture => {
    let lut = paletteLutCache.get(palette)
    if (lut) return lut

    lut = makeTex2D(512, 512, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
    const bakeFbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, bakeFbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lut, 0)
    gl.viewport(0, 0, 512, 512)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.BLEND)
    gl.disable(gl.CULL_FACE)

    const palArr = new Float32Array(256 * 3)
    const len = Math.min(256, palette.length)
    for (let i = 0; i < len; i++) {
      const c = palette[i]!
      palArr[i * 3] = (c >> 16) & 255
      palArr[i * 3 + 1] = (c >> 8) & 255
      palArr[i * 3 + 2] = c & 255
    }
    gl.useProgram(paletteBakeProg.program)
    gl.uniform3fv(uLoc(gl, paletteBakeProg, 'uPalette[0]'), palArr)
    gl.uniform1i(uLoc(gl, paletteBakeProg, 'uPaletteLen'), len)
    gl.bindVertexArray(emptyVao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindVertexArray(null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.deleteFramebuffer(bakeFbo)

    paletteLutCache.set(palette, lut)
    return lut
  }

  interface AtlasGpuBundle {
    surfaceTex: WebGLTexture
    signTex: WebGLTexture
    tuneA: Float32Array
    tuneB: Float32Array
    meanRgb: Float32Array
    cropScale: number
  }
  const atlasCache = new WeakMap<GlSurfaceAtlasData, AtlasGpuBundle>()
  const dummySurfaceTex = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, dummySurfaceTex)
  gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 128]))
  const dummySignTex = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, dummySignTex)
  gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]))

  const getAtlasBundle = (atlas: GlSurfaceAtlasData): AtlasGpuBundle => {
    let b = atlasCache.get(atlas)
    if (b) return b

    const sSize = atlas.size
    const layers = atlas.layers.length
    const sData = new Uint8Array(sSize * sSize * 4 * layers)
    const tuneA = new Float32Array(12 * 4)
    const tuneB = new Float32Array(12 * 4)
    const meanRgb = new Float32Array(12 * 3)

    for (let li = 0; li < layers && li < 12; li++) {
      const layer = atlas.layers[li]!
      const src = layer.rgb
      const dstOff = li * sSize * sSize * 4
      for (let i = 0; i < sSize * sSize; i++) {
        const s3 = i * 3
        const d4 = dstOff + i * 4
        const r = src[s3]!, g = src[s3 + 1]!, bl = src[s3 + 2]!
        sData[d4] = r; sData[d4 + 1] = g; sData[d4 + 2] = bl
        sData[d4 + 3] = Math.min(255, Math.max(0, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * bl)))
      }
      tuneA[li * 4] = layer.tuning.tintStrength
      tuneA[li * 4 + 1] = layer.tuning.detailContrast
      tuneA[li * 4 + 2] = layer.tuning.lodBias
      tuneA[li * 4 + 3] = layer.tuning.bumpStrength
      tuneB[li * 4] = layer.tuning.bumpCutoffMm
      tuneB[li * 4 + 1] = layer.nominalMm
      tuneB[li * 4 + 2] = layer.roughnessBase
      tuneB[li * 4 + 3] = layer.meanLum
      meanRgb[li * 3] = layer.meanRgb[0]
      meanRgb[li * 3 + 1] = layer.meanRgb[1]
      meanRgb[li * 3 + 2] = layer.meanRgb[2]
    }

    const surfaceTex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, surfaceTex)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, sSize, sSize, layers, 0, gl.RGBA, gl.UNSIGNED_BYTE, sData)
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT)

    const sw = atlas.signs[0]?.width ?? 512
    const sh = atlas.signs[0]?.height ?? 512
    const signCount = Math.max(1, atlas.signs.length)
    const signRgba = new Uint8Array(sw * sh * 4 * signCount)
    for (let si = 0; si < atlas.signs.length; si++) {
      const s = atlas.signs[si]!
      const dstOff = si * sw * sh * 4
      for (let i = 0; i < sw * sh; i++) {
        const s3 = i * 3
        const d4 = dstOff + i * 4
        signRgba[d4] = s.rgb[s3]!; signRgba[d4 + 1] = s.rgb[s3 + 1]!; signRgba[d4 + 2] = s.rgb[s3 + 2]!; signRgba[d4 + 3] = 255
      }
    }
    const signTex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, signTex)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, sw, sh, signCount, 0, gl.RGBA, gl.UNSIGNED_BYTE, signRgba)
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    b = { surfaceTex, signTex, tuneA, tuneB, meanRgb, cropScale: atlas.cropScale }
    atlasCache.set(atlas, b)
    return b
  }

  // Bridge caches for actor garments and cards
  const bridgeGarmentTexCache = new WeakMap<GlCastBridge, WebGLTexture>()
  const getGarmentAtlasTex = (bridge: GlCastBridge): WebGLTexture => {
    let tex = bridgeGarmentTexCache.get(bridge)
    if (tex) return tex
    const { size, layers } = bridge.garmentAtlas
    const packed = new Uint8Array(size * size * layers.length)
    for (let i = 0; i < layers.length; i++) packed.set(layers[i]!, i * size * size)
    tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, size, size, layers.length, 0, gl.RED, gl.UNSIGNED_BYTE, packed)
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT)
    bridgeGarmentTexCache.set(bridge, tex)
    return tex
  }

  const garmentGpuCache = new WeakMap<GlGarmentMeshData, GarmentGpuResources>()
  const getGarmentGpu = (g: GlGarmentMeshData): GarmentGpuResources => {
    let res = garmentGpuCache.get(g)
    if (res) return res
    const vao = gl.createVertexArray()!
    gl.bindVertexArray(vao)

    const vbo = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
    gl.bufferData(gl.ARRAY_BUFFER, g.vertices, gl.STATIC_DRAW)

    const allIdx = new Uint32Array(g.opaqueIndices.length + g.translucentIndices.length)
    allIdx.set(g.opaqueIndices, 0)
    allIdx.set(g.translucentIndices, g.opaqueIndices.length)
    const ibo = gl.createBuffer()!
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, allIdx, gl.STATIC_DRAW)

    const gStride = 17 * 4
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, gStride, 0)
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, gStride, 3 * 4)
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, gStride, 6 * 4)
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, gStride, 8 * 4)
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.FLOAT, false, gStride, 12 * 4)
    gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 1, gl.FLOAT, false, gStride, 16 * 4)
    gl.bindVertexArray(null)

    const patchTex = makeFloatTex(4, Math.max(1, g.patchCount), gl.RGBA32F, gl.RGBA, g.patchParams)
    const jointTex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, jointTex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    res = {
      vao,
      vbo,
      ibo,
      opaqueCount: g.opaqueIndices.length,
      translucentCount: g.translucentIndices.length,
      translucentOffsetBytes: g.opaqueIndices.length * 4,
      patchTex,
      jointTex,
      jointCount: 0,
    }
    garmentGpuCache.set(g, res)
    return res
  }

  const cardGpuCache = new WeakMap<GlCardMeshData, CardGpuResources>()
  const getCardGpu = (c: GlCardMeshData): CardGpuResources => {
    let res = cardGpuCache.get(c)
    if (res) return res
    const vCount = Math.floor(c.positions.length / 3)
    const interleaved = new Float32Array(vCount * 8)
    for (let i = 0; i < vCount; i++) {
      const o = i * 8, i3 = i * 3, i2 = i * 2
      interleaved[o] = c.positions[i3]!; interleaved[o + 1] = c.positions[i3 + 1]!; interleaved[o + 2] = c.positions[i3 + 2]!
      interleaved[o + 3] = c.normals[i3]!; interleaved[o + 4] = c.normals[i3 + 1]!; interleaved[o + 5] = c.normals[i3 + 2]!
      interleaved[o + 6] = c.uv[i2]!; interleaved[o + 7] = c.uv[i2 + 1]!
    }
    const vao = gl.createVertexArray()!
    gl.bindVertexArray(vao)

    const vbo = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
    gl.bufferData(gl.ARRAY_BUFFER, interleaved, gl.STATIC_DRAW)

    const ibo = gl.createBuffer()!
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, c.indices, gl.STATIC_DRAW)

    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 8 * 4, 0)
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 8 * 4, 3 * 4)
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 8 * 4, 6 * 4)
    gl.bindVertexArray(null)

    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, c.texture.width, c.texture.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, c.texture.data)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    res = { vao, vbo, ibo, indexCount: c.indices.length, tex }
    cardGpuCache.set(c, res)
    return res
  }

  let cachedShadowKey = ''
  let cachedShadowWorld: World | undefined

  const lightPosRadArr = new Float32Array(32 * 4)
  const lightColIntArr = new Float32Array(32 * 4)
  const lightMetaArr = new Float32Array(32 * 4)
  const doorBoxesArr = new Float32Array(24)

  const bindOcclusionAndLights = (
    prog: ProgramHandle,
    shadowValid: boolean,
    sunDir: readonly [number, number, number],
    lightViewProj: Float32Array,
    sceneLights: readonly ScenePointLight[],
    occ: SectorOcclusionIndex | undefined,
    wUniforms: ReturnType<typeof packWeatherUniforms>,
    sky: SkyState,
    weatherName: string,
    spillEnabled: boolean,
  ) => {
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, shadowDepthTex)
    gl.uniform1i(uLoc(gl, prog, 'uOrchardAccents'), sky.orchard ? 1 : 0)
    gl.uniform1i(uLoc(gl, prog, 'uShadowMap'), 0)
    gl.uniform1i(uLoc(gl, prog, 'uShadowValid'), shadowValid ? 1 : 0)
    gl.uniform3f(uLoc(gl, prog, 'uSunDir'), sunDir[0], sunDir[1], sunDir[2])
    gl.uniformMatrix4fv(uLoc(gl, prog, 'uLightViewProj'), false, lightViewProj)

    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, wallTex); gl.uniform1i(uLoc(gl, prog, 'uWallTex'), 4)
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, sectorTex); gl.uniform1i(uLoc(gl, prog, 'uSectorTex'), 5)
    gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, occGridTex); gl.uniform1i(uLoc(gl, prog, 'uOccGridTex'), 6)
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, occIndexTex); gl.uniform1i(uLoc(gl, prog, 'uOccIndexTex'), 7)
    gl.uniform4f(uLoc(gl, prog, 'uOccMeta'), occData.gridMinX, occData.gridMinZ, occData.invCellSize, occData.gridCols)
    gl.uniform2i(uLoc(gl, prog, 'uOccInfo'), occData.gridRows, occ ? 1 : 0)

    doorBoxesArr.fill(0)
    if (occ) {
      for (let i = 0; i < 3 && i < occ.doors.length; i++) {
        const d = occ.doors[i]!
        doorBoxesArr[i * 8] = d.x0; doorBoxesArr[i * 8 + 1] = d.y0; doorBoxesArr[i * 8 + 2] = d.z0; doorBoxesArr[i * 8 + 3] = d.active ? 1 : 0
        doorBoxesArr[i * 8 + 4] = d.x1; doorBoxesArr[i * 8 + 5] = d.y1; doorBoxesArr[i * 8 + 6] = d.z1; doorBoxesArr[i * 8 + 7] = 0
      }
    }
    gl.uniform4fv(uLoc(gl, prog, 'uDoorBoxes[0]'), doorBoxesArr)

    const lc = Math.min(32, sceneLights.length)
    for (let i = 0; i < lc; i++) {
      const l = sceneLights[i]!
      lightPosRadArr[i * 4] = l.x; lightPosRadArr[i * 4 + 1] = l.y; lightPosRadArr[i * 4 + 2] = l.z; lightPosRadArr[i * 4 + 3] = l.radius
      lightColIntArr[i * 4] = l.r; lightColIntArr[i * 4 + 1] = l.g; lightColIntArr[i * 4 + 2] = l.b; lightColIntArr[i * 4 + 3] = l.intensity
      lightMetaArr[i * 4] = l.role === 'outside' ? 0 : l.role === 'inside' ? 1 : 2
      lightMetaArr[i * 4 + 1] = l.coneDown ?? 0
    }
    gl.uniform4fv(uLoc(gl, prog, 'uLightPosRad[0]'), lightPosRadArr)
    gl.uniform4fv(uLoc(gl, prog, 'uLightColInt[0]'), lightColIntArr)
    gl.uniform4fv(uLoc(gl, prog, 'uLightMeta[0]'), lightMetaArr)
    gl.uniform1i(uLoc(gl, prog, 'uLightCount'), lc)

    gl.uniform4fv(uLoc(gl, prog, 'uRoofs[0]'), wUniforms.roofs)
    gl.uniform1i(uLoc(gl, prog, 'uRoofCount'), wUniforms.roofCount)
    gl.uniform4fv(uLoc(gl, prog, 'uOpeningsA[0]'), wUniforms.openingsA)
    gl.uniform4fv(uLoc(gl, prog, 'uOpeningsB[0]'), wUniforms.openingsB)
    gl.uniform1i(uLoc(gl, prog, 'uOpeningCount'), wUniforms.openingCount)
    gl.uniform4f(uLoc(gl, prog, 'uWeatherVec'), wUniforms.trainHead, wUniforms.trackY, wUniforms.trackZ, spillEnabled ? 1 : 0)
    gl.uniform3f(uLoc(gl, prog, 'uWeatherFlags'), sky.wet ? 1 : 0, sky.dusk ? 1 : 0, weatherName === 'Night' ? 1 : 0)
  }

  return {
    isWebGL2: true,

    renderFrame(input: GlRenderFrameInput): void {
      const { view, world, sky, debugMode, glCastBridge } = input
      const w = view.width
      const h = view.height
      if (w <= 0 || h <= 0) return
      ensureScreenFbos(w, h)

      const cam = buildGlCamera(view)
      const bg = view.background
      const bgR = (bg >> 16) & 255
      const bgG = (bg >> 8) & 255
      const bgB = bg & 255
      const rawLight = view.light ?? sky.view.light
      const lLen = Math.hypot(rawLight[0]!, rawLight[1]!, rawLight[2]!) || 1
      const sunDir: readonly [number, number, number] = [rawLight[0]! / lLen, rawLight[1]! / lLen, rawLight[2]! / lLen]
      const shadowMat = buildSunShadowMatrix(rawLight, bounds)

      syncDoorOccluders(sectorOcclusion, world)
      const sceneLights = buildSceneLights(block, sky, input.weather, input.spillEnabled, world)
      const activeOcclusion = debugMode === 'material' || debugMode === 'depth' || debugMode === 'normal' ? undefined : sectorOcclusion
      const wUniforms = packWeatherUniforms(block, world)
      const doorOffsets = doorHingeOffsets(block, world)
      const timeSec = world.tick / 60

      const pieceOffsets = {
        ...(sky.orchard && { train: [sky.trainX, 0, 0] as const }),
        ...doorOffsets,
      }
      const resolveBatchMatrix = (pieceId: string | undefined): Float32Array | null => {
        if (!pieceId) return IDENTITY_MAT4
        return resolveGroupModelMatrix({ pieceId }, world, pieceOffsets, timeSec)
      }

      const canopyTr = sky.orchard ? world.transform('canopy') : null
      const canopyIntact = Boolean(canopyTr && canopyTr[13]! > -0.5)
      const needSplats = debugMode === 'hybrid' || debugMode === 'splats'
      const needBackdrop = debugMode !== 'splats'
      const needShadowMap = debugMode === 'hybrid' || debugMode === 'surfaces'

      // 1. Update 1024x1024 directional sun shadow map only when light or breakables change
      if (needShadowMap && shadowMat.valid) {
        const transforms = envGeom.shadowDynamicBatches.map(b => world.transform(b.pieceId)?.join(',') ?? '-')
        const sKey = `${Math.round(sunDir[0] * 1000)}:${Math.round(sunDir[1] * 1000)}:${Math.round(sunDir[2] * 1000)}:${debugMode}:${transforms.join('|')}:${input.cutawayLayer}:${input.hideCeilings ? 1 : 0}`
        if (cachedShadowKey !== sKey || cachedShadowWorld !== world) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo)
          gl.viewport(0, 0, shadowSize, shadowSize)
          gl.enable(gl.DEPTH_TEST)
          gl.depthFunc(gl.LESS)
          gl.depthMask(true)
          gl.disable(gl.BLEND)
          gl.disable(gl.CULL_FACE)
          gl.clearDepth(1.0)
          gl.clear(gl.DEPTH_BUFFER_BIT)
          gl.useProgram(shadowProg.program)
          gl.uniformMatrix4fv(uLoc(gl, shadowProg, 'uLightViewProj'), false, shadowMat.lightViewProj)
          gl.bindVertexArray(shadowVao)

          if (envGeom.shadowStaticCount > 0) {
            gl.uniformMatrix4fv(uLoc(gl, shadowProg, 'uModel'), false, IDENTITY_MAT4)
            gl.drawElements(gl.TRIANGLES, envGeom.shadowStaticCount, gl.UNSIGNED_INT, envGeom.shadowStaticOffset * 4)
          }
          for (const db of envGeom.shadowDynamicBatches) {
            const mat = resolveBatchMatrix(db.pieceId)
            if (!mat) continue
            gl.uniformMatrix4fv(uLoc(gl, shadowProg, 'uModel'), false, mat)
            gl.drawElements(gl.TRIANGLES, db.indexCount, gl.UNSIGNED_INT, db.indexOffset * 4)
          }
          gl.bindVertexArray(null)
          cachedShadowKey = sKey
          cachedShadowWorld = world
        }
      }

      // Prepare optional studio Cast frame (garments, cards, cached bodies, shadow pools)
      const useStudio = Boolean(glCastBridge && debugMode === 'hybrid')
      // Restrict the shared body, garment and card rig to lights that can
      // reach at least one actor, with a full body length of motion margin.
      const actorLights = sceneLights.slice(0, 32).filter(light => input.actorInputs.some(actor => {
        const p = actor.pose.joints.pelvis
        if (!p) return true
        const reach = light.radius + actor.height
        return (light.x - p[0]) ** 2 + (light.y - p[1]) ** 2 + (light.z - p[2]) ** 2 <= reach * reach
      }))
      let preparedBridge: ReturnType<GlCastBridge['prepareFrame']> | undefined
      if (useStudio && glCastBridge) {
        preparedBridge = glCastBridge.prepareFrame({
          actors: input.actorInputs,
          view,
          weather: input.weather,
          outline: input.outline,
          key: input.useSunOverride ? input.sunKey : undefined,
          fill: input.useSunOverride ? input.sunFill : undefined,
          sceneLights,
          occlusion: activeOcclusion,
          castMode: input.castMode,
          bloomMode: input.bloomMode,
        })
      }

      // 2. Main opaque scene pass (MRT: color RGBA8 + meta RG32F)
      gl.bindFramebuffer(gl.FRAMEBUFFER, opaqueFbo)
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1])
      gl.viewport(0, 0, w, h)
      gl.clearBufferfv(gl.COLOR, 0, [bgR / 255, bgG / 255, bgB / 255, 1.0])
      gl.clearBufferfv(gl.COLOR, 1, [1e20, -1.0, 0.0, 1.0])
      gl.clearBufferfv(gl.DEPTH, 0, [1.0])

      gl.enable(gl.DEPTH_TEST)
      gl.depthFunc(gl.LESS)
      gl.depthMask(true)
      gl.disable(gl.BLEND)

      if (needBackdrop) {
        gl.useProgram(envOpaqueProg.program)
        gl.uniform1i(uLoc(gl, envOpaqueProg, 'uVertexLighting'), input.vertexLighting ? 1 : 0)
        gl.uniformMatrix4fv(uLoc(gl, envOpaqueProg, 'uViewProj'), false, cam.viewProjMat)
        gl.uniformMatrix4fv(uLoc(gl, envOpaqueProg, 'uViewMat'), false, cam.viewMat)
        gl.uniform3f(uLoc(gl, envOpaqueProg, 'uCamEye'), cam.eye[0], cam.eye[1], cam.eye[2])
        gl.uniform3f(uLoc(gl, envOpaqueProg, 'uCamFwd'), cam.fx, cam.fy, cam.fz)
        gl.uniform1f(uLoc(gl, envOpaqueProg, 'uCamF'), cam.f)
        gl.uniform1i(uLoc(gl, envOpaqueProg, 'uOrtho'), cam.ortho ? 1 : 0)
        gl.uniform1f(uLoc(gl, envOpaqueProg, 'uAmbient'), view.ambient ?? sky.view.ambient)
        gl.uniform1f(uLoc(gl, envOpaqueProg, 'uKeyGain'), sky.keyGain)
        gl.uniform1f(uLoc(gl, envOpaqueProg, 'uHaze'), view.haze ?? sky.view.haze)
        gl.uniform3f(uLoc(gl, envOpaqueProg, 'uBgColor'), bgR, bgG, bgB)
        gl.uniform1f(uLoc(gl, envOpaqueProg, 'uTexScale'), input.textureScale)
        gl.uniform1f(uLoc(gl, envOpaqueProg, 'uRelief'), input.reliefStrength)
        gl.uniform1i(uLoc(gl, envOpaqueProg, 'uRgbSigns'), input.rgbSigns ? 1 : 0)
        gl.uniform1i(uLoc(gl, envOpaqueProg, 'uCanopyIntact'), canopyIntact ? 1 : 0)
        gl.uniform1i(uLoc(gl, envOpaqueProg, 'uDebugMode'), DEBUG_MODE_ID[debugMode])

        if (input.gpuAtlas) {
          const ab = getAtlasBundle(input.gpuAtlas)
          gl.uniform1i(uLoc(gl, envOpaqueProg, 'uUseAtlas'), 1)
          gl.uniform1f(uLoc(gl, envOpaqueProg, 'uCropScale'), ab.cropScale)
          gl.uniform4fv(uLoc(gl, envOpaqueProg, 'uMatTuneA[0]'), ab.tuneA)
          gl.uniform4fv(uLoc(gl, envOpaqueProg, 'uMatTuneB[0]'), ab.tuneB)
          gl.uniform3fv(uLoc(gl, envOpaqueProg, 'uMatMeanRgb[0]'), ab.meanRgb)
          gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D_ARRAY, ab.surfaceTex); gl.uniform1i(uLoc(gl, envOpaqueProg, 'uSurfaceAtlas'), 1)
          gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D_ARRAY, ab.signTex); gl.uniform1i(uLoc(gl, envOpaqueProg, 'uSignAtlas'), 2)
        } else {
          gl.uniform1i(uLoc(gl, envOpaqueProg, 'uUseAtlas'), 0)
          gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D_ARRAY, dummySurfaceTex); gl.uniform1i(uLoc(gl, envOpaqueProg, 'uSurfaceAtlas'), 1)
          gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D_ARRAY, dummySignTex); gl.uniform1i(uLoc(gl, envOpaqueProg, 'uSignAtlas'), 2)
        }
        gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, labelTex); gl.uniform1i(uLoc(gl, envOpaqueProg, 'uLabelAtlas'), 3)

        bindOcclusionAndLights(envOpaqueProg, needShadowMap && shadowMat.valid, sunDir, shadowMat.lightViewProj, sceneLights, activeOcclusion, wUniforms, sky, input.weather, input.spillEnabled)

        gl.bindVertexArray(envVao)
        let lastCull = -1
        let lastSurfaceOffset = -1
        for (const b of envGeom.opaqueBatches) {
          if (b.layer > input.cutawayLayer) continue
          if (input.hideCeilings && b.isCeiling) continue
          const mat = resolveBatchMatrix(b.pieceId)
          if (!mat) continue
          const needCull = b.doubleSided ? 0 : 1
          if (needCull !== lastCull) {
            if (needCull) {
              gl.enable(gl.CULL_FACE)
              gl.cullFace(gl.BACK)
              gl.frontFace(gl.CCW)
            } else {
              gl.disable(gl.CULL_FACE)
            }
            lastCull = needCull
          }
          const needSurfaceOffset = b.isSurface ? 1 : 0
          if (needSurfaceOffset !== lastSurfaceOffset) {
            if (needSurfaceOffset) {
              gl.enable(gl.POLYGON_OFFSET_FILL)
              gl.polygonOffset(1.0, 1.0)
            } else {
              gl.disable(gl.POLYGON_OFFSET_FILL)
            }
            lastSurfaceOffset = needSurfaceOffset
          }
          gl.uniformMatrix4fv(uLoc(gl, envOpaqueProg, 'uModel'), false, mat)
          gl.drawElements(gl.TRIANGLES, b.indexCount, gl.UNSIGNED_INT, b.indexOffset * 4)
        }
        gl.bindVertexArray(null)
        gl.disable(gl.POLYGON_OFFSET_FILL)
        gl.disable(gl.CULL_FACE)
      }

      // Draw opaque garments for Cast actors
      if (useStudio && glCastBridge && preparedBridge && debugMode === 'hybrid') {
        const garmentAtlasTex = getGarmentAtlasTex(glCastBridge)
        gl.useProgram(garmentProg.program)
        gl.uniformMatrix4fv(uLoc(gl, garmentProg, 'uViewMat'), false, cam.viewMat)
        gl.uniformMatrix4fv(uLoc(gl, garmentProg, 'uProjMat'), false, cam.projMat)
        gl.uniform3f(uLoc(gl, garmentProg, 'uCamEye'), cam.eye[0], cam.eye[1], cam.eye[2])
        gl.uniform3f(uLoc(gl, garmentProg, 'uCamFwd'), cam.fx, cam.fy, cam.fz)
        gl.uniform1f(uLoc(gl, garmentProg, 'uCamF'), cam.f)
        gl.uniform1i(uLoc(gl, garmentProg, 'uOrtho'), cam.ortho ? 1 : 0)
        gl.uniform1f(uLoc(gl, garmentProg, 'uHaze'), view.haze ?? sky.view.haze)
        gl.uniform3f(uLoc(gl, garmentProg, 'uBgColor'), bgR, bgG, bgB)
        gl.uniform1i(uLoc(gl, garmentProg, 'uApplySceneLights'), 1)
        bindOcclusionAndLights(garmentProg, needShadowMap && shadowMat.valid, sunDir, shadowMat.lightViewProj, actorLights, activeOcclusion, wUniforms, sky, input.weather, input.spillEnabled)
        gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D_ARRAY, garmentAtlasTex); gl.uniform1i(uLoc(gl, garmentProg, 'uGarmentAtlas'), 10)

        for (const af of preparedBridge.actors) {
          const meshes = glCastBridge.getActorMeshes(af.id)
          if (!meshes || meshes.garment.opaqueIndices.length === 0) continue
          const gGpu = getGarmentGpu(meshes.garment)
          gl.activeTexture(gl.TEXTURE8)
          gl.bindTexture(gl.TEXTURE_2D, gGpu.jointTex)
          if (gGpu.jointCount !== af.jointCount) {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, af.jointCount, 0, gl.RGBA, gl.FLOAT, af.jointPalette)
            gGpu.jointCount = af.jointCount
          } else {
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, af.jointCount, gl.RGBA, gl.FLOAT, af.jointPalette)
          }
          gl.uniform1i(uLoc(gl, garmentProg, 'uJointPalette'), 8)
          gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, gGpu.patchTex); gl.uniform1i(uLoc(gl, garmentProg, 'uPatchTex'), 9)
          gl.uniform1f(uLoc(gl, garmentProg, 'uOwnerId'), af.ownerId)
          gl.uniform1i(uLoc(gl, garmentProg, 'uActorInside'), af.isInside ? 1 : 0)

          const lmp = af.clothLamps
          gl.uniform1i(uLoc(gl, garmentProg, 'uLampsActive'), lmp.active ? 1 : 0)
          if (lmp.active) {
            gl.uniform1i(uLoc(gl, garmentProg, 'uLampLook'), lmp.lookIdx)
            gl.uniform4f(uLoc(gl, garmentProg, 'uLampParams'), lmp.key, lmp.fill, lmp.rim, lmp.amount)
            gl.uniform3f(uLoc(gl, garmentProg, 'uLampLightDir'), lmp.lightDir[0], lmp.lightDir[1], lmp.lightDir[2])
            gl.uniform3f(uLoc(gl, garmentProg, 'uLampViewDir'), lmp.viewDir[0], lmp.viewDir[1], lmp.viewDir[2])
            gl.uniform3f(uLoc(gl, garmentProg, 'uLampFillTint'), lmp.fillTint[0], lmp.fillTint[1], lmp.fillTint[2])
            gl.uniform3f(uLoc(gl, garmentProg, 'uLampKeyTint'), lmp.keyTint[0], lmp.keyTint[1], lmp.keyTint[2])
            gl.uniform3f(uLoc(gl, garmentProg, 'uLampEdgeTint'), lmp.edgeTint[0], lmp.edgeTint[1], lmp.edgeTint[2])
          }

          gl.bindVertexArray(gGpu.vao)
          gl.drawElements(gl.TRIANGLES, gGpu.opaqueCount, gl.UNSIGNED_INT, 0)
        }
        gl.bindVertexArray(null)
      }

      // Draw opaque splat clouds (static environment trees + prepared Cast bodies + sky/damage splats)
      const allSplats: { draw: Draw3d; ownerId: number; isDynamic: boolean; cacheKey?: string; bodyVersion?: number; isInside?: boolean }[] = []
      if (needSplats) {
        for (const sg of input.splatGroups) {
          allSplats.push({ draw: sg.draw, ownerId: sg.ownerId, isDynamic: Boolean(sg.isDynamic) })
        }
        if (preparedBridge) {
          for (const af of preparedBridge.actors) {
            allSplats.push({
              draw: af.bodyDraw,
              ownerId: af.ownerId,
              isDynamic: af.bodyVersion === undefined,
              cacheKey: af.bodyVersion !== undefined ? af.id : undefined,
              bodyVersion: af.bodyVersion,
              isInside: af.isInside,
            })
          }
        }
      }

      const uploadSplatBuf = (d: Draw3d, buf: SplatGpuBuffer, version: number, usage: number) => {
        const needed = d.radii.length * 11
        if (dynSplatCapacityFloats < needed) {
          dynSplatCapacityFloats = Math.max(needed, dynSplatCapacityFloats * 2)
          dynSplatScratch = new Float32Array(dynSplatCapacityFloats)
          gl.bindBuffer(gl.ARRAY_BUFFER, dynSplatVbo)
          gl.bufferData(gl.ARRAY_BUFFER, dynSplatScratch.byteLength, gl.DYNAMIC_DRAW)
        }
        const packed = packSplatFloats(d, dynSplatScratch)
        buf.count = packed.count
        buf.hasOpaque = packed.hasOpaque
        buf.hasTranslucent = packed.hasTranslucent
        buf.colorsRef = d.colors
        buf.version = version
        if (packed.count > 0) {
          gl.bindBuffer(gl.ARRAY_BUFFER, buf.instVbo)
          if (buf.capacityFloats < packed.count * 11) {
            buf.capacityFloats = Math.max(packed.count * 11, buf.capacityFloats * 2)
            gl.bufferData(gl.ARRAY_BUFFER, buf.capacityFloats * 4, usage)
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, dynSplatScratch.subarray(0, packed.count * 11))
          } else {
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, dynSplatScratch.subarray(0, packed.count * 11))
          }
        }
      }

      const drawSplatDraw = (
        s: { draw: Draw3d; ownerId: number; isDynamic: boolean; cacheKey?: string; bodyVersion?: number; isInside?: boolean },
        opaquePass: boolean,
      ) => {
        const d = s.draw
        const cnt = d.radii.length
        if (cnt === 0) return

        let buf: SplatGpuBuffer | undefined
        if (s.cacheKey !== undefined && s.bodyVersion !== undefined) {
          buf = castBodySplatCache.get(s.cacheKey)
          if (!buf) {
            const vbo = gl.createBuffer()!
            const vao = gl.createVertexArray()!
            setupSplatVao(vao, vbo, true)
            buf = {
              vao,
              instVbo: vbo,
              count: 0,
              capacityFloats: 0,
              colorsRef: d.colors,
              hasOpaque: false,
              hasTranslucent: false,
              version: -1,
            }
            castBodySplatCache.set(s.cacheKey, buf)
          }
          if (buf.version !== s.bodyVersion || buf.colorsRef !== d.colors) {
            uploadSplatBuf(d, buf, s.bodyVersion, gl.DYNAMIC_DRAW)
          }
          if ((opaquePass && !buf.hasOpaque) || (!opaquePass && !buf.hasTranslucent) || buf.count === 0) return
        } else if (!s.isDynamic && d.positions instanceof Float32Array) {
          buf = staticSplatCache.get(d.positions)
          if (!buf) {
            const vbo = gl.createBuffer()!
            const vao = gl.createVertexArray()!
            setupSplatVao(vao, vbo)
            buf = {
              vao,
              instVbo: vbo,
              count: 0,
              capacityFloats: 0,
              colorsRef: d.colors,
              hasOpaque: false,
              hasTranslucent: false,
              version: 0,
            }
            uploadSplatBuf(d, buf, 1, gl.STATIC_DRAW)
            staticSplatCache.set(d.positions, buf)
          } else if (buf.colorsRef !== d.colors) {
            uploadSplatBuf(d, buf, buf.version + 1, gl.STATIC_DRAW)
          }
          if ((opaquePass && !buf.hasOpaque) || (!opaquePass && !buf.hasTranslucent) || buf.count === 0) return
        } else {
          const needed = cnt * 11
          if (dynSplatCapacityFloats < needed) {
            dynSplatCapacityFloats = Math.max(needed, dynSplatCapacityFloats * 2)
            dynSplatScratch = new Float32Array(dynSplatCapacityFloats)
            gl.bindBuffer(gl.ARRAY_BUFFER, dynSplatVbo)
            gl.bufferData(gl.ARRAY_BUFFER, dynSplatScratch.byteLength, gl.DYNAMIC_DRAW)
          }
          const packed = packSplatFloats(d, dynSplatScratch)
          if ((opaquePass && !packed.hasOpaque) || (!opaquePass && !packed.hasTranslucent) || packed.count === 0) return
          gl.bindBuffer(gl.ARRAY_BUFFER, dynSplatVbo)
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, dynSplatScratch.subarray(0, packed.count * 11))
          buf = {
            vao: dynSplatVao,
            instVbo: dynSplatVbo,
            count: packed.count,
            capacityFloats: dynSplatCapacityFloats,
            colorsRef: d.colors,
            hasOpaque: packed.hasOpaque,
            hasTranslucent: packed.hasTranslucent,
            version: 0,
          }
        }

        const prog = opaquePass ? splatOpaqueProg : splatBlendProg
        gl.useProgram(prog.program)
        gl.uniformMatrix4fv(uLoc(gl, prog, 'uViewMat'), false, cam.viewMat)
        gl.uniformMatrix4fv(uLoc(gl, prog, 'uProjMat'), false, cam.projMat)
        gl.uniformMatrix4fv(uLoc(gl, prog, 'uModel'), false, (d.transform as Float32Array | undefined) ?? IDENTITY_MAT4)
        gl.uniform1f(uLoc(gl, prog, 'uScale'), d.scale ?? 1)
        gl.uniform2f(uLoc(gl, prog, 'uViewport'), w, h)
        gl.uniform1i(uLoc(gl, prog, 'uOrtho'), cam.ortho ? 1 : 0)
        gl.uniform1f(uLoc(gl, prog, 'uCamF'), cam.f)
        gl.uniform1i(uLoc(gl, prog, 'uUnlit'), d.unlit ? 1 : 0)
        gl.uniform1f(uLoc(gl, prog, 'uAmbient'), view.ambient ?? 0.7)
        gl.uniform3f(uLoc(gl, prog, 'uSunDir'), sunDir[0], sunDir[1], sunDir[2])
        gl.uniform1f(uLoc(gl, prog, 'uHaze'), view.haze ?? sky.view.haze)
        gl.uniform3f(uLoc(gl, prog, 'uBgColor'), bgR, bgG, bgB)
        if (opaquePass) {
          const isCastBody = Boolean(useStudio && preparedBridge && s.ownerId >= 1000)
          gl.uniform1f(uLoc(gl, prog, 'uOwnerId'), s.ownerId)
          gl.uniform1i(uLoc(gl, prog, 'uApplySceneLights'), isCastBody ? 1 : 0)
          gl.uniform1i(uLoc(gl, prog, 'uActorInside'), s.isInside ? 1 : 0)
        }
        gl.bindVertexArray(buf.vao)
        const points = s.cacheKey !== undefined && s.bodyVersion !== undefined
        gl.uniform1i(uLoc(gl, prog, 'uPoints'), points ? 1 : 0)
        if (points) gl.drawArrays(gl.POINTS, 0, buf.count)
        else gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, buf.count)
        gl.bindVertexArray(null)
      }

      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2, gl.COLOR_ATTACHMENT3])
      gl.clearBufferfv(gl.COLOR, 3, [0, 0, 0, 0])
      for (const s of allSplats) {
        drawSplatDraw(s, true)
      }

      // Debug modes 'material' | 'depth' | 'normal' skip post-FX and present immediately
      if (debugMode === 'material' || debugMode === 'depth' || debugMode === 'normal') {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        gl.viewport(0, 0, w, h)
        gl.disable(gl.DEPTH_TEST)
        gl.disable(gl.BLEND)
        gl.useProgram(blitProg.program)
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texOpaqueCol); gl.uniform1i(uLoc(gl, blitProg, 'uTex'), 0)
        gl.bindVertexArray(emptyVao)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.bindVertexArray(null)
        return
      }

      // 3. Prop ground contact shadows + actor foot shadows + 8-tap spiral SSAO -> postAFbo
      let poolCount = 0
      const enableContact = needShadowMap && (debugMode === 'hybrid' || debugMode === 'surfaces')
      if (enableContact) {
        for (let i = 0; i < propShadowPools.length && poolCount < maxPools; i++) {
          const p = propShadowPools[i]!
          const o = poolCount * 8
          poolsScratch[o] = p.cx; poolsScratch[o + 1] = p.groundY; poolsScratch[o + 2] = p.cz; poolsScratch[o + 3] = p.rx
          poolsScratch[o + 4] = p.rz; poolsScratch[o + 5] = p.darkness; poolsScratch[o + 6] = 0; poolsScratch[o + 7] = 0
          poolCount++
        }
        if (preparedBridge) {
          for (const af of preparedBridge.actors) {
            for (const p of af.shadowPools) {
              if (poolCount >= maxPools) break
              const o = poolCount * 8
              poolsScratch[o] = p.cx; poolsScratch[o + 1] = p.groundY; poolsScratch[o + 2] = p.darkness; poolsScratch[o + 3] = p.rx
              poolsScratch[o + 4] = p.ry; poolsScratch[o + 5] = p.strength; poolsScratch[o + 6] = p.centerZ; poolsScratch[o + 7] = 1
              poolCount++
            }
          }
        }
        if (poolCount > 0) {
          gl.bindTexture(gl.TEXTURE_2D, poolsTex)
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2, poolCount, gl.RGBA, gl.FLOAT, poolsScratch.subarray(0, poolCount * 8))
        }
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, postAFbo)
      gl.drawBuffers([gl.COLOR_ATTACHMENT0])
      gl.viewport(0, 0, w, h)
      gl.disable(gl.DEPTH_TEST)
      gl.disable(gl.BLEND)
      gl.useProgram(contactAoProg.program)
      bindOcclusionAndLights(contactAoProg, needShadowMap && shadowMat.valid, sunDir, shadowMat.lightViewProj, actorLights, activeOcclusion, wUniforms, sky, input.weather, input.spillEnabled)
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, texOpaqueCol); gl.uniform1i(uLoc(gl, contactAoProg, 'uColorTex'), 3)
      gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_2D, texBodyCenter); gl.uniform1i(uLoc(gl, contactAoProg, 'uBodyCenter'), 8)
      gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, texBodyNormal); gl.uniform1i(uLoc(gl, contactAoProg, 'uBodyNormal'), 9)
      gl.uniform1f(uLoc(gl, contactAoProg, 'uHaze'), view.haze ?? sky.view.haze)
      gl.uniform3f(uLoc(gl, contactAoProg, 'uBgColor'), bgR, bgG, bgB)
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texMeta); gl.uniform1i(uLoc(gl, contactAoProg, 'uMetaTex'), 1)
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, poolsTex); gl.uniform1i(uLoc(gl, contactAoProg, 'uPoolsTex'), 2)
      gl.uniform1i(uLoc(gl, contactAoProg, 'uPoolCount'), poolCount)
      gl.uniform1i(uLoc(gl, contactAoProg, 'uEnableContact'), enableContact ? 1 : 0)
      gl.uniform1i(uLoc(gl, contactAoProg, 'uEnableSsao'), needBackdrop && !cam.ortho ? 1 : 0)
      gl.uniform2i(uLoc(gl, contactAoProg, 'uSize'), w, h)
      gl.uniform3f(uLoc(gl, contactAoProg, 'uCamEye'), cam.eye[0], cam.eye[1], cam.eye[2])
      gl.uniform3f(uLoc(gl, contactAoProg, 'uCamRight'), cam.rx, 0, cam.rz)
      gl.uniform3f(uLoc(gl, contactAoProg, 'uCamUp'), cam.ux, cam.uy, cam.uz)
      gl.uniform3f(uLoc(gl, contactAoProg, 'uCamFwd'), cam.fx, cam.fy, cam.fz)
      gl.uniform1f(uLoc(gl, contactAoProg, 'uCamF'), cam.f)
      gl.uniform1i(uLoc(gl, contactAoProg, 'uOrtho'), cam.ortho ? 1 : 0)
      const fovC = Math.max(0.25, Math.min(2.2, view.fov ?? 0.85))
      const fovGain = Math.max(0.85, Math.min(1.15, Math.tan(0.425) / Math.tan(fovC * 0.5)))
      gl.uniform1f(uLoc(gl, contactAoProg, 'uFovGain'), fovGain)
      gl.bindVertexArray(emptyVao)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindVertexArray(null)

      // 4. Translucent pass: splats (rain/signals/halos), glazing, translucent anatomy, and atmosphere
      gl.bindFramebuffer(gl.FRAMEBUFFER, translucentFbo)
      gl.drawBuffers([gl.COLOR_ATTACHMENT0])
      gl.viewport(0, 0, w, h)
      gl.enable(gl.DEPTH_TEST)
      gl.depthFunc(gl.LESS)
      gl.depthMask(false)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)

      for (const s of allSplats) {
        drawSplatDraw(s, false)
      }

      // Translucent garments (sheer lace, stockings, glasses, etc.) depth-tested against final opaque scene
      if (useStudio && glCastBridge && preparedBridge && debugMode === 'hybrid') {
        let hasTranslucentGarments = false
        for (const af of preparedBridge.actors) {
          const meshes = glCastBridge.getActorMeshes(af.id)
          if (meshes && meshes.garment.translucentIndices.length > 0) {
            hasTranslucentGarments = true
            break
          }
        }
        if (hasTranslucentGarments) {
          const garmentAtlasTex = getGarmentAtlasTex(glCastBridge)
          gl.disable(gl.CULL_FACE)
          gl.useProgram(garmentProg.program)
          gl.uniformMatrix4fv(uLoc(gl, garmentProg, 'uViewMat'), false, cam.viewMat)
          gl.uniformMatrix4fv(uLoc(gl, garmentProg, 'uProjMat'), false, cam.projMat)
          gl.uniform3f(uLoc(gl, garmentProg, 'uCamEye'), cam.eye[0], cam.eye[1], cam.eye[2])
          gl.uniform3f(uLoc(gl, garmentProg, 'uCamFwd'), cam.fx, cam.fy, cam.fz)
          gl.uniform1f(uLoc(gl, garmentProg, 'uCamF'), cam.f)
          gl.uniform1i(uLoc(gl, garmentProg, 'uOrtho'), cam.ortho ? 1 : 0)
          gl.uniform1f(uLoc(gl, garmentProg, 'uHaze'), view.haze ?? sky.view.haze)
          gl.uniform3f(uLoc(gl, garmentProg, 'uBgColor'), bgR, bgG, bgB)
          gl.uniform1i(uLoc(gl, garmentProg, 'uApplySceneLights'), 1)
          bindOcclusionAndLights(garmentProg, needShadowMap && shadowMat.valid, sunDir, shadowMat.lightViewProj, actorLights, activeOcclusion, wUniforms, sky, input.weather, input.spillEnabled)
          gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D_ARRAY, garmentAtlasTex); gl.uniform1i(uLoc(gl, garmentProg, 'uGarmentAtlas'), 10)

          for (const af of preparedBridge.actors) {
            const meshes = glCastBridge.getActorMeshes(af.id)
            if (!meshes || meshes.garment.translucentIndices.length === 0) continue
            const gGpu = getGarmentGpu(meshes.garment)
            gl.activeTexture(gl.TEXTURE8)
            gl.bindTexture(gl.TEXTURE_2D, gGpu.jointTex)
            gl.uniform1i(uLoc(gl, garmentProg, 'uJointPalette'), 8)
            gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, gGpu.patchTex); gl.uniform1i(uLoc(gl, garmentProg, 'uPatchTex'), 9)
            gl.uniform1f(uLoc(gl, garmentProg, 'uOwnerId'), af.ownerId)
            gl.uniform1i(uLoc(gl, garmentProg, 'uActorInside'), af.isInside ? 1 : 0)

            const lmp = af.clothLamps
            gl.uniform1i(uLoc(gl, garmentProg, 'uLampsActive'), lmp.active ? 1 : 0)
            if (lmp.active) {
              gl.uniform1i(uLoc(gl, garmentProg, 'uLampLook'), lmp.lookIdx)
              gl.uniform4f(uLoc(gl, garmentProg, 'uLampParams'), lmp.key, lmp.fill, lmp.rim, lmp.amount)
              gl.uniform3f(uLoc(gl, garmentProg, 'uLampLightDir'), lmp.lightDir[0], lmp.lightDir[1], lmp.lightDir[2])
              gl.uniform3f(uLoc(gl, garmentProg, 'uLampViewDir'), lmp.viewDir[0], lmp.viewDir[1], lmp.viewDir[2])
              gl.uniform3f(uLoc(gl, garmentProg, 'uLampFillTint'), lmp.fillTint[0], lmp.fillTint[1], lmp.fillTint[2])
              gl.uniform3f(uLoc(gl, garmentProg, 'uLampKeyTint'), lmp.keyTint[0], lmp.keyTint[1], lmp.keyTint[2])
              gl.uniform3f(uLoc(gl, garmentProg, 'uLampEdgeTint'), lmp.edgeTint[0], lmp.edgeTint[1], lmp.edgeTint[2])
            }

            gl.bindVertexArray(gGpu.vao)
            gl.drawElements(gl.TRIANGLES, gGpu.translucentCount, gl.UNSIGNED_INT, gGpu.translucentOffsetBytes)
          }
          gl.bindVertexArray(null)
        }
      }

      if (needBackdrop && (debugMode === 'hybrid' || debugMode === 'surfaces')) {
        gl.useProgram(envGlassProg.program)
        gl.uniformMatrix4fv(uLoc(gl, envGlassProg, 'uViewProj'), false, cam.viewProjMat)
        gl.uniformMatrix4fv(uLoc(gl, envGlassProg, 'uViewMat'), false, cam.viewMat)
        gl.uniform3f(uLoc(gl, envGlassProg, 'uCamEye'), cam.eye[0], cam.eye[1], cam.eye[2])
        gl.uniform3f(uLoc(gl, envGlassProg, 'uCamFwd'), cam.fx, cam.fy, cam.fz)
        gl.uniform1i(uLoc(gl, envGlassProg, 'uOrtho'), cam.ortho ? 1 : 0)
        gl.uniform1f(uLoc(gl, envGlassProg, 'uAmbient'), view.ambient ?? sky.view.ambient)
        gl.uniform1f(uLoc(gl, envGlassProg, 'uKeyGain'), sky.keyGain)
        gl.uniform1f(uLoc(gl, envGlassProg, 'uHaze'), view.haze ?? sky.view.haze)
        gl.uniform3f(uLoc(gl, envGlassProg, 'uBgColor'), bgR, bgG, bgB)
        gl.uniform1i(uLoc(gl, envGlassProg, 'uCanopyIntact'), canopyIntact ? 1 : 0)
        bindOcclusionAndLights(envGlassProg, needShadowMap && shadowMat.valid, sunDir, shadowMat.lightViewProj, sceneLights, activeOcclusion, wUniforms, sky, input.weather, input.spillEnabled)

        gl.bindVertexArray(envVao)
        for (const b of envGeom.translucentBatches) {
          if (b.layer > input.cutawayLayer) continue
          const mat = resolveBatchMatrix(b.pieceId)
          if (!mat) continue
          if (b.doubleSided) {
            gl.disable(gl.CULL_FACE)
          } else {
            gl.enable(gl.CULL_FACE)
            gl.cullFace(gl.BACK)
            gl.frontFace(gl.CCW)
          }
          gl.uniformMatrix4fv(uLoc(gl, envGlassProg, 'uModel'), false, mat)
          gl.drawElements(gl.TRIANGLES, b.indexCount, gl.UNSIGNED_INT, b.indexOffset * 4)
        }
        gl.bindVertexArray(null)
        gl.disable(gl.CULL_FACE)

        // Atmosphere cones & halos
        const atmosVerts = buildAtmosphereGeometry(view, block, world, sky, input.weather, sceneLights, input.spillEnabled, atmosScratch)
        if (atmosVerts > 0) {
          // Copy texPostA -> texPostB so atmosphere can read pre-atmosphere color safely
          gl.bindFramebuffer(gl.FRAMEBUFFER, postBFbo)
          gl.disable(gl.DEPTH_TEST)
          gl.disable(gl.BLEND)
          gl.useProgram(blitProg.program)
          gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texPostA); gl.uniform1i(uLoc(gl, blitProg, 'uTex'), 0)
          gl.bindVertexArray(emptyVao)
          gl.drawArrays(gl.TRIANGLES, 0, 3)

          gl.bindFramebuffer(gl.FRAMEBUFFER, translucentFbo)
          gl.enable(gl.BLEND)
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA) // note: shader reads texPostB and blends additive
          gl.useProgram(atmosProg.program)
          gl.uniformMatrix4fv(uLoc(gl, atmosProg, 'uViewProj'), false, cam.viewProjMat)
          gl.uniformMatrix4fv(uLoc(gl, atmosProg, 'uViewMat'), false, cam.viewMat)
          gl.uniform2i(uLoc(gl, atmosProg, 'uSize'), w, h)
          gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texPostB); gl.uniform1i(uLoc(gl, atmosProg, 'uSceneColor'), 0)
          gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texMeta); gl.uniform1i(uLoc(gl, atmosProg, 'uSceneMeta'), 1)
          gl.bindBuffer(gl.ARRAY_BUFFER, atmosVbo)
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, atmosScratch.subarray(0, atmosVerts * 10))
          gl.bindVertexArray(atmosVao)
          gl.enable(gl.BLEND)
          gl.blendFunc(gl.ONE, gl.ONE)
          gl.drawArrays(gl.TRIANGLES, 0, atmosVerts)
          gl.disable(gl.BLEND)
          gl.bindVertexArray(null)
        }
      }

      // 5. Post-process finish chain: PreFinish (studio) -> Outline -> Bloom -> Quantize
      gl.depthMask(true)
      gl.disable(gl.DEPTH_TEST)
      gl.disable(gl.BLEND)
      const lutTex = getPaletteLut(input.palette)
      const studioActive = Boolean(preparedBridge)
      const activeWeather = preparedBridge?.weather ?? (input.weather as GlWeatherMode)
      const bloomMode = input.bloomMode ?? preparedBridge?.bloomMode ?? 'off'
      const grade = GRADE_BY_WEATHER[activeWeather] ?? GRADE_BY_WEATHER.Day!
      const actorLightsVecA = new Float32Array(4 * 4)
      const actorLightsStr = new Float32Array(4)
      const actorOutVec = new Float32Array(4 * 4)
      const actorRimVec = new Float32Array(4 * 3)
      const actorHairRimVec = new Float32Array(4 * 3)
      let actorCount = 0

      if (preparedBridge) {
        for (const af of preparedBridge.actors) {
          if (actorCount >= 4) break
          const o4 = actorCount * 4, o3 = actorCount * 3
          actorOutVec[o4] = af.ownerId
          actorOutVec[o4 + 1] = (af.rim.outline >> 16) & 255
          actorOutVec[o4 + 2] = (af.rim.outline >> 8) & 255
          actorOutVec[o4 + 3] = af.rim.outline & 255
          actorRimVec[o3] = (af.rim.ink >> 16) & 255
          actorRimVec[o3 + 1] = (af.rim.ink >> 8) & 255
          actorRimVec[o3 + 2] = af.rim.ink & 255
          actorHairRimVec[o3] = (af.rim.hair >> 16) & 255
          actorHairRimVec[o3 + 1] = (af.rim.hair >> 8) & 255
          actorHairRimVec[o3 + 2] = af.rim.hair & 255
          actorLightsVecA[o4] = af.ownerId
          if (af.rim.localLight) {
            actorLightsVecA[o4 + 1] = af.rim.localLight.r / 255
            actorLightsVecA[o4 + 2] = af.rim.localLight.g / 255
            actorLightsVecA[o4 + 3] = af.rim.localLight.b / 255
            actorLightsStr[actorCount] = af.rim.localLight.strength
          }
          actorCount++
        }
      }

      if (studioActive) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, postBFbo)
        gl.viewport(0, 0, w, h)
        gl.useProgram(preFinishProg.program)
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texPostA); gl.uniform1i(uLoc(gl, preFinishProg, 'uColorTex'), 0)
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texMeta); gl.uniform1i(uLoc(gl, preFinishProg, 'uMetaTex'), 1)
        gl.uniform2i(uLoc(gl, preFinishProg, 'uSize'), w, h)
        gl.uniform1i(uLoc(gl, preFinishProg, 'uStudioMode'), 1)
        gl.uniform1f(uLoc(gl, preFinishProg, 'uSharpness'), preparedBridge!.sharpness)
        gl.uniform1i(uLoc(gl, preFinishProg, 'uGradeEnabled'), preparedBridge!.grade ? 1 : 0)
        gl.uniform1f(uLoc(gl, preFinishProg, 'uContrast'), grade.contrast)
        gl.uniform1f(uLoc(gl, preFinishProg, 'uHighlights'), grade.highlights)
        gl.uniform1f(uLoc(gl, preFinishProg, 'uSaturation'), grade.saturation)
        gl.uniform1f(uLoc(gl, preFinishProg, 'uVibrance'), grade.vibrance)
        gl.uniform1f(uLoc(gl, preFinishProg, 'uDarkLift'), grade.darkLift)
        const boost = 0
        gl.uniform1f(uLoc(gl, preFinishProg, 'uActorLightBoost'), boost)
        gl.uniform4fv(uLoc(gl, preFinishProg, 'uActorLightsA[0]'), actorLightsVecA)
        gl.uniform1fv(uLoc(gl, preFinishProg, 'uActorLightStr[0]'), actorLightsStr)
        gl.uniform1i(uLoc(gl, preFinishProg, 'uActorLightCount'), actorCount)
        gl.bindVertexArray(emptyVao)
        gl.drawArrays(gl.TRIANGLES, 0, 3)

        // Outline texPostB -> texPostA
        gl.bindFramebuffer(gl.FRAMEBUFFER, postAFbo)
        gl.useProgram(outlineProg.program)
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texPostB); gl.uniform1i(uLoc(gl, outlineProg, 'uColorTex'), 0)
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texMeta); gl.uniform1i(uLoc(gl, outlineProg, 'uMetaTex'), 1)
        gl.uniform2i(uLoc(gl, outlineProg, 'uSize'), w, h)
        gl.uniform1i(uLoc(gl, outlineProg, 'uEnableOutline'), preparedBridge!.outline ? 1 : 0)
        gl.uniform1i(uLoc(gl, outlineProg, 'uStudioMode'), 1)
        const envInk = preparedBridge!.envOutlineColor
        gl.uniform3f(uLoc(gl, outlineProg, 'uEnvInk255'), (envInk >> 16) & 255, (envInk >> 8) & 255, envInk & 255)
        gl.uniform3f(uLoc(gl, outlineProg, 'uSilInk255'), 0x17, 0x16, 0x27)
        gl.uniform4fv(uLoc(gl, outlineProg, 'uActorOutline[0]'), actorOutVec)
        gl.uniform3fv(uLoc(gl, outlineProg, 'uActorRimInk[0]'), actorRimVec)
        gl.uniform1i(uLoc(gl, outlineProg, 'uActorRimCount'), actorCount)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      } else {
        // Non-studio outline: texPostA -> texPostB, then copy back to texPostA cleanly via QUANTIZE source texPostB
        gl.bindFramebuffer(gl.FRAMEBUFFER, postBFbo)
        gl.viewport(0, 0, w, h)
        gl.useProgram(outlineProg.program)
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texPostA); gl.uniform1i(uLoc(gl, outlineProg, 'uColorTex'), 0)
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texMeta); gl.uniform1i(uLoc(gl, outlineProg, 'uMetaTex'), 1)
        gl.uniform2i(uLoc(gl, outlineProg, 'uSize'), w, h)
        gl.uniform1i(uLoc(gl, outlineProg, 'uEnableOutline'), input.outline ? 1 : 0)
        gl.uniform1i(uLoc(gl, outlineProg, 'uStudioMode'), 0)
        gl.uniform3f(uLoc(gl, outlineProg, 'uEnvInk255'), 0x22, 0x23, 0x23)
        gl.uniform3f(uLoc(gl, outlineProg, 'uSilInk255'), 0x22, 0x23, 0x23)
        gl.uniform1i(uLoc(gl, outlineProg, 'uActorRimCount'), 0)
        gl.bindVertexArray(emptyVao)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }

      const quantSourceTex = studioActive ? texPostA : texPostB
      if (studioActive && bloomMode !== 'off') {
        gl.bindFramebuffer(gl.FRAMEBUFFER, bloomAFbo)
        gl.viewport(0, 0, w, h)
        gl.useProgram(bloomExtractProg.program)
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, quantSourceTex); gl.uniform1i(uLoc(gl, bloomExtractProg, 'uColorTex'), 0)
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texMeta); gl.uniform1i(uLoc(gl, bloomExtractProg, 'uMetaTex'), 1)
        gl.bindVertexArray(emptyVao)
        gl.drawArrays(gl.TRIANGLES, 0, 3)

        const radius = w >= 320 ? 4 : 2
        const kernel = w >= 320 ? KERNEL_R4_9 : KERNEL_R2_9
        gl.useProgram(bloomBlurProg.program)
        gl.uniform2i(uLoc(gl, bloomBlurProg, 'uSize'), w, h)
        gl.uniform1i(uLoc(gl, bloomBlurProg, 'uRadius'), radius)
        gl.uniform1fv(uLoc(gl, bloomBlurProg, 'uKernel[0]'), kernel)

        gl.bindFramebuffer(gl.FRAMEBUFFER, bloomBFbo)
        gl.uniform2i(uLoc(gl, bloomBlurProg, 'uDir'), 1, 0)
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texBloomA); gl.uniform1i(uLoc(gl, bloomBlurProg, 'uTex'), 0)
        gl.drawArrays(gl.TRIANGLES, 0, 3)

        gl.bindFramebuffer(gl.FRAMEBUFFER, bloomAFbo)
        gl.uniform2i(uLoc(gl, bloomBlurProg, 'uDir'), 0, 1)
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texBloomB); gl.uniform1i(uLoc(gl, bloomBlurProg, 'uTex'), 0)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }

      const hasPostHair = Boolean(studioActive && glCastBridge && preparedBridge && preparedBridge.actors.length > 0)
      const quantDstFbo = hasPostHair ? postBFbo : null
      gl.bindFramebuffer(gl.FRAMEBUFFER, quantDstFbo)
      gl.viewport(0, 0, w, h)
      gl.useProgram(quantPresentProg.program)
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, quantSourceTex); gl.uniform1i(uLoc(gl, quantPresentProg, 'uColorTex'), 0)
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texMeta); gl.uniform1i(uLoc(gl, quantPresentProg, 'uMetaTex'), 1)
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, texBloomA ?? texOpaqueCol!); gl.uniform1i(uLoc(gl, quantPresentProg, 'uBloomTex'), 2)
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, lutTex); gl.uniform1i(uLoc(gl, quantPresentProg, 'uPaletteLut'), 3)
      gl.uniform2i(uLoc(gl, quantPresentProg, 'uSize'), w, h)
      gl.uniform1i(uLoc(gl, quantPresentProg, 'uStudioMode'), studioActive ? 1 : 0)
      gl.uniform1i(uLoc(gl, quantPresentProg, 'uBloomMode'), BLOOM_MODE_ID[bloomMode])
      gl.uniform1f(uLoc(gl, quantPresentProg, 'uBloomGain'), BLOOM_GAIN_BY_WEATHER[activeWeather] ?? 0.12)
      gl.uniform1f(uLoc(gl, quantPresentProg, 'uErrThreshold'), 180.0)
      gl.uniform1i(uLoc(gl, quantPresentProg, 'uUsePrologueDither'), 1)
      gl.bindVertexArray(emptyVao)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindVertexArray(null)

      // 6. Studio hair & lash cards rendered post-finish and composited onto canvas
      if (hasPostHair && glCastBridge && preparedBridge) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, hairFbo)
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1])
        gl.viewport(0, 0, w, h)
        gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0])
        gl.clearBufferfv(gl.COLOR, 1, [1e20, -1.0, 0, 1])
        gl.clearBufferfv(gl.DEPTH, 0, [1.0])

        gl.useProgram(hairCardProg.program)
        gl.uniformMatrix4fv(uLoc(gl, hairCardProg, 'uViewMat'), false, cam.viewMat)
        gl.uniformMatrix4fv(uLoc(gl, hairCardProg, 'uProjMat'), false, cam.projMat)
        gl.uniform2i(uLoc(gl, hairCardProg, 'uSize'), w, h)
        gl.uniform1f(uLoc(gl, hairCardProg, 'uHaze'), view.haze ?? sky.view.haze)
        gl.uniform3f(uLoc(gl, hairCardProg, 'uBgColor'), bgR, bgG, bgB)
        gl.uniform3f(uLoc(gl, hairCardProg, 'uCamEye'), cam.eye[0], cam.eye[1], cam.eye[2])
        gl.uniform1i(uLoc(gl, hairCardProg, 'uApplySceneLights'), 1)
        bindOcclusionAndLights(hairCardProg, needShadowMap && shadowMat.valid, sunDir, shadowMat.lightViewProj, actorLights, activeOcclusion, wUniforms, sky, input.weather, input.spillEnabled)
        gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, texMeta); gl.uniform1i(uLoc(gl, hairCardProg, 'uSceneMeta'), 2)

        const sortedActors = [...preparedBridge.actors].sort((a, b) => {
          const ahx = a.headMatrix[12]!, ahy = a.headMatrix[13]!, ahz = a.headMatrix[14]!
          const bhx = b.headMatrix[12]!, bhy = b.headMatrix[13]!, bhz = b.headMatrix[14]!
          const az = (ahx - cam.eye[0]) * cam.fx + (ahy - cam.eye[1]) * cam.fy + (ahz - cam.eye[2]) * cam.fz
          const bz = (bhx - cam.eye[0]) * cam.fx + (bhy - cam.eye[1]) * cam.fy + (bhz - cam.eye[2]) * cam.fz
          return bz - az
        })

        let mixAmount = 1.0
        for (const af of sortedActors) {
          const meshes = glCastBridge.getActorMeshes(af.id)
          if (!meshes) continue
          const lmp = af.clothLamps
          if (lmp.active && lmp.amount < mixAmount) mixAmount = lmp.amount
          gl.uniformMatrix4fv(uLoc(gl, hairCardProg, 'uHeadMat'), false, af.headMatrix)
          gl.uniform1f(uLoc(gl, hairCardProg, 'uOwnerId'), af.ownerId)
          gl.uniform1i(uLoc(gl, hairCardProg, 'uActorInside'), af.isInside ? 1 : 0)
          gl.uniform1i(uLoc(gl, hairCardProg, 'uLampsActive'), lmp.active ? 1 : 0)
          if (lmp.active) {
            gl.uniform1i(uLoc(gl, hairCardProg, 'uLampLook'), lmp.lookIdx)
            gl.uniform4f(uLoc(gl, hairCardProg, 'uLampParams'), lmp.key, lmp.fill, lmp.rim, lmp.amount)
            gl.uniform3f(uLoc(gl, hairCardProg, 'uLampLightDir'), lmp.lightDir[0], lmp.lightDir[1], lmp.lightDir[2])
            gl.uniform3f(uLoc(gl, hairCardProg, 'uLampViewDir'), lmp.viewDir[0], lmp.viewDir[1], lmp.viewDir[2])
            gl.uniform3f(uLoc(gl, hairCardProg, 'uLampFillTint'), lmp.fillTint[0], lmp.fillTint[1], lmp.fillTint[2])
            gl.uniform3f(uLoc(gl, hairCardProg, 'uLampKeyTint'), lmp.keyTint[0], lmp.keyTint[1], lmp.keyTint[2])
            gl.uniform3f(uLoc(gl, hairCardProg, 'uLampEdgeTint'), lmp.edgeTint[0], lmp.edgeTint[1], lmp.edgeTint[2])
          }

          const drawCardSet = (cards: GlCardMeshData, matKind: number) => {
            const cg = getCardGpu(cards)
            gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, cg.tex); gl.uniform1i(uLoc(gl, hairCardProg, 'uCardTex'), 1)
            gl.uniform1i(uLoc(gl, hairCardProg, 'uMaterialKind'), matKind)
            gl.bindVertexArray(cg.vao)

            // Pass 1: Opaque hair core writes depth & meta
            gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1])
            gl.enable(gl.DEPTH_TEST)
            gl.depthMask(true)
            gl.disable(gl.BLEND)
            gl.uniform1i(uLoc(gl, hairCardProg, 'uAlphaPass'), 0)
            gl.drawElements(gl.TRIANGLES, cg.indexCount, gl.UNSIGNED_SHORT, 0)

            // Pass 2: Soft tips blend onto hair core behind existing opaque locks
            gl.drawBuffers([gl.COLOR_ATTACHMENT0])
            gl.depthMask(false)
            gl.enable(gl.BLEND)
            gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE)
            gl.uniform1i(uLoc(gl, hairCardProg, 'uAlphaPass'), 1)
            gl.drawElements(gl.TRIANGLES, cg.indexCount, gl.UNSIGNED_SHORT, 0)
          }

          drawCardSet(meshes.hairCards, 0)
          if (meshes.lashCards) drawCardSet(meshes.lashCards, 1)
        }
        gl.bindVertexArray(null)
        gl.depthMask(true)
        gl.disable(gl.DEPTH_TEST)
        gl.disable(gl.BLEND)

        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        gl.viewport(0, 0, w, h)
        gl.useProgram(hairCompProg.program)
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texPostB); gl.uniform1i(uLoc(gl, hairCompProg, 'uBaseTex'), 0)
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texMeta); gl.uniform1i(uLoc(gl, hairCompProg, 'uSceneMeta'), 1)
        gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, texHairCol); gl.uniform1i(uLoc(gl, hairCompProg, 'uHairColTex'), 2)
        gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, texHairMeta); gl.uniform1i(uLoc(gl, hairCompProg, 'uHairMetaTex'), 3)
        gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, lutTex); gl.uniform1i(uLoc(gl, hairCompProg, 'uPaletteLut'), 4)
        gl.uniform2i(uLoc(gl, hairCompProg, 'uSize'), w, h)
        gl.uniform1i(uLoc(gl, hairCompProg, 'uEnableOutline'), preparedBridge.outline ? 1 : 0)
        gl.uniform1f(uLoc(gl, hairCompProg, 'uMixAmount'), mixAmount)
        gl.uniform4fv(uLoc(gl, hairCompProg, 'uActorOutline[0]'), actorOutVec)
        gl.uniform3fv(uLoc(gl, hairCompProg, 'uActorHairRim[0]'), actorHairRimVec)
        gl.uniform1i(uLoc(gl, hairCompProg, 'uActorCount'), actorCount)
        gl.bindVertexArray(emptyVao)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.bindVertexArray(null)
      }
    },

    dispose(): void {
      gl.deleteVertexArray(emptyVao)
      gl.deleteVertexArray(envVao)
      gl.deleteVertexArray(shadowVao)
      gl.deleteVertexArray(atmosVao)
      gl.deleteVertexArray(dynSplatVao)
      gl.deleteBuffer(envVbo)
      gl.deleteBuffer(envIbo)
      gl.deleteBuffer(atmosVbo)
      gl.deleteBuffer(splatQuadVbo)
      gl.deleteBuffer(dynSplatVbo)
      gl.deleteFramebuffer(shadowFbo)
      gl.deleteTexture(shadowDepthTex)
      gl.deleteTexture(labelTex)
      gl.deleteTexture(wallTex)
      gl.deleteTexture(sectorTex)
      gl.deleteTexture(occGridTex)
      gl.deleteTexture(occIndexTex)
      gl.deleteTexture(poolsTex)
      for (const b of castBodySplatCache.values()) {
        gl.deleteVertexArray(b.vao)
        gl.deleteBuffer(b.instVbo)
      }
      castBodySplatCache.clear()
      gl.deleteTexture(dummySurfaceTex)
      gl.deleteTexture(dummySignTex)
    },
  }
}
