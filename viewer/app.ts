import {
  initSceneViewer,
  type StagedCastStudioActor,
  type StudioActorRenderInput,
  type StudioPipelineHook,
  type ViewerRuntimeConfig,
} from './shared.ts'
import { snekprtyMaterials } from '../src/private/textures/materials.ts'
import { buildSnekprtyGlAtlas } from '../src/private/textures/gl-atlas.ts'
import { duelPalette } from '../src/private/duel-palette.ts'
import { shadeStudioActor } from '../src/private/cast-stage.ts'
import { automataMaterials } from '../src/automata/materials.ts'
import { resurrect64 } from '../src/automata/palette.ts'
import { sampleActorPointLight, type ScenePointLight } from '../src/render/scene-lights.ts'
import type { SectorOcclusionIndex } from '../src/render/sector-occlusion.ts'
import { defaultInspectorState, setupInspector } from './inspector.ts'
import { setupFeedback } from './feedback.ts'
import type { Draw3d, View3d } from '@automataframework/splat/browser'
import { skinCloud, type Cloud, type Pose } from '@portable-scene/player'
import {
  applySceneLighting,
  castRim,
  computePatchNormals,
  createStudioGlCastBridge,
  decodeCardsBundle,
  decodeWardrobeBundle,
  drawActorShadow,
  drawHairCards,
  finishStudioFrame,
  lightingFromScene,
  renderWardrobeTriangles,
  shadeCastBody,
  studioInk,
  transformCardMesh,
  type HairCards,
  type LitView,
  type StudioBloomMode,
  type StudioGradeWeather,
  type WardrobeBundle,
} from '../packages/studio-render/src/index.ts'

declare const WORLD_HASH: string
declare const MANIFEST_HASH: string
declare const SURFACES_HASH: string
declare const ANATOMY_HASH: string
declare const LIGHTING_HASH: string
declare const REFERENCE: ViewerRuntimeConfig['reference']
declare const STUDIO_CAST: ViewerRuntimeConfig['cast']

const RELOAD_STATE_KEY = 'envbuilder.reload.state'

interface StudioActorRuntime {
  id: string
  base: 'studio-m' | 'studio-f'
  headJointIndex: number
  wardrobe: WardrobeBundle
  posedWardrobeCloud: Cloud
  cards: HairCards
  posedCards: HairCards
  lashes?: HairCards
  posedLashes?: HairCards
}

async function fetchVerifiedBytes(file: string, expectedSha256: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch('scene/' + file)
  if (!response.ok) throw new Error('Missing studio resource ' + file)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hex = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('')
  if (hex !== expectedSha256) throw new Error('Studio resource hash mismatch for ' + file)
  return bytes
}

function allocPosedCloud(cloud: Cloud): Cloud {
  return {
    ...cloud,
    positions: new Float32Array(cloud.positions.length),
    normals: new Float32Array(cloud.normals.length),
  }
}

function allocPosedCards(rest: HairCards): HairCards {
  return {
    positions: new Float32Array(rest.positions.length),
    normals: new Float32Array(rest.normals.length),
    indices: rest.indices,
    uv: rest.uv,
    texture: rest.texture,
  }
}

async function loadStudioCastRuntimes(
  actors: readonly StagedCastStudioActor[],
): Promise<Map<string, StudioActorRuntime>> {
  const entries = await Promise.all(
    actors.map(async spec => {
      if (!Number.isInteger(spec.headJointIndex) || spec.headJointIndex < 0) {
        throw new Error('Invalid studio headJointIndex for ' + spec.id)
      }
      const lashesFile = spec.lashesFile
      const lashesSha256 = spec.lashesSha256
      if (lashesFile && !lashesSha256) {
        throw new Error('Missing lashes hash for ' + spec.id)
      }
      const [wardrobeBytes, cardsBytes, lashesBytes] = await Promise.all([
        fetchVerifiedBytes(spec.wardrobeFile, spec.wardrobeSha256),
        fetchVerifiedBytes(spec.cardsFile, spec.cardsSha256),
        lashesFile && lashesSha256
          ? fetchVerifiedBytes(lashesFile, lashesSha256)
          : Promise.resolve(undefined),
      ])
      const wardrobe = decodeWardrobeBundle(wardrobeBytes)
      const cards = decodeCardsBundle(cardsBytes)
      const lashes = lashesBytes ? decodeCardsBundle(lashesBytes) : undefined
      const runtime: StudioActorRuntime = {
        id: spec.id,
        base: spec.base,
        headJointIndex: spec.headJointIndex,
        wardrobe,
        posedWardrobeCloud: allocPosedCloud(wardrobe.cloud),
        cards,
        posedCards: allocPosedCards(cards),
        lashes,
        posedLashes: lashes ? allocPosedCards(lashes) : undefined,
      }
      return [spec.id, runtime] as const
    }),
  )
  return new Map(entries)
}

