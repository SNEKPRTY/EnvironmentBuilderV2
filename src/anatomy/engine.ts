import { usesOrchard, sectorLayer } from '../scene.ts'
import { sectorAssemblyIds } from '../surfaces.ts'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Block, Bounds, Piece, Point, Portal, Sector } from '../sectors.ts'
import { assertAnatomyClean } from './audit.ts'
import { AnatomyBuilder, segmentsFor, type PartMeta, type StyleSpec, type Vec3 } from './kit.ts'
import type { AnatomyPack, AnatomyPartRecord, SignLabelSpec, SolidFinish } from './mesh-codec.ts'

// ---------------------------------------------------------------------------
// Public schema & context types
// ---------------------------------------------------------------------------

export type ExprNum = number | string
export type ExprColor = number | string
export type ExprBool = boolean | number | string

export type Scope = Record<string, unknown>

export interface AnatomyManifest {
  version: 1
  replacedAssemblyPatterns: string[]
  palette: Record<string, string | number>
  catalogs: string[]
  prefabs?: string | string[]
}

export interface PrefabDef {
  params?: Record<string, unknown>
  body: BlueprintNode[]
}

export type PrefabMap = Record<string, PrefabDef>

export interface PrefabFile {
  version?: 1
  prefabs: PrefabMap
}

export interface BlueprintLabelSpec {
  text: string
  fg: ExprColor
}

export interface BlueprintStyleSpec {
  id?: string
  sector?: string
  layer?: ExprNum
  role?: 'outside' | 'inside' | string
  finish?: SolidFinish | string
  tint?: ExprColor
  opacity?: ExprNum
  emissive?: ExprNum
  pieceId?: string
  label?: BlueprintLabelSpec
}

export interface BlueprintPartMetaInput {
  name?: string
  assembly?: string
  sector?: string
  pieceId?: string
  contact?: AnatomyPartRecord['contact'] | string
  expectedY?: ExprNum
  expectedZ?: ExprNum
}

export interface GroupSpec {
  op?: 'group'
  id: string
  sector: string
  layer: ExprNum
  role?: 'outside' | 'inside' | string
  assembly?: string
  pieceId?: string
  finish?: SolidFinish | string
  tint?: ExprColor
  opacity?: ExprNum
  emissive?: ExprNum
  label?: BlueprintLabelSpec
  when?: ExprBool
  body: BlueprintNode[]
}

export interface LetNode {
  op: 'let'
  vars: Record<string, unknown>
  body?: BlueprintNode[]
}

export interface IfNode {
  op: 'if'
  test: ExprBool
  then: BlueprintNode[]
  else?: BlueprintNode[]
}

export interface RepeatNode {
  op: 'repeat'
  var: string
  from?: ExprNum
  to?: ExprNum
  toInclusive?: ExprNum
  count?: ExprNum
  step?: ExprNum
  indexAs?: string
  body: BlueprintNode[]
}

export interface ForEachNode {
  op: 'forEach'
  in: string | unknown[]
  as: string
  where?: ExprBool
  indexAs?: string
  body: BlueprintNode[]
}

export interface UseNode {
  op: 'use'
  prefab: string
  with?: Record<string, unknown>
}

export interface PrimitiveStyleFields extends BlueprintPartMetaInput {
  style?: BlueprintStyleSpec
  groupId?: string
  finish?: SolidFinish | string
  tint?: ExprColor
  opacity?: ExprNum
  emissive?: ExprNum
  role?: 'outside' | 'inside' | string
  layer?: ExprNum
  label?: BlueprintLabelSpec
  record?: BlueprintPartMetaInput
  when?: ExprBool
}

export interface BoxNode extends PrimitiveStyleFields {
  op: 'box'
  bounds?: readonly ExprNum[] | string
  x0?: ExprNum
  y0?: ExprNum
  z0?: ExprNum
  x1?: ExprNum
  y1?: ExprNum
  z1?: ExprNum
}

export interface BeveledBoxNode extends PrimitiveStyleFields {
  op: 'beveledBox'
  bounds?: readonly ExprNum[] | string
  x0?: ExprNum
  y0?: ExprNum
  z0?: ExprNum
  x1?: ExprNum
  y1?: ExprNum
  z1?: ExprNum
  bevel: ExprNum
}

export interface FrameNode extends PrimitiveStyleFields {
  op: 'frame'
  bounds?: readonly ExprNum[] | string
  x0?: ExprNum
  y0?: ExprNum
  x1?: ExprNum
  y1?: ExprNum
  z0?: ExprNum
  z1?: ExprNum
  thickness: ExprNum
}

export interface PanelWithHoleNode extends PrimitiveStyleFields {
  op: 'panelWithHole'
  bounds?: readonly ExprNum[] | string
  x0?: ExprNum
  y0?: ExprNum
  x1?: ExprNum
  y1?: ExprNum
  zFront?: ExprNum
  zBack?: ExprNum
  z0?: ExprNum
  z1?: ExprNum
  hole: readonly ExprNum[] | string
}

export interface LatheNode extends PrimitiveStyleFields {
  op: 'lathe'
  origin: readonly ExprNum[] | string
  axis: 'x' | 'y' | 'z' | string
  profile: readonly (readonly ExprNum[] | { t?: ExprNum; d?: ExprNum; r: ExprNum })[] | string
  segments?: ExprNum
  capStart?: ExprBool
  capEnd?: ExprBool
  smooth?: ExprBool
}

export interface RingNode extends PrimitiveStyleFields {
  op: 'ring'
  origin: readonly ExprNum[] | string
  axis: 'x' | 'y' | 'z' | string
  rInner: ExprNum
  rOuter: ExprNum
  depth: ExprNum
  segments?: ExprNum
}

export interface TubeNode extends PrimitiveStyleFields {
  op: 'tube'
  points: readonly (readonly ExprNum[])[] | string
  radius: ExprNum
  segments?: ExprNum
  closed?: ExprBool
  capStart?: ExprBool
  capEnd?: ExprBool
}

export interface FlangeNode extends PrimitiveStyleFields {
  op: 'flange'
  origin: readonly ExprNum[] | string
  axis: 'x' | 'y' | 'z' | string
  rInner: ExprNum
  rOuter: ExprNum
  thickness: ExprNum
  bolts: ExprNum
  boltRadius: ExprNum
  boltStyle?: BlueprintStyleSpec
}

export interface BoltCircleNode extends PrimitiveStyleFields {
  op: 'boltCircle'
  origin: readonly ExprNum[] | string
  axis: 'x' | 'y' | 'z' | string
  radius: ExprNum
  count: ExprNum
  boltRadius: ExprNum
  boltHeight: ExprNum
}

export interface FastenersNode extends PrimitiveStyleFields {
  op: 'fasteners'
  points: readonly (readonly ExprNum[])[] | string
  axis: 'x' | 'y' | 'z' | string
  radius: ExprNum
  height: ExprNum
}

export interface LouverBankNode extends PrimitiveStyleFields {
  op: 'louverBank'
  bounds?: readonly ExprNum[] | string
  x0?: ExprNum
  y0?: ExprNum
  z0?: ExprNum
  x1?: ExprNum
  y1?: ExprNum
  z1?: ExprNum
  slatCount: ExprNum
  faceAxis: 'x' | 'z' | string
}

export interface PrismNode extends PrimitiveStyleFields {
  op: 'prism'
  loop?: readonly (readonly ExprNum[])[] | string
  loop2d?: readonly (readonly ExprNum[])[] | string
  y0: ExprNum
  y1: ExprNum
}

export interface WedgeNode extends PrimitiveStyleFields {
  op: 'wedge'
  bounds?: readonly ExprNum[] | string
  x0?: ExprNum
  y0?: ExprNum
  z0?: ExprNum
  x1?: ExprNum
  y1?: ExprNum
  z1?: ExprNum
  slopeAxis: 'x' | 'z' | string
  slopeTop: readonly ExprNum[] | string
}

export interface SignPlaqueNode extends PrimitiveStyleFields {
  op: 'signPlaque'
  center: readonly ExprNum[] | string
  u?: readonly ExprNum[] | string
  uVec?: readonly ExprNum[] | string
  v?: readonly ExprNum[] | string
  vVec?: readonly ExprNum[] | string
  width: ExprNum
  height: ExprNum
  label?: BlueprintLabelSpec
}

export interface RecordPartNode extends BlueprintPartMetaInput {
  op: 'recordPart'
  bounds: readonly ExprNum[] | string
  when?: ExprBool
}

export type BlueprintNode =
  | GroupSpec
  | LetNode
  | IfNode
  | RepeatNode
  | ForEachNode
  | UseNode
  | BoxNode
  | BeveledBoxNode
  | FrameNode
  | PanelWithHoleNode
  | LatheNode
  | RingNode
  | TubeNode
  | FlangeNode
  | BoltCircleNode
  | FastenersNode
  | LouverBankNode
  | PrismNode
  | WedgeNode
  | SignPlaqueNode
  | RecordPartNode

export interface AnatomyCatalog {
  version: 1
  vars?: Record<string, unknown>
  groups: (GroupSpec | LetNode | IfNode | RepeatNode | ForEachNode | UseNode)[]
}

export interface LoadedAnatomyCatalog {
  manifest: AnatomyManifest
  prefabs: PrefabMap
  catalogs: AnatomyCatalog[]
}

export interface FrontFacing {
  side: '-z' | '+z' | '-x' | '+x'
  axis: 'x' | 'z'
  sign: -1 | 1
  nx: number
  ny: 0
  nz: number
  normal: [number, 0, number]
  x: number
  y: number
  z: number
  0: number
  1: 0
  2: number
}

export interface EnrichedPiece extends Omit<Piece, 'support' | 'pivot' | 'cells'> {
  support: string
  hasPivot: boolean
  pivot: [number, number, number]
  pivotX: number
  pivotY: number
  pivotZ: number
  cells: Bounds[]
  sector: string
  layer: number
  x0: number
  y0: number
  z0: number
  x1: number
  y1: number
  z1: number
  w: number
  h: number
  d: number
  cx: number
  cy: number
  cz: number
  front: FrontFacing
  frontSide: FrontFacing['side']
  frontNormal: [number, 0, number]
}

export interface EnrichedPortal extends Omit<Portal, 'sill' | 'height' | 'piece' | 'masked'> {
  sill: number
  height: number
  piece: string
  pieceId: string
  masked: boolean
  sector: string
  layer: number
  x0: number
  y0: number
  z0: number
  x1: number
  y1: number
  z1: number
  w: number
  h: number
  d: number
  span: number
  axis: 'x' | 'z'
  cx: number
  cy: number
  cz: number
  front: FrontFacing
}

export interface EnrichedSector extends Omit<Sector, 'layer'> {
  layer: number
  x0: number
  y0: number
  z0: number
  x1: number
  y1: number
  z1: number
  w: number
  h: number
  d: number
  cx: number
  cy: number
  cz: number
  front: FrontFacing
  pieces: EnrichedPiece[]
  portals: EnrichedPortal[]
}

export interface EnrichedBlock extends Omit<Block, 'sectors' | 'portals' | 'pieces'> {
  sectors: EnrichedSector[] & Record<string, EnrichedSector>
  portals: EnrichedPortal[] & Record<string, EnrichedPortal>
  pieces: EnrichedPiece[] & Record<string, EnrichedPiece>
  sectorMap: Record<string, EnrichedSector>
  portalMap: Record<string, EnrichedPortal>
  pieceMap: Record<string, EnrichedPiece>
  x0: number
  y0: number
  z0: number
  x1: number
  y1: number
  z1: number
  w: number
  h: number
  d: number
  cx: number
  cy: number
  cz: number
  front: number
  groceryFloor: number
  awningDepth: number
}

// ---------------------------------------------------------------------------
// Safe recursive-descent expression lexer, parser, AST cache & evaluator
// ---------------------------------------------------------------------------

export type ExprNode =
  | { kind: 'number'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'ident'; name: string }
  | { kind: 'palette'; name: string }
  | { kind: 'member'; object: ExprNode; property: string }
  | { kind: 'index'; object: ExprNode; index: ExprNode }
  | { kind: 'unary'; op: '-' | '+' | '!'; arg: ExprNode }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/' | '%' | '<' | '<=' | '>' | '>=' | '==' | '!='; left: ExprNode; right: ExprNode }
  | { kind: 'logical'; op: '&&' | '||'; left: ExprNode; right: ExprNode }
  | { kind: 'cond'; cond: ExprNode; thenExpr: ExprNode; elseExpr: ExprNode }
  | { kind: 'call'; name: string; args: ExprNode[] }

type TokenKind =
  | 'number'
  | 'string'
  | 'ident'
  | 'palette'
  | 'at'
  | 'op'
  | 'punct'
  | 'eof'

interface Token {
  kind: TokenKind
  value: string
  numValue?: number
  pos: number
}

