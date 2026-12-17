/**
 * Browser-safe binary codec and shared data contract for crafted solid anatomy meshes.
 * Format `'AN01'` omits authoring-only `parts` records to keep runtime payloads lean.
 */

export type SolidFinish =
  | 'brick'
  | 'concrete'
  | 'asphalt'
  | 'stucco'
  | 'tile'
  | 'wood'
  | 'timber'
  | 'plaster'
  | 'steel'
  | 'shutter'
  | 'canvas'
  | 'glass'
  | 'fabric'
  | 'chrome'
  | 'brass'
  | 'iron'
  | 'copper'
  | 'rubber'
  | 'enamel'
  | 'emissive'

export interface SignLabelSpec {
  text: string
  fg: number
}

export interface AnatomyMeshGroup {
  id: string
  sector: string
  layer: number
  role: 'outside' | 'inside'
  finish: SolidFinish
  tint: number
  opacity: number
  emissive: number
  pieceId?: string
  label?: SignLabelSpec
  vertOffset: number
  vertCount: number
  triOffset: number
  triCount: number
}

export interface AnatomyPartRecord {
  name: string
  assembly: string
  sector: string
  pieceId?: string
  bounds: [number, number, number, number, number, number]
  contact?: 'ground' | 'wall' | 'ceiling' | 'support' | 'opening' | 'rail' | 'rotor'
  expectedY?: number
  expectedZ?: number
}

export interface AnatomyPack {
  version: 1
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  partIds: Uint16Array
  indices: Uint32Array
  groups: AnatomyMeshGroup[]
  replacedAssemblyIds: string[]
  parts: AnatomyPartRecord[]
}

const MAGIC_AN01 = 0x414e3031
const HEADER_BYTES = 20

const IS_LITTLE_ENDIAN = (() => {
  const probe = new Uint32Array([0x01020304])
  return new Uint8Array(probe.buffer)[0] === 0x04
})()

const VALID_FINISHES: ReadonlySet<SolidFinish> = new Set([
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
  'fabric',
  'chrome',
  'brass',
  'iron',
  'copper',
  'rubber',
  'enamel',
  'emissive',
])

const align4 = (n: number) => (n + 3) & ~3

interface EncodedMetadata {
  groups: AnatomyMeshGroup[]
  replacedAssemblyIds: string[]
}

function validatePackForEncode(pack: AnatomyPack): { vertCount: number; indexCount: number } {
  if (pack.version !== 1) {
    throw new Error(`Unsupported AnatomyPack version: ${String(pack.version)}`)
  }
  if (pack.positions.length % 3 !== 0) {
    throw new Error(`positions length ${pack.positions.length} must be a multiple of 3`)
  }
  const vertCount = pack.positions.length / 3
  if (pack.normals.length !== vertCount * 3) {
    throw new Error(`normals length ${pack.normals.length} does not match ${vertCount * 3}`)
  }
  if (pack.uvs.length !== vertCount * 2) {
    throw new Error(`uvs length ${pack.uvs.length} does not match ${vertCount * 2}`)
  }
  if (pack.partIds.length !== vertCount) {
    throw new Error(`partIds length ${pack.partIds.length} does not match ${vertCount}`)
  }
  if (pack.indices.length % 3 !== 0) {
    throw new Error(`indices length ${pack.indices.length} must be a multiple of 3`)
  }
  const indexCount = pack.indices.length
  const triCount = indexCount / 3
  for (let i = 0; i < indexCount; i++) {
    if (pack.indices[i]! >= vertCount) {
      throw new Error(`Index ${pack.indices[i]!} at ${i} exceeds vertex count ${vertCount}`)
    }
  }
  for (const g of pack.groups) {
    validateGroup(g, vertCount, triCount)
  }
  return { vertCount, indexCount }
}