function cameraDepth(view: View3d, pose: Pose): number {
  const pt = pose.joints.head ?? pose.joints.pelvis
  if (!pt) return 0
  const dx = view.target[0]! - view.eye[0]!
  const dy = view.target[1]! - view.eye[1]!
  const dz = view.target[2]! - view.eye[2]!
  return (pt[0] - view.eye[0]!) * dx + (pt[1] - view.eye[1]!) * dy + (pt[2] - view.eye[2]!) * dz
}

interface ActorLocalLight {
  r: number
  g: number
  b: number
  strength: number
}

/**
 * Apply subtle local scene-lamp tinting in Night/Dusk only so Cast skin ramps,
 * shadow depth, and calibrated FigureBuilderV2 silhouettes remain intact across all weather modes.
 */
function applyActorLocalLights(
  data: Uint8ClampedArray,
  owner: Int32Array,
  actorLights: ReadonlyMap<number, ActorLocalLight>,
  weatherName: string,
): void {
  if ((weatherName !== 'Night' && weatherName !== 'Dusk') || actorLights.size === 0) return
  const weatherBoost = weatherName === 'Night' ? 0.22 : 0.14

  for (let i = 0; i < owner.length; i++) {
    const o = owner[i]!
    if (o < 1000 || o >= 2000) continue
    const light = actorLights.get(o)
    if (!light) continue
    const p = i * 4
    let r = data[p]!
    let g = data[p + 1]!
    let b = data[p + 2]!

    if (r === 0x17 && g === 0x16 && b === 0x27) continue
    const origLum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
    if (origLum <= 0.04) continue

    const lumMask = Math.min(1, (origLum - 0.04) / 0.24)
    const k = Math.min(0.16, light.strength * weatherBoost) * lumMask
    const lr = light.r / 255
    const lg = light.g / 255
    const lb = light.b / 255
    const shadowRoll = origLum < 0.35 ? 1 - origLum / 0.35 : 0
    r = Math.min(255, Math.round(r * (1 + k * 0.45 * lr) + 12 * k * lr * shadowRoll))
    g = Math.min(255, Math.round(g * (1 + k * 0.45 * lg) + 12 * k * lg * shadowRoll))
    b = Math.min(255, Math.round(b * (1 + k * 0.45 * lb) + 12 * k * lb * shadowRoll))

    data[p] = r
    data[p + 1] = g
    data[p + 2] = b
  }
}