const EXPR_CACHE = new Map<string, ExprNode>()
const MAX_EXPR_CACHE_ENTRIES = 50_000
const FORBIDDEN_PROPS = new Set(['__proto__', 'constructor', 'prototype'])
const HASH_VIEW = new DataView(new ArrayBuffer(8))

function deterministicHash(args: readonly (number | string)[]): number {
  let h = 0x811c9dc5 | 0
  h = Math.imul(h ^ args.length, 0x01000193)
  for (const arg of args) {
    if (typeof arg === 'number') {
      h = Math.imul(h ^ 0x11, 0x01000193)
      const v = Object.is(arg, -0) ? 0 : arg
      HASH_VIEW.setFloat64(0, v, true)
      h = Math.imul(h ^ HASH_VIEW.getUint32(0, true), 0x01000193)
      h = Math.imul(h ^ HASH_VIEW.getUint32(4, true), 0x01000193)
    } else {
      h = Math.imul(h ^ 0x22, 0x01000193)
      h = Math.imul(h ^ arg.length, 0x01000193)
      for (let i = 0; i < arg.length; i++) {
        h = Math.imul(h ^ arg.charCodeAt(i), 0x01000193)
      }
    }
  }
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

type MathBuiltin = (args: unknown[], source: string) => number

function expectNumericArgs(name: string, args: unknown[], expected: number | '1+', source: string): number[] {
  if (expected === '1+') {
    if (args.length < 1) {
      throw new Error(`Function "${name}" requires at least 1 argument in expression "${source}"`)
    }
  } else if (args.length !== expected) {
    throw new Error(`Function "${name}" expects ${expected} argument(s), got ${args.length} in expression "${source}"`)
  }
  const nums: number[] = []
  for (let i = 0; i < args.length; i++) {
    const v = args[i]
    if (typeof v === 'boolean') {
      nums.push(v ? 1 : 0)
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      nums.push(v)
    } else {
      throw new Error(`Function "${name}" argument ${i} must be a finite number (got ${formatValue(v)}) in expression "${source}"`)
    }
  }
  return nums
}

const MATH_BUILTINS: Record<string, MathBuiltin> = {
  min: (args, src) => Math.min(...expectNumericArgs('min', args, '1+', src)),
  max: (args, src) => Math.max(...expectNumericArgs('max', args, '1+', src)),
  clamp: (args, src) => {
    const [x, lo, hi] = expectNumericArgs('clamp', args, 3, src) as [number, number, number]
    return Math.min(hi, Math.max(lo, x))
  },
  abs: (args, src) => Math.abs(expectNumericArgs('abs', args, 1, src)[0]!),
  floor: (args, src) => Math.floor(expectNumericArgs('floor', args, 1, src)[0]!),
  ceil: (args, src) => Math.ceil(expectNumericArgs('ceil', args, 1, src)[0]!),
  round: (args, src) => Math.round(expectNumericArgs('round', args, 1, src)[0]!),
  sqrt: (args, src) => {
    const [x] = expectNumericArgs('sqrt', args, 1, src) as [number]
    if (x < -1e-9) {
      throw new Error(`sqrt() of negative number ${x} in expression "${src}"`)
    }
    return Math.sqrt(Math.max(0, x))
  },
  sin: (args, src) => Math.sin(expectNumericArgs('sin', args, 1, src)[0]!),
  cos: (args, src) => Math.cos(expectNumericArgs('cos', args, 1, src)[0]!),
  tan: (args, src) => Math.tan(expectNumericArgs('tan', args, 1, src)[0]!),
  atan2: (args, src) => {
    const [y, x] = expectNumericArgs('atan2', args, 2, src) as [number, number]
    return Math.atan2(y, x)
  },
  pow: (args, src) => {
    const [a, b] = expectNumericArgs('pow', args, 2, src) as [number, number]
    const out = Math.pow(a, b)
    if (!Number.isFinite(out)) {
      throw new Error(`pow(${a}, ${b}) produced non-finite value in expression "${src}"`)
    }
    return out
  },
  lerp: (args, src) => {
    const [a, b, t] = expectNumericArgs('lerp', args, 3, src) as [number, number, number]
    return a + (b - a) * t
  },
  mix: (args, src) => {
    const [a, b, t] = expectNumericArgs('mix', args, 3, src) as [number, number, number]
    return a + (b - a) * t
  },
  step: (args, src) => {
    const [edge, x] = expectNumericArgs('step', args, 2, src) as [number, number]
    return x < edge ? 0 : 1
  },
  smoothstep: (args, src) => {
    const [edge0, edge1, x] = expectNumericArgs('smoothstep', args, 3, src) as [number, number, number]
    if (edge0 === edge1) return x >= edge1 ? 1 : 0
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
    return t * t * (3 - 2 * t)
  },
  hash: (args, src) => {
    if (args.length < 1) {
      throw new Error(`Function "hash" requires at least 1 argument in expression "${src}"`)
    }
    const items: (number | string)[] = []
    for (let i = 0; i < args.length; i++) {
      const v = args[i]
      if (typeof v === 'number' && Number.isFinite(v)) items.push(v)
      else if (typeof v === 'boolean') items.push(v ? 1 : 0)
      else if (typeof v === 'string') items.push(v)
      else {
        throw new Error(`Function "hash" argument ${i} must be number or string (got ${formatValue(v)}) in expression "${src}"`)
      }
    }
    return deterministicHash(items)
  },
}

const isDigit = (c: number) => c >= 48 && c <= 57
const isHexDigit = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102)
const isIdentStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95
const isIdentCont = (c: number) => isIdentStart(c) || isDigit(c)

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  const n = source.length
  let i = 0

  while (i < n) {
    const ch = source.charCodeAt(i)
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      i++
      continue
    }

    // String literal ('...' or "...")
    if (ch === 39 || ch === 34) {
      const start = i
      const quote = ch
      i++
      let out = ''
      let closed = false
      while (i < n) {
        const c = source.charCodeAt(i)
        if (c === quote) {
          i++
          closed = true
          break
        }
        if (c === 92) {
          i++
          if (i >= n) throw new Error(`Unterminated escape in string literal at ${start} in "${source}"`)
          const esc = source.charAt(i++)
          if (esc === 'n') out += '\n'
          else if (esc === 'r') out += '\r'
          else if (esc === 't') out += '\t'
          else out += esc
        } else {
          out += source.charAt(i++)
        }
      }
      if (!closed) {
        throw new Error(`Unterminated string literal at ${start} in "${source}"`)
      }
      tokens.push({ kind: 'string', value: out, pos: start })
      continue
    }

    // Number literal (hex 0x... or decimal 1.5 / .5 / 1e-3)
    if (isDigit(ch) || (ch === 46 && i + 1 < n && isDigit(source.charCodeAt(i + 1)))) {
      const start = i
      if (ch === 48 && i + 1 < n && (source.charCodeAt(i + 1) === 120 || source.charCodeAt(i + 1) === 88)) {
        i += 2
        const hexStart = i
        while (i < n && isHexDigit(source.charCodeAt(i))) i++
        if (i === hexStart) {
          throw new Error(`Invalid hex literal at ${start} in "${source}"`)
        }
        const raw = source.slice(start, i)
        tokens.push({ kind: 'number', value: raw, numValue: parseInt(source.slice(hexStart, i), 16), pos: start })
        continue
      }
      while (i < n && isDigit(source.charCodeAt(i))) i++
      if (i < n && source.charCodeAt(i) === 46) {
        i++
        while (i < n && isDigit(source.charCodeAt(i))) i++
      }
      if (i < n && (source.charCodeAt(i) === 101 || source.charCodeAt(i) === 69)) {
        i++
        if (i < n && (source.charCodeAt(i) === 43 || source.charCodeAt(i) === 45)) i++
        const expStart = i
        while (i < n && isDigit(source.charCodeAt(i))) i++
        if (i === expStart) {
          throw new Error(`Invalid exponent in number literal at ${start} in "${source}"`)
        }
      }
      const raw = source.slice(start, i)
      const numValue = Number(raw)
      if (!Number.isFinite(numValue)) {
        throw new Error(`Invalid number literal "${raw}" at ${start} in "${source}"`)
      }
      tokens.push({ kind: 'number', value: raw, numValue, pos: start })
      continue
    }

    // Palette ref ($name) or @param ref
    if (ch === 36 || ch === 64) {
      const start = i
      const prefix = ch === 36 ? 'palette' : 'at'
      i++
      if (i >= n || !isIdentStart(source.charCodeAt(i))) {
        throw new Error(`Expected identifier after "${source.charAt(start)}" at ${start} in "${source}"`)
      }
      const nameStart = i
      while (i < n && isIdentCont(source.charCodeAt(i))) i++
      tokens.push({ kind: prefix, value: source.slice(nameStart, i), pos: start })
      continue
    }

    // Identifier
    if (isIdentStart(ch)) {
      const start = i
      i++
      while (i < n && isIdentCont(source.charCodeAt(i))) i++
      tokens.push({ kind: 'ident', value: source.slice(start, i), pos: start })
      continue
    }

    // Two-char operators
    const two = source.slice(i, i + 2)
    if (two === '<=' || two === '>=' || two === '==' || two === '!=' || two === '&&' || two === '||') {
      tokens.push({ kind: 'op', value: two, pos: i })
      i += 2
      continue
    }

    // Single-char operators & punctuation
    const one = source.charAt(i)
    if ('+-*/%<>!'.includes(one)) {
      tokens.push({ kind: 'op', value: one, pos: i })
      i++
      continue
    }
    if ('?:()[],.'.includes(one)) {
      tokens.push({ kind: 'punct', value: one, pos: i })
      i++
      continue
    }

    throw new Error(`Unexpected character "${one}" at position ${i} in expression "${source}"`)
  }

  tokens.push({ kind: 'eof', value: '', pos: n })
  return tokens
}

class ExprParser {
  private readonly tokens: Token[]
  private readonly source: string
  private idx = 0

  constructor(tokens: Token[], source: string) {
    this.tokens = tokens
    this.source = source
  }

  private peek(): Token {
    return this.tokens[this.idx]!
  }

  private consume(): Token {
    return this.tokens[this.idx++]!
  }

  private match(kind: TokenKind, value?: string): boolean {
    const t = this.peek()
    if (t.kind !== kind) return false
    if (value !== undefined && t.value !== value) return false
    this.idx++
    return true
  }

  private expect(kind: TokenKind, value: string): void {
    const t = this.peek()
    if (t.kind !== kind || t.value !== value) {
      throw new Error(`Expected "${value}" at position ${t.pos} (got "${t.value || 'EOF'}") in expression "${this.source}"`)
    }
    this.idx++
  }

  parse(): ExprNode {
    const root = this.parseTernary()
    const end = this.peek()
    if (end.kind !== 'eof') {
      throw new Error(`Unexpected token "${end.value}" at position ${end.pos} in expression "${this.source}"`)
    }
    return root
  }

  private parseTernary(): ExprNode {
    const cond = this.parseOr()
    if (!this.match('punct', '?')) return cond
    const thenExpr = this.parseTernary()
    this.expect('punct', ':')
    const elseExpr = this.parseTernary()
    return { kind: 'cond', cond, thenExpr, elseExpr }
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd()
    while (this.match('op', '||')) {
      const right = this.parseAnd()
      left = { kind: 'logical', op: '||', left, right }
    }
    return left
  }

  private parseAnd(): ExprNode {
    let left = this.parseEquality()
    while (this.match('op', '&&')) {
      const right = this.parseEquality()
      left = { kind: 'logical', op: '&&', left, right }
    }
    return left
  }

  private parseEquality(): ExprNode {
    let left = this.parseComparison()
    for (;;) {
      if (this.match('op', '==')) {
        left = { kind: 'binary', op: '==', left, right: this.parseComparison() }
      } else if (this.match('op', '!=')) {
        left = { kind: 'binary', op: '!=', left, right: this.parseComparison() }
      } else {
        return left
      }
    }
  }

  private parseComparison(): ExprNode {
    let left = this.parseAdditive()
    for (;;) {
      const t = this.peek()
      if (t.kind === 'op' && (t.value === '<' || t.value === '<=' || t.value === '>' || t.value === '>=')) {
        this.consume()
        left = { kind: 'binary', op: t.value as '<' | '<=' | '>' | '>=', left, right: this.parseAdditive() }
      } else {
        return left
      }
    }
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative()
    for (;;) {
      if (this.match('op', '+')) {
        left = { kind: 'binary', op: '+', left, right: this.parseMultiplicative() }
      } else if (this.match('op', '-')) {
        left = { kind: 'binary', op: '-', left, right: this.parseMultiplicative() }
      } else {
        return left
      }
    }
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary()
    for (;;) {
      const t = this.peek()
      if (t.kind === 'op' && (t.value === '*' || t.value === '/' || t.value === '%')) {
        this.consume()
        left = { kind: 'binary', op: t.value as '*' | '/' | '%', left, right: this.parseUnary() }
      } else {
        return left
      }
    }
  }

