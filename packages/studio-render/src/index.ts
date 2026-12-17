export {
  Z_NEAR,
  type CameraBasis,
  type ClipVert,
  buildCameraBasis,
  projectPoint,
  projectPoints,
  clipTriangleNear,
} from './projection.ts'

export {
  DUEL_RAMPS,
  duelPalette,
  nearestInk,
  studioInk,
} from './palette.ts'

export {
  lightRanges,
  type Lighting,
  lights,
  channels,
  validateLighting,
  matches,
  type SkinMaterialMeta,
  type LitView,
  eyeInk,
  skinKind,
  lightingFromScene,
  applyLighting,
  applySceneLighting,
  applyStudioLighting,
  prepareLamps,
} from './lighting.ts'

export {
  type SkinInkMaterial,
  type CastRim,
  studioLight,
  prepareSkinInk,
  castRim,
  shadeCastBody,
} from './skin-ink.ts'

export { fabricAtlas } from './fabric-atlas.ts'

export {
  materials,
  type MaterialId,
  hardwareIds,
  patternIds,
  patchIds,
  conditionIds,
  maskIds,
  type MaskId,
  type SurfaceMasks,
  type FinishRole,
  type Finish,
  fabricSample,
  isHardware,
  hardwareFinish,
  stitchFinish,
  patchFinish,
  withFinishRole,
  restoreFinish,
  shade,
} from './textiles.ts'

export {
  type WardrobePatch,
  type RasterFrame,
  computePatchNormals,
  renderWardrobeTriangles,
} from './wardrobe-raster.ts'

export {
  type HairCards,
  type CardSurface,
  transformCardMesh,
  drawHairCards,
} from './card-render.ts'

export {
  type ShadowSurface,
  drawActorShadow,
} from './shadow.ts'

export {
  type StudioBloomMode,
  type StudioGradeWeather,
  type StudioActorRim,
  type FinishStudioFrameOptions,
  finishStudioFrame,
  finishStudio,
} from './finish.ts'

export {
  type WardrobeBundle,
  encodeWardrobeBundle,
  decodeWardrobeBundle,
  encodeCardsBundle,
  decodeCardsBundle,
} from './cast-bundle.ts'

export {
  type StudioGlActorRuntime,
  createStudioGlCastBridge,
} from './gl-cast.ts'