function validateGroup(g: unknown, totalVerts: number, totalTris: number): asserts g is AnatomyMeshGroup {
  if (typeof g !== 'object' || g === null) throw new Error('Invalid AnatomyMeshGroup entry')
  const rec = g as Record<string, unknown>
  if (typeof rec.id !== 'string' || typeof rec.sector !== 'string') {
    throw new Error('AnatomyMeshGroup id and sector must be strings')
  }
  if (typeof rec.layer !== 'number' || !Number.isFinite(rec.layer)) {
    throw new Error(`AnatomyMeshGroup ${rec.id} has invalid layer`)
  }
  if (rec.role !== 'outside' && rec.role !== 'inside') {
    throw new Error(`AnatomyMeshGroup ${rec.id} has invalid role ${String(rec.role)}`)
  }
  if (typeof rec.finish !== 'string' || !VALID_FINISHES.has(rec.finish as SolidFinish)) {
    throw new Error(`AnatomyMeshGroup ${rec.id} has invalid finish ${String(rec.finish)}`)
  }
  for (const field of ['tint', 'opacity', 'emissive'] as const) {
    if (typeof rec[field] !== 'number' || !Number.isFinite(rec[field])) {
      throw new Error(`AnatomyMeshGroup ${rec.id} has invalid ${field}`)
    }
  }
  if (rec.pieceId !== undefined && typeof rec.pieceId !== 'string') {
    throw new Error(`AnatomyMeshGroup ${rec.id} has invalid pieceId`)
  }
  if (rec.label !== undefined) {
    if (typeof rec.label !== 'object' || rec.label === null) {
      throw new Error(`AnatomyMeshGroup ${rec.id} has invalid label`)
    }
    const lbl = rec.label as Record<string, unknown>
    if (typeof lbl.text !== 'string' || typeof lbl.fg !== 'number' || !Number.isFinite(lbl.fg)) {
      throw new Error(`AnatomyMeshGroup ${rec.id} has invalid label fields`)
    }
  }
  for (const field of ['vertOffset', 'vertCount', 'triOffset', 'triCount'] as const) {
    const val = rec[field]
    if (typeof val !== 'number' || !Number.isInteger(val) || val < 0) {
      throw new Error(`AnatomyMeshGroup ${rec.id} has invalid ${field}`)
    }
  }
  const vo = rec.vertOffset as number
  const vc = rec.vertCount as number
  const to = rec.triOffset as number
  const tc = rec.triCount as number
  if (vo + vc > totalVerts) {
    throw new Error(`AnatomyMeshGroup ${rec.id} vertex range [${vo}, ${vo + vc}) exceeds ${totalVerts}`)
  }
  if (to + tc > totalTris) {
    throw new Error(`AnatomyMeshGroup ${rec.id} triangle range [${to}, ${to + tc}) exceeds ${totalTris}`)
  }
}

function writeFloat32LE(dst: Uint8Array, byteOffset: number, src: Float32Array): void {
  if (IS_LITTLE_ENDIAN) {
    dst.set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength), byteOffset)
    return
  }
  const view = new DataView(dst.buffer, dst.byteOffset + byteOffset, src.byteLength)
  for (let i = 0; i < src.length; i++) view.setFloat32(i * 4, src[i]!, true)
}

function writeUint16LE(dst: Uint8Array, byteOffset: number, src: Uint16Array): void {
  if (IS_LITTLE_ENDIAN) {
    dst.set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength), byteOffset)
    return
  }
  const view = new DataView(dst.buffer, dst.byteOffset + byteOffset, src.byteLength)
  for (let i = 0; i < src.length; i++) view.setUint16(i * 2, src[i]!, true)
}

function writeUint32LE(dst: Uint8Array, byteOffset: number, src: Uint32Array): void {
  if (IS_LITTLE_ENDIAN) {
    dst.set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength), byteOffset)
    return
  }
  const view = new DataView(dst.buffer, dst.byteOffset + byteOffset, src.byteLength)
  for (let i = 0; i < src.length; i++) view.setUint32(i * 4, src[i]!, true)
}

