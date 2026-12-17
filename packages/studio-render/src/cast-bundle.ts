import type { Cloud } from '@portable-scene/player'
import type { HairCards } from './card-render.ts'
import { restoreFinish, withFinishRole, type Finish } from './textiles.ts'
import type { WardrobePatch } from './wardrobe-raster.ts'

export interface WardrobeBundle {
  cloud: Cloud
  patches: WardrobePatch[]
}

interface EncodedPatchMeta {
  name: string
  finish: Finish
  nu: number
  nv: number
  flip: boolean
  opacity: number
  uvLen: number
  indexLen: number
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

const WARDROBE_MAGIC = 0x57443031 // 'WD01'
const CARDS_MAGIC = 0x48433031 // 'HC01'

function writeFloat32Array(view: DataView, offset: number, src: Float32Array): number {
  for (let i = 0; i < src.length; i++) {
    view.setFloat32(offset, src[i]!, true)
    offset += 4
  }
  return offset
}

function readFloat32Array(view: DataView, offset: number, count: number): { arr: Float32Array; offset: number } {
  const arr = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    arr[i] = view.getFloat32(offset, true)
    offset += 4
  }
  return { arr, offset }
}

function writeUint16Array(view: DataView, offset: number, src: Uint16Array): number {
  for (let i = 0; i < src.length; i++) {
    view.setUint16(offset, src[i]!, true)
    offset += 2
  }
  return offset
}

function readUint16Array(view: DataView, offset: number, count: number): { arr: Uint16Array; offset: number } {
  const arr = new Uint16Array(count)
  for (let i = 0; i < count; i++) {
    arr[i] = view.getUint16(offset, true)
    offset += 2
  }
  return { arr, offset }
}

function writeUint32Array(view: DataView, offset: number, src: Uint32Array): number {
  for (let i = 0; i < src.length; i++) {
    view.setUint32(offset, src[i]!, true)
    offset += 4
  }
  return offset
}

function readUint32Array(view: DataView, offset: number, count: number): { arr: Uint32Array; offset: number } {
  const arr = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    arr[i] = view.getUint32(offset, true)
    offset += 4
  }
  return { arr, offset }
}

/** Encode a wardrobe Cloud + WardrobePatch[] bundle into a portable binary Uint8Array. */
export function encodeWardrobeBundle(bundle: WardrobeBundle): Uint8Array {
  const { cloud, patches } = bundle
  const vertexCount = cloud.radii.length
  if (
    cloud.positions.length !== vertexCount * 3 ||
    cloud.normals.length !== vertexCount * 3 ||
    cloud.colors.length !== vertexCount * 4 ||
    cloud.joints.length !== vertexCount * 4 ||
    cloud.weights.length !== vertexCount * 4 ||
    cloud.regions.length !== vertexCount
  ) {
    throw Error('Invalid wardrobe cloud buffer lengths')
  }

  const meta: EncodedPatchMeta[] = patches.map(patch => ({
    name: patch.name,
    finish: withFinishRole(patch.finish),
    nu: patch.nu,
    nv: patch.nv,
    flip: patch.flip,
    opacity: patch.opacity,
    uvLen: patch.uv.length,
    indexLen: patch.indices.length,
  }))
  const metaBytes = textEncoder.encode(JSON.stringify(meta))

  let patchBinaryBytes = 0
  for (const patch of patches) {
    patchBinaryBytes += (patch.uv.length + patch.indices.length) * 4
  }
  const cloudBytes = vertexCount * 57
  const totalBytes = 16 + metaBytes.byteLength + cloudBytes + patchBinaryBytes
  const out = new Uint8Array(totalBytes)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)

  view.setUint32(0, WARDROBE_MAGIC, false)
  view.setUint32(4, vertexCount, true)
  view.setUint32(8, patches.length, true)
  view.setUint32(12, metaBytes.byteLength, true)

  let offset = 16
  out.set(metaBytes, offset)
  offset += metaBytes.byteLength

  offset = writeFloat32Array(view, offset, cloud.positions)
  offset = writeFloat32Array(view, offset, cloud.normals)
  offset = writeFloat32Array(view, offset, cloud.radii)
  out.set(cloud.colors, offset)
  offset += cloud.colors.length
  offset = writeUint16Array(view, offset, cloud.joints)
  offset = writeFloat32Array(view, offset, cloud.weights)
  out.set(cloud.regions, offset)
  offset += cloud.regions.length

  for (const patch of patches) {
    offset = writeFloat32Array(view, offset, patch.uv)
    offset = writeUint32Array(view, offset, patch.indices)
  }

  return out
}

