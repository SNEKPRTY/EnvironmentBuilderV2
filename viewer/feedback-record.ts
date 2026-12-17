export type Kind = 'good' | 'bad' | 'note'
export type Pin = { x: number; y: number } | null
export type State = Record<string, unknown>
export type ValidateFrame = (state: unknown) => void

export interface Review {
  version: 1
  id: string
  created: string
  kind: Kind
  text: string
  pin: Pin
  png: string
  state: State
}

const pngPrefix = 'data:image/png;base64,'
const object = (x: unknown): x is State => !!x && typeof x === 'object' && !Array.isArray(x)
const unit = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1
export const pixel = (v: number, n: number) => Math.max(0, Math.min(n - 1, Math.floor(v * n)))

export function pinSubject(state: State) {
  const sector = typeof state.sector === 'string' ? state.sector : 'scene'
  const profile = typeof state.profile === 'string' ? state.profile : ''
  const tier = typeof state.tier === 'string' ? state.tier : ''
  return [sector, profile, tier].filter(Boolean).join(' · ')
}

export function pinBounds(pin: Pin, width: number, height: number) {
  if (!pin) return { left: 0, top: 0, right: width, bottom: height }
  const x = pixel(pin.x, width), y = pixel(pin.y, height)
  return { left: Math.max(0, x - 16), top: Math.max(0, y - 16), right: Math.min(width, x + 17), bottom: Math.min(height, y + 17) }
}

export function imageSize(png: string) {
  if (!png.startsWith(pngPrefix)) throw Error('Expected a PNG capture.')
  const head = atob(png.slice(pngPrefix.length, pngPrefix.length + 32))
  if (head.length !== 24 || !head.startsWith('\x89PNG\r\n\x1a\n\0\0\0\rIHDR')) {
    throw Error('Invalid PNG header.')
  }
  const bytes = new DataView(Uint8Array.from(head, c => c.charCodeAt(0)).buffer)
  const width = bytes.getUint32(16), height = bytes.getUint32(20)
  if (!width || !height || width > 512 || height > 288) throw Error('Unsupported PNG dimensions.')
  return { width, height }
}

export function readReview(value: unknown, validate?: ValidateFrame): Review {
  if (!object(value) || value.version !== 1) throw Error('Expected an EnvironmentBuilder frame note.')
  const { id, created, kind, text, pin, png, state } = value
  if (
    typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
    typeof created !== 'string' || !Number.isFinite(Date.parse(created)) || new Date(created).toISOString() !== created ||
    !(kind === 'good' || kind === 'bad' || kind === 'note') || typeof text !== 'string' || text.length > 2000 ||
    !(pin === null || (object(pin) && unit(pin.x) && unit(pin.y))) || typeof png !== 'string' ||
    !object(state) || typeof state.sector !== 'string' ||
    typeof state.tick !== 'number' || !Number.isSafeInteger(state.tick) || state.tick < 0
  ) {
    throw Error('Invalid note, pin or frame data.')
  }
  const { width, height } = imageSize(png)
  const data = png.slice(pngPrefix.length)
  if (data.length > 2 ** 20 || data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    throw Error('Incomplete or invalid PNG capture.')
  }
  const binary = atob(data)
  let pos = 33, hasPixels = false
  while (pos < binary.length - 12) {
    const tag = binary.slice(pos + 4, pos + 8)
    if (['acTL', 'fcTL', 'fdAT', 'IEND', 'IHDR'].includes(tag)) throw Error('Expected a single frozen PNG.')
    if (tag === 'IDAT') hasPixels = true
    let length = 0
    for (let i = 0; i < 4; i++) length = length * 256 + binary.charCodeAt(pos + i)
    pos += 12 + length
  }
  if (!hasPixels || binary.slice(pos) !== '\0\0\0\0IEND\xaeB\x60\x82') throw Error('Incomplete PNG capture.')
  if (('width' in state && state.width !== width) || ('height' in state && state.height !== height)) {
    throw Error('The screenshot size does not match the frame.')
  }
  validate?.(state)
  return { version: 1, id, created, kind, text, pin: pin && { x: Number(pin.x), y: Number(pin.y) }, png, state }
}

export function readList(value: unknown, validate?: ValidateFrame): Review[] {
  const rows = object(value) && value.version === 1 && Array.isArray(value.reviews)
    ? value.reviews
    : Array.isArray(value) ? value : [value]
  return rows.map(row => readReview(row, validate))
}

function sameFields(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameFields(v, b[i]))
  return object(a) && object(b) && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => Object.hasOwn(b, key) && sameFields(a[key], b[key]))
}

export function sameFrame(a: State, b: State) {
  for (const key of [
    'sector', 'tick', 'profile', 'resolution', 'weather', 'renderMode', 'outline', 'bloomMode',
    'textureScale', 'reliefStrength', 'rgbSigns', 'spillEnabled', 'cutawayLayer',
    'hideCeilings', 'castMode', 'opened', 'width', 'height',
  ]) {
    if (a[key] !== b[key]) return false
  }
  return sameFields(a.camera, b.camera) && sameFields(a.sunOverride, b.sunOverride) && sameFields(a.snapshot, b.snapshot)
}
