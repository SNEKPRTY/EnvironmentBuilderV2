import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Block } from '../sectors.ts'
import { compileSurfaces } from '../surfaces.ts'
import { assertAnatomyClean } from './audit.ts'
import { cullCoplanarBuriedFaces } from './cull-coplanar.ts'
import { compileAnatomyFromDir } from './engine.ts'
import type { AnatomyPack } from './mesh-codec.ts'

export const DEFAULT_ANATOMY_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'anatomy')

/** Compile and audit the crafted solid `AnatomyPack` for `block` from an anatomy blueprint directory. */
export function compileAnatomy(block: Block, dir = DEFAULT_ANATOMY_DIR): AnatomyPack {
  const raw = compileAnatomyFromDir(dir, block)
  const culled = cullCoplanarBuriedFaces(raw, compileSurfaces(block))
  assertAnatomyClean(culled, block)
  return culled
}