/** Decode a binary wardrobe bundle back into Cloud + WardrobePatch[] with restored finish roles. */
export function decodeWardrobeBundle(bytes: Uint8Array): WardrobeBundle {
  if (bytes.byteLength < 16) throw Error('Truncated wardrobe bundle')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, false) !== WARDROBE_MAGIC) throw Error('Invalid wardrobe bundle header')

  const vertexCount = view.getUint32(4, true)
  const patchCount = view.getUint32(8, true)
  const metaByteLen = view.getUint32(12, true)
  let offset = 16
  if (offset + metaByteLen > bytes.byteLength) throw Error('Truncated wardrobe metadata')

  const meta = JSON.parse(textDecoder.decode(bytes.subarray(offset, offset + metaByteLen))) as EncodedPatchMeta[]
  if (!Array.isArray(meta) || meta.length !== patchCount) throw Error('Invalid wardrobe patch metadata')
  offset += metaByteLen

  let patchBinaryBytes = 0
  for (const m of meta) {
    if (!Number.isInteger(m.uvLen) || m.uvLen < 0 || !Number.isInteger(m.indexLen) || m.indexLen < 0) {
      throw Error('Invalid wardrobe patch array sizes')
    }
    patchBinaryBytes += (m.uvLen + m.indexLen) * 4
  }
  const expectedRemaining = vertexCount * 57 + patchBinaryBytes
  if (offset + expectedRemaining !== bytes.byteLength) {
    throw Error('Corrupt wardrobe bundle byte length')
  }

  const pos = readFloat32Array(view, offset, vertexCount * 3)
  offset = pos.offset
  const nrm = readFloat32Array(view, offset, vertexCount * 3)
  offset = nrm.offset
  const rad = readFloat32Array(view, offset, vertexCount)
  offset = rad.offset

  const colors = new Uint8Array(vertexCount * 4)
  colors.set(bytes.subarray(offset, offset + vertexCount * 4))
  offset += vertexCount * 4

  const jnt = readUint16Array(view, offset, vertexCount * 4)
  offset = jnt.offset
  const wgt = readFloat32Array(view, offset, vertexCount * 4)
  offset = wgt.offset

  const regions = new Uint8Array(vertexCount)
  regions.set(bytes.subarray(offset, offset + vertexCount))
  offset += vertexCount

  const cloud: Cloud = {
    positions: pos.arr,
    normals: nrm.arr,
    radii: rad.arr,
    colors,
    joints: jnt.arr,
    weights: wgt.arr,
    regions,
  }

  const patches: WardrobePatch[] = new Array(patchCount)
  for (let i = 0; i < patchCount; i++) {
    const m = meta[i]!
    const uvRead = readFloat32Array(view, offset, m.uvLen)
    offset = uvRead.offset
    const idxRead = readUint32Array(view, offset, m.indexLen)
    offset = idxRead.offset
    patches[i] = {
      name: m.name,
      finish: restoreFinish(m.finish),
      uv: uvRead.arr,
      indices: idxRead.arr,
      nu: m.nu,
      nv: m.nv,
      flip: m.flip,
      opacity: m.opacity,
    }
  }

  return { cloud, patches }
}

/** Encode a HairCards mesh and RGBA texture into a portable binary Uint8Array. */
export function encodeCardsBundle(cards: HairCards): Uint8Array {
  const { positions, normals, indices, uv, texture } = cards
  if (positions.length % 3 !== 0) throw Error('Invalid cards positions length')
  const vertexCount = positions.length / 3
  if (normals.length !== vertexCount * 3 || uv.length !== vertexCount * 2) {
    throw Error('Invalid cards attribute buffer lengths')
  }
  const indexCount = indices.length
  const texDataLen = texture.data.length
  const totalBytes = 24 + vertexCount * 32 + indexCount * 2 + texDataLen

  const out = new Uint8Array(totalBytes)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  view.setUint32(0, CARDS_MAGIC, false)
  view.setUint32(4, vertexCount, true)
  view.setUint32(8, indexCount, true)
  view.setUint32(12, texture.width, true)
  view.setUint32(16, texture.height, true)
  view.setUint32(20, texDataLen, true)

  let offset = 24
  offset = writeFloat32Array(view, offset, positions)
  offset = writeFloat32Array(view, offset, normals)
  offset = writeFloat32Array(view, offset, uv)
  offset = writeUint16Array(view, offset, indices)
  out.set(texture.data, offset)

  return out
}

/** Decode a binary cards bundle back into a HairCards mesh and RGBA texture. */
export function decodeCardsBundle(bytes: Uint8Array): HairCards {
  if (bytes.byteLength < 24) throw Error('Truncated cards bundle')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, false) !== CARDS_MAGIC) throw Error('Invalid cards bundle header')

  const vertexCount = view.getUint32(4, true)
  const indexCount = view.getUint32(8, true)
  const width = view.getUint32(12, true)
  const height = view.getUint32(16, true)
  const texDataLen = view.getUint32(20, true)

  const expectedLen = 24 + vertexCount * 32 + indexCount * 2 + texDataLen
  if (bytes.byteLength !== expectedLen) throw Error('Corrupt cards bundle byte length')

  let offset = 24
  const pos = readFloat32Array(view, offset, vertexCount * 3)
  offset = pos.offset
  const nrm = readFloat32Array(view, offset, vertexCount * 3)
  offset = nrm.offset
  const uvRead = readFloat32Array(view, offset, vertexCount * 2)
  offset = uvRead.offset
  const idx = readUint16Array(view, offset, indexCount)
  offset = idx.offset

  const texData = new Uint8Array(texDataLen)
  texData.set(bytes.subarray(offset, offset + texDataLen))

  return {
    positions: pos.arr,
    normals: nrm.arr,
    indices: idx.arr,
    uv: uvRead.arr,
    texture: { width, height, data: texData },
  }
}