function createStudioPipelineHook(runtimes: ReadonlyMap<string, StudioActorRuntime>): StudioPipelineHook {
  let cachedView: View3d | undefined
  let cachedWeather = ''
  let cachedKey: number | undefined
  let cachedFill: number | undefined
  let cachedLitView: LitView | undefined

  function getLitView(
    view: View3d,
    weatherName: string,
    overrides?: { key?: number; fill?: number },
  ): LitView {
    if (
      cachedLitView &&
      cachedView === view &&
      cachedWeather === weatherName &&
      cachedKey === overrides?.key &&
      cachedFill === overrides?.fill
    ) {
      return cachedLitView
    }
    const litView: LitView = {
      ...view,
      light: [...(view.light ?? [-0.48, 0.68, 0.56])],
    }
    const hasOverrides = overrides?.key !== undefined || overrides?.fill !== undefined
    if (weatherName === 'Dusk' || weatherName === 'Night' || hasOverrides) {
      applySceneLighting(litView, lightingFromScene(weatherName, litView.light!, overrides))
    }
    cachedView = view
    cachedWeather = weatherName
    cachedKey = overrides?.key
    cachedFill = overrides?.fill
    cachedLitView = litView
    return litView
  }

  return {
    prepareBodyDraw(
      actor: StudioActorRenderInput,
      view: View3d,
      weatherName: string,
      overrides?: {
        key?: number
        fill?: number
        sceneLights?: readonly ScenePointLight[]
        occlusion?: SectorOcclusionIndex
      },
    ): Draw3d {
      const litView = getLitView(view, weatherName, overrides)
      const colors = shadeCastBody(
        actor.posedCloud,
        litView,
        { end: actor.baseCloud.radii.length, sourceColors: actor.baseCloud.colors },
        actor.pose,
      )
      return { ...actor.posedCloud, scale: 1.31, colors, unlit: true }
    },

    renderWardrobe(
      actor: StudioActorRenderInput,
      view: View3d,
      weatherName: string,
      frame: { data: Uint8ClampedArray; depth: Float32Array; owner: Int32Array },
      overrides?: {
        key?: number
        fill?: number
        sceneLights?: readonly ScenePointLight[]
        occlusion?: SectorOcclusionIndex
      },
    ): void {
      const runtime = runtimes.get(actor.id)
      if (!runtime) return
      const litView = getLitView(view, weatherName, overrides)
      const posedCloth = skinCloud(runtime.wardrobe.cloud, actor.pose, runtime.posedWardrobeCloud)
      computePatchNormals(runtime.wardrobe.patches, posedCloth)
      renderWardrobeTriangles(litView, runtime.wardrobe.patches, posedCloth, frame, actor.ownerId, false)
      renderWardrobeTriangles(litView, runtime.wardrobe.patches, posedCloth, frame, actor.ownerId, true)
    },

    finishAndCards(
      actors: readonly StudioActorRenderInput[],
      view: View3d,
      weatherName: string,
      frame: { data: Uint8ClampedArray; depth: Float32Array; owner: Int32Array },
      options: {
        outline: boolean
        key?: number
        fill?: number
        sceneLights?: readonly ScenePointLight[]
        bloomMode?: StudioBloomMode
        occlusion?: SectorOcclusionIndex
        closeUp?: boolean
      },
    ): void {
      const litView = getLitView(view, weatherName, { key: options.key, fill: options.fill })
      const shadowDarkness = weatherName === 'Night' ? 0.22 : 0.36
      for (const actor of actors) {
        drawActorShadow(view, actor.pose, actor.groundY, actor.height, frame, { darkness: shadowDarkness })
      }
      const useLocalLights =
        Boolean(options.sceneLights?.length) &&
        (weatherName === 'Dusk' || weatherName === 'Night')
      const actorLights = new Map<number, ActorLocalLight>()
      const actorRims = new Map(
        actors.map(actor => {
          const runtime = runtimes.get(actor.id)
          const rim = litView.lamps
            ? litView.lamps.contour
            : castRim({ base: runtime?.base ?? 'studio-m' })
          if (useLocalLights && options.sceneLights) {
            const anchor = actor.pose.joints.pelvis ?? actor.pose.joints.head
            if (anchor) {
              const pt = sampleActorPointLight(
                options.sceneLights,
                [anchor[0], actor.groundY, anchor[2]],
                options.occlusion,
              )
              if (pt.strength > 0) {
                actorLights.set(actor.ownerId, pt)
              }
            }
          }
          return [actor.ownerId, rim] as const
        }),
      )
      applyActorLocalLights(frame.data, frame.owner, actorLights, weatherName)
      finishStudioFrame(frame.data, frame.owner, frame.depth, view.width, view.height, {
        outline: options.outline,
        actorRims,
        weather: weatherName as StudioGradeWeather,
        bloomMode: options.bloomMode ?? 'duel',
        sharpness: 0.24,
        grade: true,
      })

      const orderedActors = [...actors].sort((a, b) => cameraDepth(view, b.pose) - cameraDepth(view, a.pose))
      for (const actor of orderedActors) {
        const runtime = runtimes.get(actor.id)
        if (!runtime) continue
        const rim = actorRims.get(actor.ownerId)!
        const cardView: LitView & { rim?: number } = {
          ...litView,
          outline: options.outline ? rim.outline : undefined,
          rim: studioInk(rim.hair),
        }
        const posedCards = transformCardMesh(
          runtime.cards,
          actor.pose.palette,
          runtime.headJointIndex,
          runtime.posedCards,
        )
        drawHairCards(posedCards, cardView, frame, actor.ownerId, studioInk, 'hair')
        if (runtime.lashes && runtime.posedLashes) {
          const posedLashes = transformCardMesh(
            runtime.lashes,
            actor.pose.palette,
            runtime.headJointIndex,
            runtime.posedLashes,
          )
          drawHairCards(posedLashes, cardView, frame, actor.ownerId, studioInk, 'eye')
        }
      }
    },
  }
}

