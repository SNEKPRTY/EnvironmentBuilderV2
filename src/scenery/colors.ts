import type { Sector } from '../sectors.ts'

// Selected colours from Kerrie Lake's Resurrect 64.
export const c = {
  ink: 0x2e222f, steel: 0x3e3546, slate: 0x625565, rust: 0x966c6c, sand: 0xab947a, plum: 0x694f62,
  grey: 0x7f708a, silver: 0x9babb2, chalk: 0xc7dcd0, white: 0xffffff,
  wine: 0x6e2727, garnet: 0xb33831, red: 0xea4f36, orange: 0xf57d4a, lemon: 0xf9c22b, amber: 0xfbb954,
  brick: 0x9e4539, clay: 0xcd683d, copper: 0xe6904e, butter: 0xfbff86,
  pine: 0x165a4c, leaf: 0x239063, lime: 0x91db69, iron: 0x313638, dark: 0x374e4a, moss: 0x547e64,
  lake: 0x0b5e65, teal: 0x0b8a8f, mint: 0x30e1b9, sea: 0x8ff8e2,
  blue: 0x323353, dusk: 0x484a77, cobalt: 0x4d65b4, water: 0x4d9be6, sky: 0x8fd3ff,
  rose: 0xa24b6f, pink: 0xed8099, cream: 0xfdcbb0,
}

export function extents(s: Sector) {
  const xs = s.loop.map(p => p[0]), zs = s.loop.map(p => p[1])
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)]
}