function readFloat32LE(src: Uint8Array, byteOffset: number, count: number): Float32Array {
  const out = new Float32Array(count)
  if (IS_LITTLE_ENDIAN) {
    const absOffset = src.byteOffset + byteOffset
    if ((absOffset & 3) === 0) {
      out.set(new Float32Array(src.buffer, absOffset, count))
    } else {
      new Uint8Array(out.buffer).set(src.subarray(byteOffset, byteOffset + count * 4))
    }
    return out
  }
  const view = new DataView(src.buffer, src.byteOffset + byteOffset, count * 4)
  for (let i = 0; i < count; i++) out[i] = view.getFloat32(i * 4, true)
  return out
}

function readUint16LE(src: Uint8Array, byteOffset: number, count: number): Uint16Array {
  const out = new Uint16Array(count)
  if (IS_LITTLE_ENDIAN) {
    const absOffset = src.byteOffset + byteOffset
    if ((absOffset & 1) === 0) {
      out.set(new Uint16Array(src.buffer, absOffset, count))
    } else {
      new Uint8Array(out.buffer).set(src.subarray(byteOffset, byteOffset + count * 2))
    }
    return out
  }
  const view = new DataView(src.buffer, src.byteOffset + byteOffset, count * 2)
  for (let i = 0; i < count; i++) out[i] = view.getUint16(i * 2, true)
  return out
}

function readUint32LE(src: Uint8Array, byteOffset: number, count: number): Uint32Array {
  const out = new Uint32Array(count)
  if (IS_LITTLE_ENDIAN) {
    const absOffset = src.byteOffset + byteOffset
    if ((absOffset & 3) === 0) {
      out.set(new Uint32Array(src.buffer, absOffset, count))
    } else {
      new Uint8Array(out.buffer).set(src.subarray(byteOffset, byteOffset + count * 4))
    }
    return out
  }
  const view = new DataView(src.buffer, src.byteOffset + byteOffset, count * 4)
  for (let i = 0; i < count; i++) out[i] = view.getUint32(i * 4, true)
  return out
}

/** Encode an AnatomyPack into a 4-byte-aligned `'AN01'` binary buffer (omitting authoring `parts`). */
export function encodeAnatomyPack(pack: AnatomyPack): Uint8Array {
  const { vertCount, indexCount } = validatePackForEncode(pack)

  const metadata: EncodedMetadata = {
    groups: pack.groups.map(g => ({
      id: g.id,
      sector: g.sector,
      layer: g.layer,
      role: g.role,
      finish: g.finish,
      tint: g.tint,
      opacity: g.opacity,
      emissive: g.emissive,
      ...(g.pieceId !== undefined ? { pieceId: g.pieceId } : {}),
      ...(g.label !== undefined ? { label: { text: g.label.text, fg: g.label.fg } } : {}),
      vertOffset: g.vertOffset,
      vertCount: g.vertCount,
      triOffset: g.triOffset,
      triCount: g.triCount,
    })),
    replacedAssemblyIds: [...pack.replacedAssemblyIds],
  }
  const metaBytes = new TextEncoder().encode(JSON.stringify(metadata))
  const metaPadded = align4(metaBytes.byteLength)

  const posBytes = vertCount * 3 * 4
  const normBytes = vertCount * 3 * 4
  const uvBytes = vertCount * 2 * 4
  const partIdPadded = align4(vertCount * 2)
  const idxBytes = indexCount * 4

  const totalBytes = HEADER_BYTES + metaPadded + posBytes + normBytes + uvBytes + partIdPadded + idxBytes
  const out = new Uint8Array(totalBytes)
  const view = new DataView(out.buffer)

  view.setUint32(0, MAGIC_AN01, false)
  view.setUint32(4, 1, true)
  view.setUint32(8, vertCount, true)
  view.setUint32(12, indexCount, true)
  view.setUint32(16, metaBytes.byteLength, true)

  let offset = HEADER_BYTES
  out.set(metaBytes, offset)
  offset += metaPadded

  writeFloat32LE(out, offset, pack.positions)
  offset += posBytes

  writeFloat32LE(out, offset, pack.normals)
  offset += normBytes

  writeFloat32LE(out, offset, pack.uvs)
  offset += uvBytes

  writeUint16LE(out, offset, pack.partIds)
  offset += partIdPadded

  writeUint32LE(out, offset, pack.indices)
  return out
}