function validateStudioFrame(state: unknown) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw Error('Invalid frame metadata.')
  }
  const profile = (state as { profile?: unknown }).profile
  if (profile !== 'snekprty' && profile !== 'automata') {
    throw Error('Unsupported profile in frame metadata.')
  }
}

async function main() {
  let savedReload: unknown = null
  try {
    const raw = sessionStorage.getItem(RELOAD_STATE_KEY)
    if (raw) {
      savedReload = JSON.parse(raw)
      sessionStorage.removeItem(RELOAD_STATE_KEY)
    }
  } catch {}

  let inspector: ReturnType<typeof setupInspector> | undefined

  const studioActors = STUDIO_CAST?.studio?.actors
  const studioRuntimes = studioActors?.length ? await loadStudioCastRuntimes(studioActors) : undefined
  const studioHook = studioRuntimes ? createStudioPipelineHook(studioRuntimes) : undefined
  const glCastBridge = createStudioGlCastBridge(studioRuntimes ?? new Map())
  const snekprtyGpuAtlas = buildSnekprtyGlAtlas()

  const controller = await initSceneViewer({
    defaultProfile: 'snekprty',
    profiles: {
      snekprty: {
        materials: snekprtyMaterials,
        palette: duelPalette,
        gpuAtlas: snekprtyGpuAtlas,
        shadeActor: shadeStudioActor,
        useStudioHook: true,
      },
      automata: { materials: automataMaterials, palette: resurrect64 },
    },
    hashes: {
      world: WORLD_HASH,
      manifest: MANIFEST_HASH,
      surfaces: SURFACES_HASH,
      lighting: LIGHTING_HASH,
    },
    anatomyHash: ANATOMY_HASH,
    reference: REFERENCE,
    cast: STUDIO_CAST,
    studioHook,
    glCastBridge,
    initialState: defaultInspectorState(),
    onStateChange: next => {
      inspector?.set(next)
    },
  })

  const inspectorRoot = document.getElementById('inspector')
  const pinBtn = document.getElementById('pin-btn') as HTMLButtonElement | null

  if (inspectorRoot) {
    inspector = setupInspector(
      inspectorRoot,
      controller.getSettings(),
      next => controller.applySettings(next),
      {
        hasCast: Boolean(STUDIO_CAST),
        hasWasher: controller.hasWasher,
        hasTour: controller.hasTour,
        onStepTick: () => controller.stepTick(),
        onWasherCycle: () => controller.triggerWashCycle(),
        onPinFeedback: () => {
          ;(document.getElementById('pin-btn') as HTMLButtonElement | null)?.click()
        },
      },
    )
  }

  if (pinBtn) {
    setupFeedback(
      pinBtn,
      controller.canvas,
      controller.captureState,
      state => {
        controller.restoreState(state)
      },
      validateStudioFrame,
    )
  }

  if (savedReload) {
    try {
      controller.restoreState(savedReload)
      inspector?.set(controller.getSettings())
      if ((savedReload as { paused?: unknown })?.paused === false) {
        controller.pause(false)
      }
    } catch {}
  }

  window.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || e.metaKey || e.ctrlKey) return
    const active = document.activeElement
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) {
      return
    }
    if (active instanceof HTMLElement && active.isContentEditable) return
    if (document.querySelector('dialog[open]')) return

    if (e.key === 'p' || e.key === 'P') {
      e.preventDefault()
      controller.pause(!controller.isPaused())
    } else if (e.key === '.') {
      e.preventDefault()
      controller.stepTick()
    } else if (e.key === 'n' || e.key === 'N') {
      if (!pinBtn || pinBtn.disabled) return
      e.preventDefault()
      pinBtn.click()
    }
  })

  window.addEventListener('env:reload', () => {
    try {
      sessionStorage.setItem(RELOAD_STATE_KEY, JSON.stringify(controller.captureState()))
    } catch {}
  })
}

main().catch(error => {
  const status = document.getElementById('status')
  const report = document.getElementById('report')
  if (status) status.textContent = 'Load failed'
  if (report) report.textContent = String(error)
  console.error(error)
})
