export type VisualProfile = 'snekprty' | 'automata'
export type ResolutionPreset = 'auto' | 'pixel128' | 'kof288'

export function resolveResolution(
  preset: ResolutionPreset,
  eye: readonly number[],
  target: readonly number[],
): { width: number; height: number; tier: 'pixel128' | 'kof288' } {
  if (preset === 'pixel128') return { width: 228, height: 128, tier: 'pixel128' }
  if (preset === 'kof288') return { width: 512, height: 288, tier: 'kof288' }
  const dist = Math.hypot(target[0]! - eye[0]!, target[1]! - eye[1]!, target[2]! - eye[2]!)
  return dist < 3.8
    ? { width: 228, height: 128, tier: 'pixel128' }
    : { width: 512, height: 288, tier: 'kof288' }
}

const cachedTables = new WeakMap<readonly number[], Uint32Array>()

function tableFor(palette: readonly number[]) {
  let table = cachedTables.get(palette)
  if (!table) {
    table = new Uint32Array(32768)
    cachedTables.set(palette, table)
  }
  return table
}

function nearest(color: number, palette: readonly number[], table: Uint32Array, slot: number) {
  const cr = color >> 16, cg = (color >> 8) & 255, cb = color & 255
  let best = Infinity
  let out = 0
  for (let i = 0; i < palette.length; i++) {
    const entry = palette[i]!
    const dr = cr - (entry >> 16)
    const dg = cg - ((entry >> 8) & 255)
    const db = cb - (entry & 255)
    const err = 2 * dr * dr + 3 * dg * dg + db * db
    if (err < best) {
      best = err
      out = entry
    }
  }
  table[slot] = color + 1
  table[slot + 1] = out
  return out
}

export function quantizePalette(data: Uint8ClampedArray, palette: readonly number[]) {
  if (!palette.length) return
  const table = tableFor(palette)
  for (let p = 0; p < data.length; p += 4) {
    const original = (data[p]! << 16) | (data[p + 1]! << 8) | data[p + 2]!
    const slot = (Math.imul(original, 0x9e3779b1) >>> 18) * 2
    const color = table[slot] === original + 1 ? table[slot + 1]! : nearest(original, palette, table, slot)
    if (color !== original) {
      data[p] = color >> 16
      data[p + 1] = (color >> 8) & 255
      data[p + 2] = color & 255
    }
  }
}

/** Selective depth-discontinuity ink edge + palette snap on native pixel grid. */
export function finishFrame(
  data: Uint8ClampedArray,
  depth: Float32Array,
  width: number,
  height: number,
  palette: readonly number[],
  options: { outline?: boolean; outlineColor?: number } = {},
) {
  if (options.outline) {
    const ink = options.outlineColor ?? 0x222323
    const ir = (ink >> 16) & 255, ig = (ink >> 8) & 255, ib = ink & 255
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x
        const z = depth[i]!
        if (!Number.isFinite(z)) continue
        const far = z + Math.max(0.20, z * 0.14)
        if (depth[i - 1]! > far || depth[i + 1]! > far || depth[i - width]! > far || depth[i + width]! > far) {
          const p = i * 4
          data[p] = Math.round(data[p]! * 0.35 + ir * 0.65)
          data[p + 1] = Math.round(data[p + 1]! * 0.35 + ig * 0.65)
          data[p + 2] = Math.round(data[p + 2]! * 0.35 + ib * 0.65)
        }
      }
    }
  }
  quantizePalette(data, palette)
}