  private parseUnary(): ExprNode {
    const t = this.peek()
    if (t.kind === 'op' && (t.value === '-' || t.value === '+' || t.value === '!')) {
      this.consume()
      return { kind: 'unary', op: t.value as '-' | '+' | '!', arg: this.parseUnary() }
    }
    return this.parsePostfix()
  }

  private parsePostfix(): ExprNode {
    let expr = this.parsePrimary()
    for (;;) {
      if (this.match('punct', '.')) {
        const t = this.peek()
        if (t.kind !== 'ident') {
          throw new Error(`Expected property name after "." at position ${t.pos} in expression "${this.source}"`)
        }
        this.consume()
        if (FORBIDDEN_PROPS.has(t.value)) {
          throw new Error(`Disallowed property "${t.value}" in expression "${this.source}"`)
        }
        expr = { kind: 'member', object: expr, property: t.value }
      } else if (this.match('punct', '[')) {
        const index = this.parseTernary()
        this.expect('punct', ']')
        expr = { kind: 'index', object: expr, index }
      } else if (this.match('punct', '(')) {
        if (expr.kind !== 'ident') {
          throw new Error(`Invalid call target at position ${this.peek().pos} in expression "${this.source}"`)
        }
        if (!(expr.name in MATH_BUILTINS)) {
          throw new Error(`Unknown function "${expr.name}" in expression "${this.source}"`)
        }
        const args: ExprNode[] = []
        if (!this.match('punct', ')')) {
          do {
            args.push(this.parseTernary())
          } while (this.match('punct', ','))
          this.expect('punct', ')')
        }
        expr = { kind: 'call', name: expr.name, args }
      } else {
        return expr
      }
    }
  }

  private parsePrimary(): ExprNode {
    const t = this.peek()
    if (t.kind === 'number') {
      this.consume()
      return { kind: 'number', value: t.numValue! }
    }
    if (t.kind === 'string') {
      this.consume()
      return { kind: 'string', value: t.value }
    }
    if (t.kind === 'palette') {
      this.consume()
      return { kind: 'palette', name: t.value }
    }
    if (t.kind === 'at') {
      this.consume()
      return { kind: 'ident', name: t.value }
    }
    if (t.kind === 'ident') {
      this.consume()
      if (t.value === 'true') return { kind: 'number', value: 1 }
      if (t.value === 'false') return { kind: 'number', value: 0 }
      if (FORBIDDEN_PROPS.has(t.value)) {
        throw new Error(`Disallowed identifier "${t.value}" in expression "${this.source}"`)
      }
      return { kind: 'ident', name: t.value }
    }
    if (this.match('punct', '(')) {
      const inner = this.parseTernary()
      this.expect('punct', ')')
      return inner
    }
    throw new Error(`Unexpected token "${t.value || 'EOF'}" at position ${t.pos} in expression "${this.source}"`)
  }
}

/** Parse and cache a safe arithmetic/logical expression into an AST without `eval` or `Function`. */
export function compileExpr(expr: string): ExprNode {
  if (typeof expr !== 'string') {
    throw new Error(`compileExpr expected string expression, got ${typeof expr}`)
  }
  const cached = EXPR_CACHE.get(expr)
  if (cached) return cached
  if (expr.trim().length === 0) {
    throw new Error('Cannot compile empty expression')
  }
  const ast = new ExprParser(tokenize(expr), expr).parse()
  if (EXPR_CACHE.size >= MAX_EXPR_CACHE_ENTRIES) EXPR_CACHE.clear()
  EXPR_CACHE.set(expr, ast)
  return ast
}

function formatValue(val: unknown): string {
  if (val === undefined) return 'undefined'
  if (val === null) return 'null'
  if (typeof val === 'string') return JSON.stringify(val)
  if (typeof val === 'number' || typeof val === 'boolean') return String(val)
  if (Array.isArray(val)) return `Array(${val.length})`
  return typeof val
}

function isTruthy(val: unknown): boolean {
  if (typeof val === 'number') return Number.isFinite(val) && val !== 0
  if (typeof val === 'boolean') return val
  if (typeof val === 'string') return val.length > 0
  if (Array.isArray(val)) return val.length > 0
  return val !== null && val !== undefined
}

function asNumber(val: unknown, context: string, source: string): number {
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      throw new Error(`Non-finite number (${val}) at ${context} in expression "${source}"`)
    }
    return val
  }
  if (typeof val === 'boolean') return val ? 1 : 0
  throw new Error(`Expected number at ${context} (got ${formatValue(val)}) in expression "${source}"`)
}

function lookupScope(scope: Scope, name: string, source: string): unknown {
  if (FORBIDDEN_PROPS.has(name)) {
    throw new Error(`Disallowed identifier "${name}" in expression "${source}"`)
  }
  if (name in scope) {
    return scope[name]
  }
  const available: string[] = []
  for (const key in scope) {
    if (available.length < 16) available.push(key)
  }
  throw new Error(`Unknown identifier "${name}" in expression "${source}" (scope keys: ${available.join(', ')})`)
}

function describeNode(node: ExprNode): string {
  switch (node.kind) {
    case 'ident':
      return node.name
    case 'member':
      return `${describeNode(node.object)}.${node.property}`
    case 'index':
      return `${describeNode(node.object)}[...]`
    default:
      return node.kind
  }
}

/** Evaluate a compiled `ExprNode` AST against `scope` (may return numbers, strings, or objects). */
export function evalAst(node: ExprNode, scope: Scope, source = ''): unknown {
  switch (node.kind) {
    case 'number':
    case 'string':
      return node.value

    case 'ident':
      return lookupScope(scope, node.name, source)

    case 'palette': {
      const palette = scope.palette
      if (typeof palette !== 'object' || palette === null || !Object.hasOwn(palette, node.name)) {
        const keys = typeof palette === 'object' && palette !== null ? Object.keys(palette).slice(0, 16).join(', ') : ''
        throw new Error(`Unknown palette entry "$${node.name}" in expression "${source}" (available: ${keys})`)
      }
      return (palette as Record<string, unknown>)[node.name]
    }

    case 'member': {
      const obj = evalAst(node.object, scope, source)
      if (obj === null || typeof obj !== 'object') {
        throw new Error(`Cannot read property "${node.property}" of ${formatValue(obj)} ("${describeNode(node.object)}") in expression "${source}"`)
      }
      if (FORBIDDEN_PROPS.has(node.property)) {
        throw new Error(`Disallowed property "${node.property}" in expression "${source}"`)
      }
      if (Array.isArray(obj) && node.property === 'length') {
        return obj.length
      }
      if (!Object.hasOwn(obj, node.property)) {
        const keys = Object.keys(obj).slice(0, 16).join(', ')
        throw new Error(`Unknown property "${node.property}" on "${describeNode(node.object)}" (available: ${keys}) in expression "${source}"`)
      }
      return (obj as Record<string, unknown>)[node.property]
    }

    case 'index': {
      const obj = evalAst(node.object, scope, source)
      const key = evalAst(node.index, scope, source)
      if (Array.isArray(obj)) {
        if (typeof key === 'number') {
          if (!Number.isInteger(key) || key < 0 || key >= obj.length) {
            throw new Error(`Array index ${key} out of bounds [0, ${obj.length}) on "${describeNode(node.object)}" in expression "${source}"`)
          }
          return obj[key]
        }
        if (typeof key === 'string' && !FORBIDDEN_PROPS.has(key) && Object.hasOwn(obj, key)) {
          return (obj as unknown as Record<string, unknown>)[key]
        }
        throw new Error(`Invalid array key ${formatValue(key)} on "${describeNode(node.object)}" in expression "${source}"`)
      }
      if (obj !== null && typeof obj === 'object') {
        const prop = String(key)
        if (FORBIDDEN_PROPS.has(prop)) {
          throw new Error(`Disallowed property "${prop}" in expression "${source}"`)
        }
        if (!Object.hasOwn(obj, prop)) {
          throw new Error(`Unknown property "${prop}" on "${describeNode(node.object)}" in expression "${source}"`)
        }
        return (obj as Record<string, unknown>)[prop]
      }
      throw new Error(`Cannot index ${formatValue(obj)} ("${describeNode(node.object)}") in expression "${source}"`)
    }

    case 'unary': {
      const v = evalAst(node.arg, scope, source)
      if (node.op === '!') return isTruthy(v) ? 0 : 1
      const num = asNumber(v, `unary ${node.op}`, source)
      return node.op === '-' ? -num : num
    }

    case 'logical': {
      const left = evalAst(node.left, scope, source)
      if (node.op === '&&') {
        return isTruthy(left) ? (isTruthy(evalAst(node.right, scope, source)) ? 1 : 0) : 0
      }
      return isTruthy(left) ? 1 : (isTruthy(evalAst(node.right, scope, source)) ? 1 : 0)
    }

    case 'cond': {
      const c = evalAst(node.cond, scope, source)
      return isTruthy(c) ? evalAst(node.thenExpr, scope, source) : evalAst(node.elseExpr, scope, source)
    }

    case 'binary': {
      const left = evalAst(node.left, scope, source)
      const right = evalAst(node.right, scope, source)
      if (node.op === '==') {
        const lv = typeof left === 'boolean' ? (left ? 1 : 0) : left
        const rv = typeof right === 'boolean' ? (right ? 1 : 0) : right
        return lv === rv ? 1 : 0
      }
      if (node.op === '!=') {
        const lv = typeof left === 'boolean' ? (left ? 1 : 0) : left
        const rv = typeof right === 'boolean' ? (right ? 1 : 0) : right
        return lv !== rv ? 1 : 0
      }
      const a = asNumber(left, `left operand of "${node.op}"`, source)
      const b = asNumber(right, `right operand of "${node.op}"`, source)
      switch (node.op) {
        case '+':
          return a + b
        case '-':
          return a - b
        case '*':
          return a * b
        case '/':
          if (b === 0) throw new Error(`Division by zero in expression "${source}"`)
          return a / b
        case '%':
          if (b === 0) throw new Error(`Modulo by zero in expression "${source}"`)
          return a % b
        case '<':
          return a < b ? 1 : 0
        case '<=':
          return a <= b ? 1 : 0
        case '>':
          return a > b ? 1 : 0
        case '>=':
          return a >= b ? 1 : 0
      }
    }

    case 'call': {
      const fn = MATH_BUILTINS[node.name]
      if (!fn) {
        throw new Error(`Unknown function "${node.name}" in expression "${source}"`)
      }
      const args = node.args.map(arg => evalAst(arg, scope, source))
      return fn(args, source)
    }
  }
}

/**
 * Evaluate a blueprint value (expression string, number, boolean, or array/object)
 * against `scope`, returning its resolved runtime value (number, string, array, object).
 */
export function evalValue(expr: unknown, scope: Scope): unknown {
  if (typeof expr === 'number') {
    if (!Number.isFinite(expr)) throw new Error(`Non-finite numeric literal: ${expr}`)
    return expr
  }
  if (typeof expr === 'boolean') return expr ? 1 : 0
  if (typeof expr === 'string') {
    const ast = compileExpr(expr)
    return evalAst(ast, scope, expr)
  }
  return expr
}

/** Evaluate a numeric expression (`number | string`) against `scope`, throwing clear context on error. */
export function evalExpr(expr: number | string, scope: Scope): number {
  if (typeof expr === 'number') {
    if (!Number.isFinite(expr)) {
      throw new Error(`Non-finite numeric literal: ${expr}`)
    }
    return expr
  }
  if (typeof expr !== 'string') {
    throw new Error(`Expected number or expression string, got ${formatValue(expr)}`)
  }
  const ast = compileExpr(expr)
  const val = evalAst(ast, scope, expr)
  if (typeof val === 'boolean') return val ? 1 : 0
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      throw new Error(`Expression "${expr}" evaluated to non-finite number (${val})`)
    }
    return val
  }
  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (/^0[xX][0-9a-fA-F]+$/.test(trimmed)) return parseInt(trimmed.slice(2), 16)
    if (/^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.test(trimmed)) return parseHexColor(trimmed)
    // Allow chained expression strings stored via `@param`
    if (trimmed !== expr.trim() && trimmed.length > 0) {
      return evalExpr(trimmed, scope)
    }
  }
  throw new Error(`Expression "${expr}" must evaluate to a finite number, got ${formatValue(val)}`)
}

function evalTruth(expr: ExprBool, scope: Scope): boolean {
  if (typeof expr === 'boolean') return expr
  if (typeof expr === 'number') return Number.isFinite(expr) && expr !== 0
  if (typeof expr === 'string') {
    return isTruthy(evalAst(compileExpr(expr), scope, expr))
  }
  throw new Error(`Invalid boolean condition: ${formatValue(expr)}`)
}

// ---------------------------------------------------------------------------
// Color, palette, finish & template helpers
// ---------------------------------------------------------------------------

