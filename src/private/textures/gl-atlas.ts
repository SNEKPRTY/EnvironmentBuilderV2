import type { GlSurfaceAtlasData } from '../../render/gl/types.ts'
import {
  CROP_SCALE,
  MAT_TUNING,
  NOMINAL_MM,
  SIZE,
  SNEKPRTY_BASE_ROUGHNESS,
  getSignPyramid,
  getSurfacePyramid,
  type SignAtlasKey,
  type SurfaceMaterialKey,
} from './materials.ts'

const LAYER_KEYS: readonly SurfaceMaterialKey[] = [
  'brick',
  'concrete',
  'asphalt',
  'stucco',
  'tile',
  'wood',
  'timber',
  'plaster',
  'steel',
  'shutter',
  'canvas',
  'glass',
]

const SIGN_KEYS: readonly SignAtlasKey[] = [
  'sign-grocery',
  'sign-laundry',
  'sign-shops',
  'sign-posters',
]

let cachedGlAtlas: GlSurfaceAtlasData | undefined

/**
 * Decode and package the private ImageGen surface & sign pyramids into WebGL2-ready arrays
 * ordered identically to `FINISH_TO_ID[0..11]` and the renderer's sign layer indices.
 */
export function buildSnekprtyGlAtlas(): GlSurfaceAtlasData {
  if (cachedGlAtlas) return cachedGlAtlas
  const layers = LAYER_KEYS.map(key => {
    const pyr = getSurfacePyramid(key)
    return {
      key,
      rgb: pyr.rgb[0]!,
      meanRgb: pyr.meanRgb,
      meanLum: pyr.meanLum,
      nominalMm: NOMINAL_MM[key],
      tuning: { ...MAT_TUNING[key] },
      roughnessBase: SNEKPRTY_BASE_ROUGHNESS[key],
    }
  })
  const signs = SIGN_KEYS.map(key => {
    const pyr = getSignPyramid(key)
    return {
      key,
      width: pyr.width,
      height: pyr.height,
      rgb: pyr.levels[0]!,
    }
  })
  cachedGlAtlas = {
    size: SIZE,
    cropScale: CROP_SCALE,
    layers,
    signs,
  }
  return cachedGlAtlas
}