/** Decode and validate a `'AN01'` binary buffer into an `AnatomyPack` (with `parts: []`). */
export function decodeAnatomyPack(bytes: Uint8Array): AnatomyPack {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('Expected Uint8Array input for decodeAnatomyPack')
  }
  if (bytes.byteLength < HEADER_BYTES) {
    throw new Error(`Truncated AN01 buffer: ${bytes.byteLength} bytes < ${HEADER_BYTES}`)
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0, false)
  if (magic !== MAGIC_AN01) {
    throw new Error(`Invalid AN01 magic header: 0x${magic.toString(16).padStart(8, '0')}`)
  }
  const version = view.getUint32(4, true)
  if (version !== 1) {
    throw new Error(`Unsupported AN01 version: ${version}`)
  }
  const vertCount = view.getUint32(8, true)
  const indexCount = view.getUint32(12, true)
  const metaByteLength = view.getUint32(16, true)

  if (indexCount % 3 !== 0) {
    throw new Error(`Invalid AN01 index count ${indexCount}: must be divisible by 3`)
  }
  if (metaByteLength > bytes.byteLength - HEADER_BYTES) {
    throw new Error(`Invalid AN01 metadata length ${metaByteLength}`)
  }

  const metaPadded = align4(metaByteLength)
  const posBytes = vertCount * 12
  const normBytes = vertCount * 12
  const uvBytes = vertCount * 8
  const partIdPadded = align4(vertCount * 2)
  const idxBytes = indexCount * 4
  const expectedLength = HEADER_BYTES + metaPadded + posBytes + normBytes + uvBytes + partIdPadded + idxBytes

  if (!Number.isSafeInteger(expectedLength) || bytes.byteLength !== expectedLength) {
    throw new Error(`AN01 byte length mismatch: got ${bytes.byteLength}, expected ${expectedLength}`)
  }

  let offset = HEADER_BYTES
  let parsedMeta: unknown
  try {
    const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset, offset + metaByteLength))
    parsedMeta = JSON.parse(json)
  } catch (err) {
    throw new Error(`Corrupt AN01 metadata JSON: ${err instanceof Error ? err.message : String(err)}`)
  }
  offset += metaPadded

  if (typeof parsedMeta !== 'object' || parsedMeta === null) {
    throw new Error('AN01 metadata must be an object')
  }
  const metaObj = parsedMeta as Record<string, unknown>
  if (!Array.isArray(metaObj.groups) || !Array.isArray(metaObj.replacedAssemblyIds)) {
    throw new Error('AN01 metadata must contain groups and replacedAssemblyIds arrays')
  }
  const triCount = indexCount / 3
  for (const g of metaObj.groups) {
    validateGroup(g, vertCount, triCount)
  }
  for (const id of metaObj.replacedAssemblyIds) {
    if (typeof id !== 'string') {
      throw new Error('AN01 replacedAssemblyIds must contain only strings')
    }
  }

  const positions = readFloat32LE(bytes, offset, vertCount * 3)
  offset += posBytes

  const normals = readFloat32LE(bytes, offset, vertCount * 3)
  offset += normBytes

  const uvs = readFloat32LE(bytes, offset, vertCount * 2)
  offset += uvBytes

  const partIds = readUint16LE(bytes, offset, vertCount)
  offset += partIdPadded

  const indices = readUint32LE(bytes, offset, indexCount)
  for (let i = 0; i < indexCount; i++) {
    if (indices[i]! >= vertCount) {
      throw new Error(`AN01 index ${indices[i]!} at ${i} out of bounds for ${vertCount} vertices`)
    }
  }

  return {
    version: 1,
    positions,
    normals,
    uvs,
    partIds,
    indices,
    groups: metaObj.groups as AnatomyMeshGroup[],
    replacedAssemblyIds: metaObj.replacedAssemblyIds as string[],
    parts: [],
  }
}