const SOLID_FINISHES: ReadonlySet<SolidFinish> = new Set([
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

function parseHexColor(raw: string): number {
  const hex = raw.slice(1)
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    return parseInt(hex, 16)
  }
  if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    const r = hex.charAt(0)
    const g = hex.charAt(1)
    const b = hex.charAt(2)
    return parseInt(r + r + g + g + b + b, 16)
  }
  throw new Error(`Invalid hex color "${raw}" (expected #rrggbb or #rgb)`)
}

function resolvePaletteMap(raw: Record<string, string | number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [key, val] of Object.entries(raw)) {
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) throw new Error(`Palette entry "${key}" is non-finite`)
      out[key] = Math.trunc(val) >>> 0
    } else if (typeof val === 'string') {
      const s = val.trim()
      if (s.startsWith('#')) {
        out[key] = parseHexColor(s)
      } else if (/^0[xX][0-9a-fA-F]+$/.test(s)) {
        out[key] = parseInt(s.slice(2), 16)
      } else if (s.startsWith('$')) {
        const ref = s.slice(1)
        if (!(ref in out)) {
          throw new Error(`Palette entry "${key}" references unknown earlier palette key "${s}"`)
        }
        out[key] = out[ref]!
      } else {
        throw new Error(`Palette entry "${key}" has unsupported color value "${val}"`)
      }
    } else {
      throw new Error(`Palette entry "${key}" must be string or number`)
    }
  }
  return out
}

function resolveColor(val: unknown, scope: Scope, palette: Record<string, number>): number {
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) throw new Error(`Non-finite color value: ${val}`)
    return Math.trunc(val) >>> 0
  }
  if (typeof val === 'string') {
    const s = val.trim()
    if (s.startsWith('@')) {
      const paramName = s.slice(1)
      const resolved = lookupScope(scope, paramName, val)
      return resolveColor(resolved, scope, palette)
    }
    if (s.startsWith('$')) {
      const key = s.slice(1)
      if (!Object.hasOwn(palette, key)) {
        throw new Error(`Unknown palette key "${s}" (available: ${Object.keys(palette).slice(0, 16).join(', ')})`)
      }
      return palette[key]!
    }
    if (s.startsWith('#')) {
      return parseHexColor(s)
    }
    if (/^0[xX][0-9a-fA-F]+$/.test(s)) {
      return parseInt(s.slice(2), 16)
    }
    const evaluated = evalAst(compileExpr(s), scope, s)
    if (typeof evaluated === 'number') {
      if (!Number.isFinite(evaluated)) {
        throw new Error(`Color expression "${s}" produced non-finite value`)
      }
      return Math.trunc(evaluated) >>> 0
    }
    if (typeof evaluated === 'string') {
      return resolveColor(evaluated, scope, palette)
    }
    throw new Error(`Color expression "${s}" evaluated to ${formatValue(evaluated)}`)
  }
  throw new Error(`Expected color number, "#rrggbb", "$palette", "@param", or expression, got ${formatValue(val)}`)
}

function expandTemplate(input: string, scope: Scope): string {
  if (!input.includes('${')) return input
  let out = ''
  let i = 0
  while (i < input.length) {
    const start = input.indexOf('${', i)
    if (start < 0) {
      out += input.slice(i)
      break
    }
    out += input.slice(i, start)
    let cursor = start + 2
    let depth = 1
    let quote: number | 0 = 0
    while (cursor < input.length && depth > 0) {
      const c = input.charCodeAt(cursor)
      if (quote !== 0) {
        if (c === 92) {
          cursor += 2
          continue
        }
        if (c === quote) quote = 0
      } else {
        if (c === 39 || c === 34) quote = c
        else if (c === 123) depth++
        else if (c === 125) depth--
      }
      cursor++
    }
    if (depth !== 0) {
      throw new Error(`Unclosed template interpolation "\${..." in string "${input}"`)
    }
    const expr = input.slice(start + 2, cursor - 1)
    const val = evalAst(compileExpr(expr), scope, expr)
    if (typeof val === 'string') out += val
    else if (typeof val === 'number') out += String(val)
    else if (typeof val === 'boolean') out += val ? '1' : '0'
    else throw new Error(`Template "\${${expr}}" in "${input}" produced unsupported value ${formatValue(val)}`)
    i = cursor
  }
  return out
}

function resolveParamString(val: unknown, scope: Scope): string {
  if (typeof val !== 'string') {
    throw new Error(`Expected string value, got ${formatValue(val)}`)
  }
  const trimmed = val.trim()
  if (trimmed.startsWith('@') && !trimmed.includes('${') && /^@[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmed)) {
    const resolved = lookupScope(scope, trimmed.slice(1), val)
    return resolveParamString(resolved, scope)
  }
  return expandTemplate(val, scope)
}

function resolveFinish(val: unknown, scope: Scope): SolidFinish {
  const name = resolveParamString(val, scope) as SolidFinish
  if (!SOLID_FINISHES.has(name)) {
    throw new Error(`Unknown SolidFinish "${name}" (valid: ${[...SOLID_FINISHES].join(', ')})`)
  }
  return name
}

function resolveAxis(val: unknown, scope: Scope): 'x' | 'y' | 'z' {
  const s = resolveParamString(val, scope)
  if (s !== 'x' && s !== 'y' && s !== 'z') {
    throw new Error(`Invalid axis "${s}" (expected "x", "y", or "z")`)
  }
  return s
}

function resolveFaceAxis(val: unknown, scope: Scope): 'x' | 'z' {
  const s = resolveParamString(val, scope)
  if (s !== 'x' && s !== 'z') {
    throw new Error(`Invalid horizontal axis "${s}" (expected "x" or "z")`)
  }
  return s
}

// ---------------------------------------------------------------------------
// Pattern matching & replacedAssemblyIds resolution
// ---------------------------------------------------------------------------

/**
 * Collect all legacy splat/surface assembly IDs that `src/scenery/index.ts` and
 * `src/interiors.ts` emit for `block` without voxel-sculpting splats.
 */
export function collectLegacyAssemblyIds(block: Block): string[] {
  if (!usesOrchard(block)) return [...sectorAssemblyIds(block), ...block.pieces.map(p => p.id)].sort()
  const ids = new Set<string>()
  if (block.regions.some(r => r.id === 'horizon')) {
    ids.add('neighbours')
  }
  const sectorIds = new Set<string>()
  for (const s of block.sectors) {
    sectorIds.add(s.id)
    if (s.walkable) ids.add('floor-' + s.id)
    if (s.id === 'grocery' || s.id === 'laundry' || s.id === 'apartment') {
      ids.add('trim-' + s.id)
    }
    if (s.id === 'courtyard') {
      ids.add('courtyard-service')
    } else if (s.id === 'grocery') {
      ids.add('face-grocery')
      ids.add('shell-grocery')
    } else if (s.id === 'laundry') {
      ids.add('face-laundry')
      ids.add('shell-laundry')
      ids.add('wash-block')
    } else if (s.id === 'apartment') {
      ids.add('shell-apartment')
      ids.add('apartment')
      ids.add('walkup')
      ids.add('water-tank')
    } else if (s.id === 'vestibule') {
      ids.add('shell-vestibule')
      ids.add('stairs')
      ids.add('stair-tower')
    } else if (s.kind === 'facade') {
      ids.add('shell-' + s.id)
      ids.add('stores-' + s.id)
      ids.add('west-' + s.id)
      ids.add('east-' + s.id)
    } else if (s.id === 'rail') {
      ids.add('rail')
      ids.add('train')
    }
  }
  for (const piece of block.pieces) {
    if (piece.kind === 'panel' || piece.kind === 'door' || piece.kind === 'support' || piece.kind === 'canopy' || piece.kind === 'partition') {
      ids.add(piece.id)
    }
    if (
      piece.id === 'hydrant' ||
      piece.id === 'grocery-produce' ||
      piece.id === 'bus-stop' ||
      piece.id === 'lamp-central' ||
      /^(tree|column)-/.test(piece.id)
    ) {
      ids.add(piece.id)
    }
  }
  if (sectorIds.has('grocery')) ids.add('stock')
  if (sectorIds.has('laundry')) {
    ids.add('washroom')
    ids.add('washer')
  }
  if (sectorIds.has('apartment')) ids.add('living')
  return [...ids].sort()
}

