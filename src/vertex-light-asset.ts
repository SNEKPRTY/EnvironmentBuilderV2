import { createHash } from 'node:crypto'
import type { WorldBlock } from '@portable-scene/player'
import type { AnatomyPack } from './anatomy/mesh-codec.ts'
import type { CompiledSurfaces } from './surfaces.ts'
import { buildSectorOcclusion } from './render/sector-occlusion.ts'
import { buildEnvGeometry, ENV_VERTEX_FLOATS } from './render/gl/packers.ts'
import { SKY_ASSET, SKY_HEADER_BYTES } from './render/gl/vertex-light.ts'

function digest(world: Uint8Array, surfaces: Uint8Array, anatomy: Uint8Array | null, samples: Uint8Array) {
  return createHash('sha256').update(SKY_ASSET).update(world).update(surfaces)
    .update(anatomy ?? new Uint8Array()).update(samples).digest()
}

/** One byte per packed vertex, shared by both material profiles. */
export function bakeVertexLight(block: WorldBlock, surfaces: CompiledSurfaces, anatomy: AnatomyPack | null) {
  const geometry = buildEnvGeometry(surfaces, anatomy, new Map(), buildSectorOcclusion(block))
  const samples = Buffer.alloc(geometry.vertexCount)
  for (let i = 0; i < samples.length; i++) {
    const visibility = geometry.vertices[i * ENV_VERTEX_FLOATS + 31]
    samples[i] = Math.round(255 * Math.max(0, visibility))
  }
  return samples
}

export function encodeSkyAsset(world: Uint8Array, surfaces: Uint8Array, anatomy: Uint8Array | null, samples: Buffer) {
  return Buffer.concat([digest(world, surfaces, anatomy, samples), samples])
}

export function verifySkyAsset(world: Uint8Array, surfaces: Uint8Array, anatomy: Uint8Array | null, file: Buffer) {
  if (!digest(world, surfaces, anatomy, file.subarray(SKY_HEADER_BYTES)).equals(file.subarray(0, SKY_HEADER_BYTES))) {
    throw Error('Vertex light hash mismatch. Rebuild the block with its matching surfaces and anatomy.')
  }
}
