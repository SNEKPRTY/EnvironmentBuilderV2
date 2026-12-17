import type { Cloud } from '@portable-scene/player'
import { castRim, shadeCastBody, studioLight } from '../../packages/studio-render/src/skin-ink.ts'

export { castRim, shadeCastBody, studioLight }

/** Private SNEKPRTY banded lighting for Studio Cast actors (delegated to studio-render). */
export function shadeStudioActor(cloud: Cloud, light: readonly number[]): Uint8Array {
  return studioLight(cloud, light)
}