function compileGlobPattern(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`)
}

/**
 * Resolve `manifest.replacedAssemblyPatterns` (glob `*` / `?` or literal assembly IDs)
 * against concrete legacy assembly IDs present on `block`.
 */
export function resolveReplacedAssemblyIds(
  patterns: readonly string[],
  block: Block,
  knownAssemblyIds?: readonly string[],
): string[] {
  const candidates = knownAssemblyIds ? [...new Set(knownAssemblyIds)] : collectLegacyAssemblyIds(block)
  const positive: RegExp[] = []
  const negative: RegExp[] = []
  for (const raw of patterns) {
    if (typeof raw !== 'string' || raw.length === 0) continue
    if (raw.startsWith('!')) {
      negative.push(compileGlobPattern(raw.slice(1)))
    } else {
      positive.push(compileGlobPattern(raw))
    }
  }
  const matched = new Set<string>()
  for (const id of candidates) {
    if (positive.some(rx => rx.test(id)) && !negative.some(rx => rx.test(id))) {
      matched.add(id)
    }
  }
  return [...matched].sort()
}

// ---------------------------------------------------------------------------
// Enriched Block / Sector / Portal / Piece context construction
// ---------------------------------------------------------------------------

function unit2d(dx: number, dz: number): [number, number] {
  const l = Math.hypot(dx, dz)
  if (l <= 1e-12) return [0, -1]
  return [dx / l, dz / l]
}

function floorAtSector(s: Sector, [x, z]: Point): number {
  const p0 = s.loop[0]
  if (!p0 || !s.slope) return s.floor
  return s.floor + s.slope[0] * (x - p0[0]) + s.slope[1] * (z - p0[1])
}

function ceilingAtSector(s: Sector, [x, z]: Point): number {
  const p0 = s.loop[0]
  if (!p0 || !s.ceilingSlope) return s.ceiling
  return s.ceiling + s.ceilingSlope[0] * (x - p0[0]) + s.ceilingSlope[1] * (z - p0[1])
}

function pointInLoopXZ(loop: Point[], x: number, z: number): boolean {
  let odd = false
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i]!
    const b = loop[j]!
    if ((a[1] > z) !== (b[1] > z) && x < a[0] + ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1])) {
      odd = !odd
    }
  }
  return odd
}

function makeFrontFacing(
  side: FrontFacing['side'],
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
): FrontFacing {
  const cx = (x0 + x1) * 0.5
  const cy = (y0 + y1) * 0.5
  const cz = (z0 + z1) * 0.5
  let axis: 'x' | 'z'
  let sign: -1 | 1
  let nx = 0
  let nz = 0
  let fx = cx
  let fz = cz
  switch (side) {
    case '-z':
      axis = 'z'
      sign = -1
      nz = -1
      fz = z0
      break
    case '+z':
      axis = 'z'
      sign = 1
      nz = 1
      fz = z1
      break
    case '-x':
      axis = 'x'
      sign = -1
      nx = -1
      fx = x0
      break
    case '+x':
      axis = 'x'
      sign = 1
      nx = 1
      fx = x1
      break
  }
  return {
    side,
    axis,
    sign,
    nx,
    ny: 0,
    nz,
    normal: [nx, 0, nz],
    x: fx,
    y: cy,
    z: fz,
    0: nx,
    1: 0,
    2: nz,
  }
}

function attachLookupProps<T extends { id: string }>(arr: T[], byId: Record<string, T>): T[] & Record<string, T> {
  const out = arr as T[] & Record<string, T>
  for (const item of arr) {
    if (
      !FORBIDDEN_PROPS.has(item.id) &&
      !(item.id in Array.prototype) &&
      !/^\d+$/.test(item.id)
    ) {
      Object.defineProperty(out, item.id, {
        value: item,
        enumerable: false,
        configurable: true,
        writable: true,
      })
      byId[item.id] = item
    } else {
      byId[item.id] = item
    }
  }
  return out
}

interface BuildContextResult {
  block: EnrichedBlock
  enrichedPieceSet: WeakSet<object>
}

function buildEnrichedBlock(rawBlock: Block): BuildContextResult {
  const sectorMap: Record<string, EnrichedSector> = {}
  const portalMap: Record<string, EnrichedPortal> = {}
  const pieceMap: Record<string, EnrichedPiece> = {}
  const enrichedPieceSet = new WeakSet<object>()

  const sectorsList: EnrichedSector[] = rawBlock.sectors.map(s => {
    const xs = s.loop.map(p => p[0])
    const zs = s.loop.map(p => p[1])
    const x0 = Math.min(...xs)
    const x1 = Math.max(...xs)
    const z0 = Math.min(...zs)
    const z1 = Math.max(...zs)
    const y0 = Math.min(s.floor, ...s.loop.map(p => floorAtSector(s, p)))
    const y1 = Math.max(s.ceiling, ...s.loop.map(p => ceilingAtSector(s, p)))
    const frontSide: FrontFacing['side'] = s.id === 'backshops' || s.id === 'backshops-east' ? '+z' : '-z'
    const enriched: EnrichedSector = {
      ...s,
      layer: sectorLayer(s, usesOrchard(rawBlock)),
      x0,
      y0,
      z0,
      x1,
      y1,
      z1,
      w: x1 - x0,
      h: y1 - y0,
      d: z1 - z0,
      cx: (x0 + x1) * 0.5,
      cy: (y0 + y1) * 0.5,
      cz: (z0 + z1) * 0.5,
      front: makeFrontFacing(frontSide, x0, y0, z0, x1, y1, z1),
      pieces: [],
      portals: [],
    }
    sectorMap[s.id] = enriched
    return enriched
  })

  const portalByPieceId = new Map<string, EnrichedPortal>()

  const portalsList: EnrichedPortal[] = rawBlock.portals.map(p => {
    const x0 = Math.min(p.a[0], p.b[0])
    const x1 = Math.max(p.a[0], p.b[0])
    const z0 = Math.min(p.a[1], p.b[1])
    const z1 = Math.max(p.a[1], p.b[1])
    const y0 = p.bottom
    const y1 = p.top
    const dx = p.b[0] - p.a[0]
    const dz = p.b[1] - p.a[1]
    const span = Math.hypot(dx, dz)
    const axis: 'x' | 'z' = Math.abs(dx) >= Math.abs(dz) ? 'x' : 'z'
    const fromSec = sectorMap[p.from]
    const toSec = sectorMap[p.to]
    const ownerSec =
      fromSec?.kind === 'outside' && toSec && toSec.kind !== 'outside' ? toSec : (fromSec ?? toSec)
    let [nx, nz] = unit2d(-dz, dx)
    if (fromSec) {
      const mx = (x0 + x1) * 0.5
      const mz = (z0 + z1) * 0.5
      if ((fromSec.cx - mx) * nx + (fromSec.cz - mz) * nz < 0) {
        nx = -nx
        nz = -nz
      }
    }
    const side: FrontFacing['side'] =
      Math.abs(nz) >= Math.abs(nx) ? (nz >= 0 ? '+z' : '-z') : nx >= 0 ? '+x' : '-x'
    const enriched: EnrichedPortal = {
      ...p,
      sill: p.sill ?? 0,
      height: p.height ?? (p.top - p.bottom),
      piece: p.piece ?? '',
      pieceId: p.piece ?? '',
      masked: p.masked ?? false,
      sector: ownerSec?.id ?? p.from,
      layer: ownerSec ? ownerSec.layer : 0,
      x0,
      y0,
      z0,
      x1,
      y1,
      z1,
      w: x1 - x0,
      h: y1 - y0,
      d: z1 - z0,
      span,
      axis,
      cx: (x0 + x1) * 0.5,
      cy: (y0 + y1) * 0.5,
      cz: (z0 + z1) * 0.5,
      front: makeFrontFacing(side, x0, y0, z0, x1, y1, z1),
    }
    portalMap[p.id] = enriched
    if (p.piece) portalByPieceId.set(p.piece, enriched)
    if (fromSec) fromSec.portals.push(enriched)
    if (toSec && toSec !== fromSec) toSec.portals.push(enriched)
    return enriched
  })

  const piecesList: EnrichedPiece[] = rawBlock.pieces.map(pc => {
    const x0 = Math.min(pc.bounds[0], pc.bounds[3])
    const x1 = Math.max(pc.bounds[0], pc.bounds[3])
    const y0 = Math.min(pc.bounds[1], pc.bounds[4])
    const y1 = Math.max(pc.bounds[1], pc.bounds[4])
    const z0 = Math.min(pc.bounds[2], pc.bounds[5])
    const z1 = Math.max(pc.bounds[2], pc.bounds[5])
    const cx = (x0 + x1) * 0.5
    const cy = (y0 + y1) * 0.5
    const cz = (z0 + z1) * 0.5

    let ownerSec: EnrichedSector | undefined = sectorMap[pc.region]
    if (!ownerSec || ownerSec.region !== pc.region) {
      const inRegion = sectorsList.filter(s => s.region === pc.region)
      ownerSec =
        inRegion.find(
          s => pointInLoopXZ(s.loop, cx, cz) && y1 >= s.y0 - 0.15 && y0 <= s.y1 + 0.15,
        ) ??
        inRegion.find(s => pointInLoopXZ(s.loop, cx, cz)) ??
        inRegion[0] ??
        ownerSec
    }

    let frontSide: FrontFacing['side'] = '-z'
    const linkedPortal = portalByPieceId.get(pc.id)
    if (linkedPortal) {
      frontSide = linkedPortal.front.side
    } else if (ownerSec && (ownerSec.kind === 'interior' || ownerSec.kind === 'step')) {
      const distBackZ = Math.abs(ownerSec.z1 - z1)
      const distFrontZ = Math.abs(z0 - ownerSec.z0)
      const distWestX = Math.abs(x0 - ownerSec.x0)
      const distEastX = Math.abs(ownerSec.x1 - x1)
      const threshold = 0.65
      const minWall = Math.min(distBackZ, distFrontZ, distWestX, distEastX)
      if (minWall <= threshold) {
        if (minWall === distBackZ) frontSide = '-z'
        else if (minWall === distFrontZ) frontSide = '+z'
        else if (minWall === distWestX) frontSide = '+x'
        else frontSide = '-x'
      }
    }

    const pivot: [number, number, number] = pc.pivot
      ? [pc.pivot[0], pc.pivot[1], pc.pivot[2]]
      : [cx, cy, cz]
    const front = makeFrontFacing(frontSide, x0, y0, z0, x1, y1, z1)

    const enriched: EnrichedPiece = {
      ...pc,
      support: pc.support ?? '',
      hasPivot: pc.pivot !== undefined,
      pivot,
      pivotX: pivot[0],
      pivotY: pivot[1],
      pivotZ: pivot[2],
      cells: pc.cells ? pc.cells.map(c => [...c] as Bounds) : [],
      sector: ownerSec?.id ?? pc.region,
      layer: ownerSec ? ownerSec.layer : 0,
      x0,
      y0,
      z0,
      x1,
      y1,
      z1,
      w: x1 - x0,
      h: y1 - y0,
      d: z1 - z0,
      cx,
      cy,
      cz,
      front,
      frontSide: front.side,
      frontNormal: front.normal,
    }
    enrichedPieceSet.add(enriched)
    if (ownerSec) ownerSec.pieces.push(enriched)
    return enriched
  })

  let bx0 = Infinity
  let by0 = Infinity
  let bz0 = Infinity
  let bx1 = -Infinity
  let by1 = -Infinity
  let bz1 = -Infinity
  for (const s of sectorsList) {
    if (s.x0 < bx0) bx0 = s.x0
    if (s.y0 < by0) by0 = s.y0
    if (s.z0 < bz0) bz0 = s.z0
    if (s.x1 > bx1) bx1 = s.x1
    if (s.y1 > by1) by1 = s.y1
    if (s.z1 > bz1) bz1 = s.z1
  }
  for (const p of piecesList) {
    if (p.x0 < bx0) bx0 = p.x0
    if (p.y0 < by0) by0 = p.y0
    if (p.z0 < bz0) bz0 = p.z0
    if (p.x1 > bx1) bx1 = p.x1
    if (p.y1 > by1) by1 = p.y1
    if (p.z1 > bz1) bz1 = p.z1
  }
  if (!Number.isFinite(bx0)) {
    bx0 = 0
    by0 = 0
    bz0 = 0
    bx1 = 0
    by1 = 0
    bz1 = 0
  }

  const sectors = attachLookupProps(sectorsList, sectorMap)
  const portals = attachLookupProps(portalsList, portalMap)
  const pieces = attachLookupProps(piecesList, pieceMap)

  const sidewalkSec = sectorMap.sidewalk
  const grocerySec = sectorMap.grocery
  const canopyPiece = pieceMap.canopy

  const block: EnrichedBlock = {
    ...rawBlock,
    sectors,
    portals,
    pieces,
    sectorMap,
    portalMap,
    pieceMap,
    x0: bx0,
    y0: by0,
    z0: bz0,
    x1: bx1,
    y1: by1,
    z1: bz1,
    w: bx1 - bx0,
    h: by1 - by0,
    d: bz1 - bz0,
    cx: (bx0 + bx1) * 0.5,
    cy: (by0 + by1) * 0.5,
    cz: (bz0 + bz1) * 0.5,
    front: sidewalkSec ? sidewalkSec.z1 : 4,
    groceryFloor: grocerySec ? grocerySec.floor : 0.12,
    awningDepth: canopyPiece ? canopyPiece.d : 1.6,
  }

  return { block, enrichedPieceSet }
}

// ---------------------------------------------------------------------------
// Blueprint execution engine
// ---------------------------------------------------------------------------

interface GroupContext {
  id: string
  sector: string
  layer: number
  role: 'outside' | 'inside'
  assembly: string
  pieceId?: string
  hasExplicitPieceId: boolean
  finish?: SolidFinish
  tint?: number
  opacity?: number
  emissive?: number
  label?: SignLabelSpec
}

interface ExecContext {
  builder: AnatomyBuilder
  palette: Record<string, number>
  prefabs: PrefabMap
  rootScope: Scope
  enrichedPieceSet: WeakSet<object>
  group: GroupContext | null
  activePieceId?: string
}

const STRING_PARAM_KEYS = new Set([
  'axis',
  'faceAxis',
  'slopeAxis',
  'finish',
  'boltFinish',
  'role',
  'contact',
  'name',
  'id',
  'groupId',
  'sector',
  'assembly',
  'pieceId',
  'text',
  'signText',
])

const VALID_ROLES = new Set(['outside', 'inside'])
const VALID_AXES = new Set(['x', 'y', 'z'])
const VALID_CONTACTS = new Set(['ground', 'wall', 'ceiling', 'support', 'opening', 'rail', 'rotor'])

function isStringLiteralParamDefault(val: unknown): boolean {
  if (typeof val !== 'string') return false
  const s = val.trim()
  if (s === 'x' || s === 'y' || s === 'z') return true
  if (SOLID_FINISHES.has(s as SolidFinish)) return true
  if (VALID_ROLES.has(s) || VALID_CONTACTS.has(s)) return true
  if (s.includes('${') || s.startsWith('#') || s.startsWith('$') || s.startsWith('@')) return false
  try {
    compileExpr(s)
    // A single uppercase/non-math label string like "CAFE" or "SIGN" is a literal text default
    return /^[A-Z][A-Z0-9 _-]*$/.test(s)
  } catch {
    return true
  }
}

function resolveBindingValue(
  key: string,
  raw: unknown,
  scope: Scope,
  palette: Record<string, number>,
  forceStringLiteral = false,
): unknown {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new Error(`Non-finite binding value for "${key}": ${raw}`)
    return raw
  }
  if (typeof raw === 'boolean') return raw ? 1 : 0
  if (Array.isArray(raw)) {
    return raw.map((item, idx) => resolveBindingValue(`${key}[${idx}]`, item, scope, palette, false))
  }
  if (typeof raw === 'object' && raw !== null) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(raw)) {
      out[k] = resolveBindingValue(k, v, scope, palette, false)
    }
    return out
  }
  if (typeof raw === 'string') {
    const s = raw.trim()
    if (s.startsWith('@') && /^@[a-zA-Z_][a-zA-Z0-9_]*$/.test(s)) {
      return lookupScope(scope, s.slice(1), raw)
    }
    if (/^\$[a-zA-Z_][a-zA-Z0-9_-]*$/.test(s)) {
      const pKey = s.slice(1)
      if (Object.hasOwn(palette, pKey)) return palette[pKey]!
      throw new Error(`Unknown palette key "${s}" in binding "${key}"`)
    }
    if (/^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.test(s)) {
      return parseHexColor(s)
    }
    if (raw.includes('${')) {
      return expandTemplate(raw, scope)
    }
    if (forceStringLiteral || STRING_PARAM_KEYS.has(key)) {
      return raw
    }
    if (SOLID_FINISHES.has(s as SolidFinish)) {
      return s
    }
    return evalAst(compileExpr(s), scope, s)
  }
  return raw
}

function createChildScope(parent: Scope): Scope {
  return Object.create(parent) as Scope
}

function setScopeVar(scope: Scope, key: string, value: unknown): void {
  if (FORBIDDEN_PROPS.has(key)) {
    throw new Error(`Disallowed variable name "${key}"`)
  }
  Object.defineProperty(scope, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

function evalArrayLike(val: unknown, scope: Scope, label: string): unknown[] {
  if (Array.isArray(val)) return val
  if (typeof val === 'string') {
    const resolved = evalAst(compileExpr(val), scope, val)
    if (Array.isArray(resolved)) return resolved
    throw new Error(`${label} expression "${val}" must resolve to an array, got ${formatValue(resolved)}`)
  }
  throw new Error(`${label} must be an array or expression, got ${formatValue(val)}`)
}

function evalVec2(val: unknown, scope: Scope, label = 'vec2'): [number, number] {
  const arr = evalArrayLike(val, scope, label)
  if (arr.length < 2) throw new Error(`${label} requires 2 elements, got ${arr.length}`)
  return [evalExpr(arr[0] as ExprNum, scope), evalExpr(arr[1] as ExprNum, scope)]
}

function evalVec3(val: unknown, scope: Scope, label = 'vec3'): Vec3 {
  const arr = evalArrayLike(val, scope, label)
  if (arr.length < 3) throw new Error(`${label} requires 3 elements, got ${arr.length}`)
  return [
    evalExpr(arr[0] as ExprNum, scope),
    evalExpr(arr[1] as ExprNum, scope),
    evalExpr(arr[2] as ExprNum, scope),
  ]
}

function evalBounds(
  node: {
    bounds?: readonly ExprNum[] | string
    x0?: ExprNum
    y0?: ExprNum
    z0?: ExprNum
    x1?: ExprNum
    y1?: ExprNum
    z1?: ExprNum
  },
  scope: Scope,
  op: string,
): Bounds {
  if (node.bounds !== undefined) {
    const arr = evalArrayLike(node.bounds, scope, `${op}.bounds`)
    if (arr.length !== 6) throw new Error(`${op}.bounds must have 6 elements, got ${arr.length}`)
    return [
      evalExpr(arr[0] as ExprNum, scope),
      evalExpr(arr[1] as ExprNum, scope),
      evalExpr(arr[2] as ExprNum, scope),
      evalExpr(arr[3] as ExprNum, scope),
      evalExpr(arr[4] as ExprNum, scope),
      evalExpr(arr[5] as ExprNum, scope),
    ]
  }
  if (
    node.x0 !== undefined &&
    node.y0 !== undefined &&
    node.z0 !== undefined &&
    node.x1 !== undefined &&
    node.y1 !== undefined &&
    node.z1 !== undefined
  ) {
    return [
      evalExpr(node.x0, scope),
      evalExpr(node.y0, scope),
      evalExpr(node.z0, scope),
      evalExpr(node.x1, scope),
      evalExpr(node.y1, scope),
      evalExpr(node.z1, scope),
    ]
  }
  throw new Error(`${op} requires "bounds" [x0,y0,z0,x1,y1,z1] or explicit x0,y0,z0,x1,y1,z1`)
}

function evalHole(val: unknown, scope: Scope): [number, number, number, number] {
  const arr = evalArrayLike(val, scope, 'panelWithHole.hole')
  if (arr.length !== 4) throw new Error(`panelWithHole.hole must have 4 elements, got ${arr.length}`)
  return [
    evalExpr(arr[0] as ExprNum, scope),
    evalExpr(arr[1] as ExprNum, scope),
    evalExpr(arr[2] as ExprNum, scope),
    evalExpr(arr[3] as ExprNum, scope),
  ]
}

function evalLabel(raw: BlueprintLabelSpec, scope: Scope, palette: Record<string, number>): SignLabelSpec {
  return {
    text: resolveParamString(raw.text, scope),
    fg: resolveColor(raw.fg, scope, palette),
  }
}

function resolveStyle(
  node: PrimitiveStyleFields,
  ctx: ExecContext,
  scope: Scope,
  inheritGroupLabel = false,
): StyleSpec {
  const g = ctx.group
  const st = node.style
  const sectorRaw = st?.sector ?? node.sector ?? g?.sector
  if (!sectorRaw) {
    throw new Error(`Primitive "${(node as { op?: string }).op ?? 'unknown'}" requires an active group or explicit "sector"`)
  }
  const sector = resolveParamString(sectorRaw, scope)

  const layerRaw = st?.layer ?? node.layer ?? g?.layer
  if (layerRaw === undefined) {
    throw new Error(`Primitive "${(node as { op?: string }).op ?? 'unknown'}" requires an active group or explicit "layer"`)
  }
  const layer = evalExpr(layerRaw, scope)

  const roleRaw = st?.role ?? node.role ?? g?.role ?? 'outside'
  const role = resolveParamString(roleRaw, scope)
  if (role !== 'outside' && role !== 'inside') {
    throw new Error(`Invalid group/style role "${role}" (expected "outside" or "inside")`)
  }

  const finishRaw = st?.finish ?? node.finish ?? g?.finish
  if (finishRaw === undefined) {
    throw new Error(`Primitive in group "${g?.id ?? sector}" requires "finish" (style.finish or inline finish)`)
  }
  const finish = resolveFinish(finishRaw, scope)

  const tintRaw = st?.tint ?? node.tint ?? g?.tint
  if (tintRaw === undefined) {
    throw new Error(`Primitive in group "${g?.id ?? sector}" requires "tint" (style.tint or inline tint)`)
  }
  const tint = resolveColor(tintRaw, scope, ctx.palette)

  const opacityRaw = st?.opacity ?? node.opacity ?? g?.opacity
  const opacity = opacityRaw !== undefined ? evalExpr(opacityRaw, scope) : undefined

  const emissiveRaw = st?.emissive ?? node.emissive ?? g?.emissive
  const emissive = emissiveRaw !== undefined ? evalExpr(emissiveRaw, scope) : undefined

  const rawPieceId =
    st?.pieceId !== undefined
      ? st.pieceId
      : node.pieceId !== undefined
        ? node.pieceId
        : g?.hasExplicitPieceId
          ? g.pieceId
          : (ctx.activePieceId ?? g?.pieceId)
  const pieceIdExpanded = rawPieceId !== undefined ? resolveParamString(rawPieceId, scope) : undefined
  const pieceId = pieceIdExpanded && pieceIdExpanded.length > 0 ? pieceIdExpanded : undefined

  const idRaw = st?.id ?? node.groupId ?? g?.id
  const id = idRaw !== undefined ? resolveParamString(idRaw, scope) : undefined

  const rawLabel = st?.label ?? node.label ?? (inheritGroupLabel ? g?.label : undefined)
  const label = rawLabel ? evalLabel(rawLabel, scope, ctx.palette) : undefined

  return {
    sector,
    layer,
    role,
    finish,
    tint,
    ...(opacity !== undefined ? { opacity } : {}),
    ...(emissive !== undefined ? { emissive } : {}),
    ...(pieceId !== undefined ? { pieceId } : {}),
    ...(id !== undefined ? { id } : {}),
    ...(label !== undefined ? { label } : {}),
  }
}

function resolvePartMeta(node: PrimitiveStyleFields, style: StyleSpec, ctx: ExecContext, scope: Scope): PartMeta | undefined {
  const r = node.record
  const nameRaw = node.name ?? r?.name
  const contactRaw = node.contact ?? r?.contact
  const expectedYRaw = node.expectedY ?? r?.expectedY
  const expectedZRaw = node.expectedZ ?? r?.expectedZ
  const assemblyRaw = node.assembly ?? r?.assembly
  const sectorRaw = node.sector ?? r?.sector
  const pieceIdRaw = node.pieceId ?? r?.pieceId

  if (
    nameRaw === undefined &&
    contactRaw === undefined &&
    expectedYRaw === undefined &&
    expectedZRaw === undefined
  ) {
    return undefined
  }

  const assembly =
    assemblyRaw !== undefined
      ? resolveParamString(assemblyRaw, scope)
      : (ctx.group?.assembly ?? ctx.group?.id ?? style.id ?? style.sector)
  const sector = sectorRaw !== undefined ? resolveParamString(sectorRaw, scope) : style.sector
  const name =
    nameRaw !== undefined
      ? resolveParamString(nameRaw, scope)
      : `${assembly}:${(node as { op?: string }).op ?? 'part'}`

  const pieceId =
    pieceIdRaw !== undefined
      ? resolveParamString(pieceIdRaw, scope)
      : style.pieceId

  let contact: AnatomyPartRecord['contact'] | undefined
  if (contactRaw !== undefined) {
    const c = resolveParamString(contactRaw, scope)
    if (!VALID_CONTACTS.has(c)) {
      throw new Error(`Invalid contact type "${c}" on part "${name}"`)
    }
    contact = c as AnatomyPartRecord['contact']
  }

  return {
    name,
    assembly,
    sector,
    ...(pieceId !== undefined && pieceId.length > 0 ? { pieceId } : {}),
    ...(contact !== undefined ? { contact } : {}),
    ...(expectedYRaw !== undefined ? { expectedY: evalExpr(expectedYRaw, scope) } : {}),
    ...(expectedZRaw !== undefined ? { expectedZ: evalExpr(expectedZRaw, scope) } : {}),
  }
}

function maybeRecordBounds(
  builder: AnatomyBuilder,
  record: PartMeta | undefined,
  bounds: Bounds,
): void {
  if (!record) return
  builder.recordPart({
    name: record.name,
    assembly: record.assembly,
    sector: record.sector ?? '',
    ...(record.pieceId !== undefined ? { pieceId: record.pieceId } : {}),
    bounds: [
      Math.min(bounds[0], bounds[3]),
      Math.min(bounds[1], bounds[4]),
      Math.min(bounds[2], bounds[5]),
      Math.max(bounds[0], bounds[3]),
      Math.max(bounds[1], bounds[4]),
      Math.max(bounds[2], bounds[5]),
    ],
    ...(record.contact !== undefined ? { contact: record.contact } : {}),
    ...(record.expectedY !== undefined ? { expectedY: record.expectedY } : {}),
    ...(record.expectedZ !== undefined ? { expectedZ: record.expectedZ } : {}),
  })
}

function resolveOptionalStyleSpec(
  raw: BlueprintStyleSpec | undefined,
  base: StyleSpec,
  ctx: ExecContext,
  scope: Scope,
): StyleSpec | undefined {
  if (!raw) return undefined
  return {
    sector: raw.sector !== undefined ? resolveParamString(raw.sector, scope) : base.sector,
    layer: raw.layer !== undefined ? evalExpr(raw.layer, scope) : base.layer,
    role: raw.role !== undefined ? (resolveParamString(raw.role, scope) as 'outside' | 'inside') : base.role,
    finish: raw.finish !== undefined ? resolveFinish(raw.finish, scope) : base.finish,
    tint: raw.tint !== undefined ? resolveColor(raw.tint, scope, ctx.palette) : base.tint,
    ...(raw.opacity !== undefined
      ? { opacity: evalExpr(raw.opacity, scope) }
      : base.opacity !== undefined
        ? { opacity: base.opacity }
        : {}),
    ...(raw.emissive !== undefined
      ? { emissive: evalExpr(raw.emissive, scope) }
      : base.emissive !== undefined
        ? { emissive: base.emissive }
        : {}),
    ...(raw.pieceId !== undefined
      ? { pieceId: resolveParamString(raw.pieceId, scope) }
      : base.pieceId !== undefined
        ? { pieceId: base.pieceId }
        : {}),
    ...(raw.id !== undefined
      ? { id: resolveParamString(raw.id, scope) }
      : base.id !== undefined
        ? { id: base.id }
        : {}),
    ...(raw.label !== undefined ? { label: evalLabel(raw.label, scope, ctx.palette) } : {}),
  }
}

function execGroup(node: GroupSpec, scope: Scope, ctx: ExecContext): void {
  if (node.when !== undefined && !evalTruth(node.when, scope)) return
  const id = resolveParamString(node.id, scope)
  const sector = resolveParamString(node.sector, scope)
  const layer = evalExpr(node.layer, scope)
  const roleStr = node.role !== undefined ? resolveParamString(node.role, scope) : 'outside'
  if (roleStr !== 'outside' && roleStr !== 'inside') {
    throw new Error(`Group "${id}" has invalid role "${roleStr}"`)
  }
  const assembly = node.assembly !== undefined ? resolveParamString(node.assembly, scope) : id
  const hasExplicitPieceId = node.pieceId !== undefined
  const pieceIdRaw = hasExplicitPieceId ? resolveParamString(node.pieceId, scope) : (ctx.activePieceId ?? ctx.group?.pieceId)
  const pieceId = pieceIdRaw && pieceIdRaw.length > 0 ? pieceIdRaw : undefined

  const finish = node.finish !== undefined ? resolveFinish(node.finish, scope) : ctx.group?.finish
  const tint = node.tint !== undefined ? resolveColor(node.tint, scope, ctx.palette) : ctx.group?.tint
  const opacity = node.opacity !== undefined ? evalExpr(node.opacity, scope) : ctx.group?.opacity
  const emissive = node.emissive !== undefined ? evalExpr(node.emissive, scope) : ctx.group?.emissive
  const label = node.label !== undefined ? evalLabel(node.label, scope, ctx.palette) : undefined

  const nextGroup: GroupContext = {
    id,
    sector,
    layer,
    role: roleStr,
    assembly,
    hasExplicitPieceId: hasExplicitPieceId || Boolean(ctx.group?.hasExplicitPieceId),
    ...(pieceId !== undefined ? { pieceId } : {}),
    ...(finish !== undefined ? { finish } : {}),
    ...(tint !== undefined ? { tint } : {}),
    ...(opacity !== undefined ? { opacity } : {}),
    ...(emissive !== undefined ? { emissive } : {}),
    ...(label !== undefined ? { label } : {}),
  }
  execNodes(node.body, scope, { ...ctx, group: nextGroup })
}

function execNodes(nodes: readonly BlueprintNode[], parentScope: Scope, ctx: ExecContext): void {
  const scope = createChildScope(parentScope)
  for (const node of nodes) {
    execNode(node, scope, ctx)
  }
}

function execNode(node: BlueprintNode, scope: Scope, ctx: ExecContext): void {
  const op = node.op ?? 'group'
  if (op === 'group') {
    execGroup(node as GroupSpec, scope, ctx)
    return
  }

  switch (op) {
    case 'let': {
      const letNode = node as LetNode
      const targetScope = letNode.body ? createChildScope(scope) : scope
      for (const [key, rawVal] of Object.entries(letNode.vars)) {
        setScopeVar(targetScope, key, resolveBindingValue(key, rawVal, targetScope, ctx.palette))
      }
      if (letNode.body) {
        execNodes(letNode.body, targetScope, ctx)
      }
      return
    }

    case 'if': {
      const ifNode = node as IfNode
      if (evalTruth(ifNode.test, scope)) {
        execNodes(ifNode.then, scope, ctx)
      } else if (ifNode.else) {
        execNodes(ifNode.else, scope, ctx)
      }
      return
    }

    case 'repeat': {
      const rep = node as RepeatNode
      const step = rep.step !== undefined ? evalExpr(rep.step, scope) : 1
      if (step === 0) throw new Error(`repeat "${rep.var}" step cannot be 0`)
      const start = rep.from !== undefined ? evalExpr(rep.from, scope) : 0
      const maxIters = 100_000

      if (rep.count !== undefined) {
        const count = Math.floor(evalExpr(rep.count, scope))
        if (count > maxIters) throw new Error(`repeat count ${count} exceeds ${maxIters}`)
        for (let idx = 0; idx < count; idx++) {
          const iterScope = createChildScope(scope)
          setScopeVar(iterScope, rep.var, start + idx * step)
          if (rep.indexAs) setScopeVar(iterScope, rep.indexAs, idx)
          execNodes(rep.body, iterScope, ctx)
        }
        return
      }

      if (rep.to === undefined && rep.toInclusive === undefined) {
        throw new Error(`repeat "${rep.var}" requires either "count", "to", or "toInclusive"`)
      }
      const inclusive = rep.toInclusive !== undefined
      const end = evalExpr((rep.toInclusive ?? rep.to)!, scope)
      for (let idx = 0; ; idx++) {
        if (idx >= maxIters) throw new Error(`repeat "${rep.var}" exceeded ${maxIters} iterations`)
        const val = start + idx * step
        const active = inclusive
          ? (step > 0 ? val <= end + 1e-9 : val >= end - 1e-9)
          : (step > 0 ? val < end - 1e-9 : val > end + 1e-9)
        if (!active) break
        const iterScope = createChildScope(scope)
        setScopeVar(iterScope, rep.var, val)
        if (rep.indexAs) setScopeVar(iterScope, rep.indexAs, idx)
        execNodes(rep.body, iterScope, ctx)
      }
      return
    }

    case 'forEach': {
      const fe = node as ForEachNode
      const items = evalArrayLike(fe.in, scope, 'forEach.in')
      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx]
        const iterScope = createChildScope(scope)
        setScopeVar(iterScope, fe.as, item)
        if (fe.indexAs) setScopeVar(iterScope, fe.indexAs, idx)
        if (fe.where !== undefined && !evalTruth(fe.where, iterScope)) continue
        const isPiece = typeof item === 'object' && item !== null && ctx.enrichedPieceSet.has(item)
        const nextCtx: ExecContext = isPiece
          ? { ...ctx, activePieceId: (item as EnrichedPiece).id }
          : ctx
        execNodes(fe.body, iterScope, nextCtx)
      }
      return
    }

    case 'use': {
      const useNode = node as UseNode
      const prefab = ctx.prefabs[useNode.prefab]
      if (!prefab) {
        throw new Error(`Unknown prefab "${useNode.prefab}" (available: ${Object.keys(ctx.prefabs).slice(0, 20).join(', ')})`)
      }
      const prefabScope = createChildScope(ctx.rootScope)
      const params = prefab.params ?? {}
      const overrides = useNode.with ?? {}

      // Evaluate caller overrides in caller scope first so derived defaults see caller args
      for (const [k, rawVal] of Object.entries(overrides)) {
        const defaultIsStr = k in params && isStringLiteralParamDefault(params[k])
        setScopeVar(prefabScope, k, resolveBindingValue(k, rawVal, scope, ctx.palette, defaultIsStr))
      }
      for (const [k, rawDefault] of Object.entries(params)) {
        if (Object.hasOwn(prefabScope, k)) continue
        const defaultIsStr = isStringLiteralParamDefault(rawDefault)
        setScopeVar(prefabScope, k, resolveBindingValue(k, rawDefault, prefabScope, ctx.palette, defaultIsStr))
      }
      execNodes(prefab.body, prefabScope, ctx)
      return
    }

    case 'recordPart': {
      const rp = node as RecordPartNode
      if (rp.when !== undefined && !evalTruth(rp.when, scope)) return
      const bArr = evalArrayLike(rp.bounds, scope, 'recordPart.bounds')
      if (bArr.length !== 6) throw new Error(`recordPart.bounds must have 6 elements, got ${bArr.length}`)
      const bounds: Bounds = [
        evalExpr(bArr[0] as ExprNum, scope),
        evalExpr(bArr[1] as ExprNum, scope),
        evalExpr(bArr[2] as ExprNum, scope),
        evalExpr(bArr[3] as ExprNum, scope),
        evalExpr(bArr[4] as ExprNum, scope),
        evalExpr(bArr[5] as ExprNum, scope),
      ]
      const assembly = rp.assembly !== undefined
        ? resolveParamString(rp.assembly, scope)
        : (ctx.group?.assembly ?? ctx.group?.id ?? '')
      const sector = rp.sector !== undefined
        ? resolveParamString(rp.sector, scope)
        : (ctx.group?.sector ?? '')
      if (!assembly || !sector) {
        throw new Error('recordPart requires "assembly" and "sector" (directly or from enclosing group)')
      }
      const name = rp.name !== undefined ? resolveParamString(rp.name, scope) : `${assembly}:part`
      const pieceIdRaw = rp.pieceId !== undefined
        ? resolveParamString(rp.pieceId, scope)
        : (ctx.group?.hasExplicitPieceId ? ctx.group.pieceId : (ctx.activePieceId ?? ctx.group?.pieceId))
      const pieceId = pieceIdRaw && pieceIdRaw.length > 0 ? pieceIdRaw : undefined
      let contact: AnatomyPartRecord['contact'] | undefined
      if (rp.contact !== undefined) {
        const c = resolveParamString(rp.contact, scope)
        if (!VALID_CONTACTS.has(c)) throw new Error(`Invalid contact "${c}" on recordPart "${name}"`)
        contact = c as AnatomyPartRecord['contact']
      }
      ctx.builder.recordPart({
        name,
        assembly,
        sector,
        ...(pieceId !== undefined ? { pieceId } : {}),
        bounds,
        ...(contact !== undefined ? { contact } : {}),
        ...(rp.expectedY !== undefined ? { expectedY: evalExpr(rp.expectedY, scope) } : {}),
        ...(rp.expectedZ !== undefined ? { expectedZ: evalExpr(rp.expectedZ, scope) } : {}),
      })
      return
    }
  }

  // Geometric primitives
  const prim = node as PrimitiveStyleFields
  if (prim.when !== undefined && !evalTruth(prim.when, scope)) return

  const style = resolveStyle(prim, ctx, scope, op === 'signPlaque')
  const record = resolvePartMeta(prim, style, ctx, scope)

  switch (op) {
    case 'box': {
      const b = evalBounds(node as BoxNode, scope, 'box')
      ctx.builder.box(b, style, record)
      return
    }

    case 'beveledBox': {
      const n = node as BeveledBoxNode
      const b = evalBounds(n, scope, 'beveledBox')
      const bevel = evalExpr(n.bevel, scope)
      ctx.builder.beveledBox(b, bevel, style, record)
      return
    }

    case 'frame': {
      const n = node as FrameNode
      const thickness = evalExpr(n.thickness, scope)
      if (n.bounds !== undefined) {
        const b = evalBounds(n, scope, 'frame')
        ctx.builder.frame(b[0], b[1], b[3], b[4], b[2], b[5], thickness, style, record)
      } else if (
        n.x0 !== undefined &&
        n.y0 !== undefined &&
        n.x1 !== undefined &&
        n.y1 !== undefined &&
        n.z0 !== undefined &&
        n.z1 !== undefined
      ) {
        ctx.builder.frame(
          evalExpr(n.x0, scope),
          evalExpr(n.y0, scope),
          evalExpr(n.x1, scope),
          evalExpr(n.y1, scope),
          evalExpr(n.z0, scope),
          evalExpr(n.z1, scope),
          thickness,
          style,
          record,
        )
      } else {
        throw new Error('frame requires "bounds" [x0,y0,z0,x1,y1,z1] or x0,y0,x1,y1,z0,z1')
      }
      return
    }

    case 'panelWithHole': {
      const n = node as PanelWithHoleNode
      const hole = evalHole(n.hole, scope)
      if (n.bounds !== undefined) {
        const b = evalBounds(n, scope, 'panelWithHole')
        ctx.builder.panelWithHole(b[0], b[1], b[3], b[4], b[2], b[5], hole, style, record)
      } else {
        const x0 = n.x0 !== undefined ? evalExpr(n.x0, scope) : (() => { throw new Error('panelWithHole requires bounds or x0') })()
        const y0 = n.y0 !== undefined ? evalExpr(n.y0, scope) : (() => { throw new Error('panelWithHole requires bounds or y0') })()
        const x1 = n.x1 !== undefined ? evalExpr(n.x1, scope) : (() => { throw new Error('panelWithHole requires bounds or x1') })()
        const y1 = n.y1 !== undefined ? evalExpr(n.y1, scope) : (() => { throw new Error('panelWithHole requires bounds or y1') })()
        const zFrontRaw = n.zFront ?? n.z0
        const zBackRaw = n.zBack ?? n.z1
        if (zFrontRaw === undefined || zBackRaw === undefined) {
          throw new Error('panelWithHole requires zFront/zBack or bounds')
        }
        ctx.builder.panelWithHole(
          x0,
          y0,
          x1,
          y1,
          evalExpr(zFrontRaw, scope),
          evalExpr(zBackRaw, scope),
          hole,
          style,
          record,
        )
      }
      return
    }

    case 'lathe': {
      const n = node as LatheNode
      const origin = evalVec3(n.origin, scope, 'lathe.origin')
      const axis = resolveAxis(n.axis, scope)
      const rawProfile = evalArrayLike(n.profile, scope, 'lathe.profile')
      let maxR = 0.05
      const profile: [number, number][] = rawProfile.map((entry, idx) => {
        if (Array.isArray(entry)) {
          const [t, r] = evalVec2(entry, scope, `lathe.profile[${idx}]`)
          if (Math.abs(r) > maxR) maxR = Math.abs(r)
          return [t, r]
        }
        if (typeof entry === 'object' && entry !== null) {
          const rec = entry as { t?: ExprNum; d?: ExprNum; r: ExprNum }
          const tVal = rec.t ?? rec.d
          if (tVal === undefined || rec.r === undefined) {
            throw new Error(`lathe.profile[${idx}] object requires t/d and r`)
          }
          const t = evalExpr(tVal, scope)
          const r = evalExpr(rec.r, scope)
          if (Math.abs(r) > maxR) maxR = Math.abs(r)
          return [t, r]
        }
        throw new Error(`lathe.profile[${idx}] must be [axialOffset, radius]`)
      })
      const segs = n.segments !== undefined ? evalExpr(n.segments, scope) : segmentsFor(maxR)
      const options: { capStart?: boolean; capEnd?: boolean; smooth?: boolean; record?: PartMeta } = {}
      if (n.capStart !== undefined) options.capStart = evalTruth(n.capStart, scope)
      if (n.capEnd !== undefined) options.capEnd = evalTruth(n.capEnd, scope)
      if (n.smooth !== undefined) options.smooth = evalTruth(n.smooth, scope)
      if (record !== undefined) options.record = record
      ctx.builder.lathe(origin, axis, profile, segs, style, options)
      return
    }

    case 'ring': {
      const n = node as RingNode
      const origin = evalVec3(n.origin, scope, 'ring.origin')
      const axis = resolveAxis(n.axis, scope)
      const rInner = evalExpr(n.rInner, scope)
      const rOuter = evalExpr(n.rOuter, scope)
      const depth = evalExpr(n.depth, scope)
      const segs = n.segments !== undefined ? evalExpr(n.segments, scope) : segmentsFor(rOuter)
      ctx.builder.ring(origin, axis, rInner, rOuter, depth, segs, style, record)
      return
    }

    case 'tube': {
      const n = node as TubeNode
      const rawPts = evalArrayLike(n.points, scope, 'tube.points')
      const pts: Vec3[] = rawPts.map((pt, idx) => evalVec3(pt, scope, `tube.points[${idx}]`))
      const closed = n.closed !== undefined && evalTruth(n.closed, scope)
      if (closed && pts.length >= 2) {
        const first = pts[0]!
        const last = pts[pts.length - 1]!
        if (Math.hypot(first[0] - last[0], first[1] - last[1], first[2] - last[2]) > 1e-6) {
          pts.push([first[0], first[1], first[2]])
        }
      }
      const radius = evalExpr(n.radius, scope)
      const segs = n.segments !== undefined ? evalExpr(n.segments, scope) : segmentsFor(radius)
      const options: { capStart?: boolean; capEnd?: boolean; record?: PartMeta } = {}
      if (n.capStart !== undefined) options.capStart = evalTruth(n.capStart, scope)
      else if (closed) options.capStart = false
      if (n.capEnd !== undefined) options.capEnd = evalTruth(n.capEnd, scope)
      else if (closed) options.capEnd = false
      if (record !== undefined) options.record = record
      ctx.builder.tube(pts, radius, segs, style, options)
      return
    }

    case 'flange': {
      const n = node as FlangeNode
      const origin = evalVec3(n.origin, scope, 'flange.origin')
      const axis = resolveAxis(n.axis, scope)
      const rInner = evalExpr(n.rInner, scope)
      const rOuter = evalExpr(n.rOuter, scope)
      const thickness = evalExpr(n.thickness, scope)
      const bolts = evalExpr(n.bolts, scope)
      const boltRadius = evalExpr(n.boltRadius, scope)
      const boltStyle = resolveOptionalStyleSpec(n.boltStyle, style, ctx, scope)
      ctx.builder.flange(origin, axis, rInner, rOuter, thickness, bolts, boltRadius, style, boltStyle, record)
      return
    }

    case 'boltCircle': {
      const n = node as BoltCircleNode
      const origin = evalVec3(n.origin, scope, 'boltCircle.origin')
      const axis = resolveAxis(n.axis, scope)
      const radius = evalExpr(n.radius, scope)
      const count = evalExpr(n.count, scope)
      const boltRadius = evalExpr(n.boltRadius, scope)
      const boltHeight = evalExpr(n.boltHeight, scope)
      ctx.builder.boltCircle(origin, axis, radius, count, boltRadius, boltHeight, style)
      if (record) {
        const r = radius + boltRadius
        const h = boltHeight * 0.5
        const dx = axis === 'x' ? h : r
        const dy = axis === 'y' ? h : r
        const dz = axis === 'z' ? h : r
        maybeRecordBounds(ctx.builder, record, [
          origin[0] - dx,
          origin[1] - dy,
          origin[2] - dz,
          origin[0] + dx,
          origin[1] + dy,
          origin[2] + dz,
        ])
      }
      return
    }

    case 'fasteners': {
      const n = node as FastenersNode
      const rawPts = evalArrayLike(n.points, scope, 'fasteners.points')
      const pts: Vec3[] = rawPts.map((pt, idx) => evalVec3(pt, scope, `fasteners.points[${idx}]`))
      const axis = resolveAxis(n.axis, scope)
      const radius = evalExpr(n.radius, scope)
      const height = evalExpr(n.height, scope)
      ctx.builder.fasteners(pts, axis, radius, height, style)
      if (record && pts.length > 0) {
        const h = height * 0.5
        const dx = axis === 'x' ? h : radius
        const dy = axis === 'y' ? h : radius
        const dz = axis === 'z' ? h : radius
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
        for (const p of pts) {
          if (p[0] - dx < x0) x0 = p[0] - dx
          if (p[1] - dy < y0) y0 = p[1] - dy
          if (p[2] - dz < z0) z0 = p[2] - dz
          if (p[0] + dx > x1) x1 = p[0] + dx
          if (p[1] + dy > y1) y1 = p[1] + dy
          if (p[2] + dz > z1) z1 = p[2] + dz
        }
        maybeRecordBounds(ctx.builder, record, [x0, y0, z0, x1, y1, z1])
      }
      return
    }

    case 'louverBank': {
      const n = node as LouverBankNode
      const b = evalBounds(n, scope, 'louverBank')
      const slatCount = evalExpr(n.slatCount, scope)
      const faceAxis = resolveFaceAxis(n.faceAxis, scope)
      ctx.builder.louverBank(b, slatCount, faceAxis, style)
      maybeRecordBounds(ctx.builder, record, b)
      return
    }

    case 'prism': {
      const n = node as PrismNode
      const rawLoop = n.loop ?? n.loop2d
      if (rawLoop === undefined) throw new Error('prism requires "loop" [[x,z], ...]')
      const pts2d = evalArrayLike(rawLoop, scope, 'prism.loop').map((pt, idx) =>
        evalVec2(pt, scope, `prism.loop[${idx}]`),
      )
      const y0 = evalExpr(n.y0, scope)
      const y1 = evalExpr(n.y1, scope)
      ctx.builder.prism(pts2d, y0, y1, style, record)
      return
    }

    case 'wedge': {
      const n = node as WedgeNode
      const b = evalBounds(n, scope, 'wedge')
      const slopeAxis = resolveFaceAxis(n.slopeAxis, scope)
      const slopeTop = evalVec2(n.slopeTop, scope, 'wedge.slopeTop')
      ctx.builder.wedge(b[0], b[1], b[2], b[3], b[4], b[5], slopeAxis, slopeTop, style, record)
      return
    }

    case 'signPlaque': {
      const n = node as SignPlaqueNode
      const center = evalVec3(n.center, scope, 'signPlaque.center')
      const uRaw = n.u ?? n.uVec
      const vRaw = n.v ?? n.vVec
      if (uRaw === undefined || vRaw === undefined) {
        throw new Error('signPlaque requires "u" and "v" basis vectors')
      }
      const uVec = evalVec3(uRaw, scope, 'signPlaque.u')
      const vVec = evalVec3(vRaw, scope, 'signPlaque.v')
      const width = evalExpr(n.width, scope)
      const height = evalExpr(n.height, scope)
      if (!style.label) {
        throw new Error(`signPlaque in group "${ctx.group?.id ?? style.sector}" requires "label: { text, fg }"`)
      }
      ctx.builder.signPlaque(center, uVec, vVec, width, height, style as StyleSpec & { label: SignLabelSpec }, record)
      return
    }

    default:
      throw new Error(`Unknown blueprint op "${String(op)}"`)
  }
}

// ---------------------------------------------------------------------------
// Compilation & directory loading entry points
// ---------------------------------------------------------------------------

function normalizePrefabs(raw: PrefabMap | PrefabFile): PrefabMap {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Prefabs definition must be a JSON object')
  }
  if ('prefabs' in raw && typeof raw.prefabs === 'object' && raw.prefabs !== null && !('body' in raw.prefabs)) {
    return raw.prefabs as PrefabMap
  }
  const out: PrefabMap = {}
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'version') continue
    if (typeof v === 'object' && v !== null && Array.isArray((v as PrefabDef).body)) {
      out[k] = v as PrefabDef
    }
  }
  return out
}

function normalizeCatalogs(catalogs: readonly AnatomyCatalog[] | Readonly<Record<string, AnatomyCatalog>>): AnatomyCatalog[] {
  return Array.isArray(catalogs) ? [...catalogs] : Object.values(catalogs)
}

/**
 * Purely compile an `AnatomyPack` from already-parsed manifest, prefabs, catalogs, and `Block`
 * without performing disk IO or running `assertAnatomyClean` (allowing direct `auditAnatomy` inspection).
 */
export function compileAnatomyCatalogRaw(
  manifest: AnatomyManifest,
  prefabs: PrefabMap | PrefabFile,
  catalogs: readonly AnatomyCatalog[] | Readonly<Record<string, AnatomyCatalog>>,
  block: Block,
  knownAssemblyIds?: readonly string[],
): AnatomyPack {
  if (manifest.version !== 1) {
    throw new Error(`Unsupported anatomy manifest version: ${String(manifest.version)}`)
  }
  const palette = resolvePaletteMap(manifest.palette ?? {})
  const prefabMap = normalizePrefabs(prefabs)
  const catalogList = normalizeCatalogs(catalogs)
  const { block: enrichedBlock, enrichedPieceSet } = buildEnrichedBlock(block)

  const rootScope: Scope = {
    block: enrichedBlock,
    sectors: enrichedBlock.sectors,
    portals: enrichedBlock.portals,
    pieces: enrichedBlock.pieces,
    palette,
    pi: Math.PI,
    tau: Math.PI * 2,
    deg: Math.PI / 180,
  }

  const builder = new AnatomyBuilder()
  const baseCtx: ExecContext = {
    builder,
    palette,
    prefabs: prefabMap,
    rootScope,
    enrichedPieceSet,
    group: null,
  }

  for (const catalog of catalogList) {
    if (catalog.version !== 1) {
      throw new Error(`Unsupported anatomy catalog version: ${String(catalog.version)}`)
    }
    const catScope = createChildScope(rootScope)
    if (catalog.vars) {
      for (const [key, val] of Object.entries(catalog.vars)) {
        setScopeVar(catScope, key, resolveBindingValue(key, val, catScope, palette))
      }
    }
    execNodes(catalog.groups as BlueprintNode[], catScope, baseCtx)
  }

  const replacedAssemblyIds = resolveReplacedAssemblyIds(
    manifest.replacedAssemblyPatterns ?? [],
    block,
    knownAssemblyIds,
  )
  return builder.finish(replacedAssemblyIds)
}

/**
 * Compile an `AnatomyPack` from manifest, prefabs, catalogs, and `Block`, and verify
 * all geometric and structural invariants via `assertAnatomyClean`.
 */
export function compileAnatomyCatalog(
  manifest: AnatomyManifest,
  prefabs: PrefabMap | PrefabFile,
  catalogs: readonly AnatomyCatalog[] | Readonly<Record<string, AnatomyCatalog>>,
  block: Block,
  knownAssemblyIds?: readonly string[],
): AnatomyPack {
  const pack = compileAnatomyCatalogRaw(manifest, prefabs, catalogs, block, knownAssemblyIds)
  assertAnatomyClean(pack, block)
  return pack
}

function readJsonFile<T>(filePath: string): T {
  const raw = readFileSync(filePath, 'utf8')
  try {
    return JSON.parse(raw) as T
  } catch (err) {
    throw new Error(`Failed to parse JSON file "${filePath}": ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** Load `manifest.json`, optional `prefabs.json`, and listed `catalogs` from `dir`. */
export function loadAnatomyCatalog(dir: string): LoadedAnatomyCatalog {
  const root = resolve(dir)
  const manifestPath = join(root, 'manifest.json')
  const manifest = readJsonFile<AnatomyManifest>(manifestPath)
  if (manifest.version !== 1) {
    throw new Error(`Unsupported manifest version in "${manifestPath}": ${String(manifest.version)}`)
  }

  const prefabs: PrefabMap = {}
  const prefabPaths: string[] = []
  if (manifest.prefabs !== undefined) {
    const list = Array.isArray(manifest.prefabs) ? manifest.prefabs : [manifest.prefabs]
    for (const rel of list) prefabPaths.push(resolve(root, rel))
  } else {
    const defaultPrefabs = join(root, 'prefabs.json')
    if (existsSync(defaultPrefabs)) prefabPaths.push(defaultPrefabs)
  }
  for (const p of prefabPaths) {
    Object.assign(prefabs, normalizePrefabs(readJsonFile<PrefabMap | PrefabFile>(p)))
  }

  const catalogs: AnatomyCatalog[] = []
  for (const rel of manifest.catalogs ?? []) {
    catalogs.push(readJsonFile<AnatomyCatalog>(resolve(root, rel)))
  }

  return { manifest, prefabs, catalogs }
}

/** Load an anatomy blueprint catalog directory from disk and compile it raw (without asserting audit). */
export function compileAnatomyFromDirRaw(
  dir: string,
  block: Block,
  knownAssemblyIds?: readonly string[],
): AnatomyPack {
  const { manifest, prefabs, catalogs } = loadAnatomyCatalog(dir)
  return compileAnatomyCatalogRaw(manifest, prefabs, catalogs, block, knownAssemblyIds)
}

/** Load an anatomy blueprint catalog directory from disk, compile it, and assert `assertAnatomyClean`. */
export function compileAnatomyFromDir(
  dir: string,
  block: Block,
  knownAssemblyIds?: readonly string[],
): AnatomyPack {
  const { manifest, prefabs, catalogs } = loadAnatomyCatalog(dir)
  return compileAnatomyCatalog(manifest, prefabs, catalogs, block, knownAssemblyIds)
}
