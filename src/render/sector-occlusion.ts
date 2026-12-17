/**
 * Browser-safe architectural sector occlusion index, dynamic door/partition AABBs,
 * ray visibility test, and analytical wall-corner / cove AO.
 * Runs cleanly in both private studio and public Automata browser bundles.
 */

import { pointInSector, sectorHeight } from '../scene.ts'
import type { World, WorldBlock } from '@portable-scene/player'

export interface SectorWallSegment {
  ax: number
  az: number
  bx: number
  bz: number
  y0: number
  y1: number
  nx: number
  nz: number
  dirX: number
  dirZ: number
  length: number
  sectorId: string
}

export interface DoorOccluderBox {
  pieceId: string
  kind?: 'door' | 'partition'
  restBounds: readonly [number, number, number, number, number, number]
  x0: number
  y0: number
  z0: number
  x1: number
  y1: number
  z1: number
  active: boolean
}

export interface DoorHingeSpec {
  axis: 'y'
  angle: number
  pivot: readonly [number, number, number]
}

export interface SectorBox {
  sector: BlockSector
  sectorId: string
  x0: number
  z0: number
  x1: number
  z1: number
  floor: number
  ceiling: number
  inside: boolean
}

export interface SectorOcclusionIndex {
  block: WorldBlock
  walls: readonly SectorWallSegment[]
  doors: DoorOccluderBox[]
  sectors: readonly SectorBox[]
  gridMinX: number
  gridMinZ: number
  gridMaxX: number
  gridMaxZ: number
  cellSize: number
  invCellSize: number
  gridCols: number
  gridRows: number
  wallCellOffsets: Int32Array
  wallCellIndices: Int16Array
  wallStamps: Uint32Array
  stamp: number
  aoWallOffsets: Int32Array
  aoWallIndices: Int16Array
  aoSectorOffsets: Int32Array
  aoSectorIndices: Int16Array
}

type BlockSector = WorldBlock['sectors'][number]
type BlockPortal = WorldBlock['portals'][number]

const CELL_SIZE = 2.0
const INV_CELL_SIZE = 1 / CELL_SIZE
const WALL_GRID_PAD = 0.01
const AO_WALL_PAD = 0.90
const AO_SECTOR_PAD = 0.025
const EMPTY_I32 = new Int32Array(0)
const EMPTY_I16 = new Int16Array(0)
const EMPTY_U32 = new Uint32Array(0)

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)

/**
 * Build a deduplicated compressed sparse row (CSR) 2D grid index over `[gridMinX..gridMaxX] x [gridMinZ..gridMaxZ]`.
 * Each item is visited in ascending index order and added at most once per overlapping cell.
 */
function buildCellCsr(
  itemCount: number,
  getBounds: (index: number, out: [number, number, number, number]) => boolean,
  pad: number,
  gridMinX: number,
  gridMinZ: number,
  invCellSize: number,
  gridCols: number,
  gridRows: number,
): { offsets: Int32Array; indices: Int16Array } {
  const cellCount = gridCols * gridRows
  if (cellCount <= 0 || itemCount <= 0) {
    return {
      offsets: new Int32Array(cellCount + 1),
      indices: EMPTY_I16,
    }
  }

  const counts = new Int32Array(cellCount)
  const bounds: [number, number, number, number] = [0, 0, 0, 0]

  for (let i = 0; i < itemCount; i++) {
    if (!getBounds(i, bounds)) continue
    let c0 = Math.floor((bounds[0] - pad - gridMinX) * invCellSize)
    let c1 = Math.floor((bounds[2] + pad - gridMinX) * invCellSize)
    let r0 = Math.floor((bounds[1] - pad - gridMinZ) * invCellSize)
    let r1 = Math.floor((bounds[3] + pad - gridMinZ) * invCellSize)
    if (c0 < 0) c0 = 0
    if (c1 >= gridCols) c1 = gridCols - 1
    if (r0 < 0) r0 = 0
    if (r1 >= gridRows) r1 = gridRows - 1
    if (c1 < c0 || r1 < r0) continue
    for (let r = r0; r <= r1; r++) {
      const rowBase = r * gridCols
      for (let c = c0; c <= c1; c++) {
        counts[rowBase + c]!++
      }
    }
  }

  const offsets = new Int32Array(cellCount + 1)
  let total = 0
  for (let cell = 0; cell < cellCount; cell++) {
    offsets[cell] = total
    total += counts[cell]!
  }
  offsets[cellCount] = total

  const indices = new Int16Array(total)
  counts.set(offsets.subarray(0, cellCount))

  for (let i = 0; i < itemCount; i++) {
    if (!getBounds(i, bounds)) continue
    let c0 = Math.floor((bounds[0] - pad - gridMinX) * invCellSize)
    let c1 = Math.floor((bounds[2] + pad - gridMinX) * invCellSize)
    let r0 = Math.floor((bounds[1] - pad - gridMinZ) * invCellSize)
    let r1 = Math.floor((bounds[3] + pad - gridMinZ) * invCellSize)
    if (c0 < 0) c0 = 0
    if (c1 >= gridCols) c1 = gridCols - 1
    if (r0 < 0) r0 = 0
    if (r1 >= gridRows) r1 = gridRows - 1
    if (c1 < c0 || r1 < r0) continue
    for (let r = r0; r <= r1; r++) {
      const rowBase = r * gridCols
      for (let c = c0; c <= c1; c++) {
        const cell = rowBase + c
        indices[counts[cell]!] = i
        counts[cell]!++
      }
    }
  }

  return { offsets, indices }
}

/**
 * Build a deduplicated architectural wall, dynamic door/partition box, and sector volume index
 * directly from a compiled `WorldBlock`.
 */
export function buildSectorOcclusion(block: WorldBlock): SectorOcclusionIndex {
  const sectorMap = new Map<string, BlockSector>()
  const sectors: SectorBox[] = []

  for (let i = 0; i < block.sectors.length; i++) {
    const s = block.sectors[i]!
    sectorMap.set(s.id, s)
    let x0 = Infinity
    let z0 = Infinity
    let x1 = -Infinity
    let z1 = -Infinity
    for (let k = 0; k < s.loop.length; k++) {
      const pt = s.loop[k]!
      if (pt[0] < x0) x0 = pt[0]
      if (pt[0] > x1) x1 = pt[0]
      if (pt[1] < z0) z0 = pt[1]
      if (pt[1] > z1) z1 = pt[1]
    }
    if (s.loop.length > 0) {
      sectors.push({
        sector: s,
        sectorId: s.id,
        x0,
        z0,
        x1,
        z1,
        floor: s.floor,
        ceiling: s.ceiling,
        inside: s.kind !== 'outside' && s.kind !== 'rail',
      })
    }
  }

  const portalMap = new Map<string, BlockPortal>()
  for (let i = 0; i < block.portals.length; i++) {
    const p = block.portals[i]!
    portalMap.set(p.id, p)
  }

  const walls: SectorWallSegment[] = []
  const seen = new Set<string>()
  const openings: BlockPortal[] = []

  for (let i = 0; i < block.walls.length; i++) {
    const w = block.walls[i]!
    const s = sectorMap.get(w.sector)
    if (!s || s.kind === 'outside' || s.kind === 'rail') continue

    const rawDx = w.b[0] - w.a[0]
    const rawDz = w.b[1] - w.a[1]
    const length = Math.hypot(rawDx, rawDz)
    if (length <= 0.05) continue

    const yFloor = Math.min(sectorHeight(s, w.a[0], w.a[1]), sectorHeight(s, w.b[0], w.b[1]))
    const yCeil = Math.max(sectorHeight(s, ...w.a, true), sectorHeight(s, ...w.b, true))
    if (yCeil <= yFloor + 0.05) continue

    // Determine inward horizontal normal pointing into `s`
    let nx = -rawDz / length
    let nz = rawDx / length
    const mx = (w.a[0] + w.b[0]) * 0.5
    const mz = (w.a[1] + w.b[1]) * 0.5
    if (!pointInSector(s, mx + nx * 0.01, mz + nz * 0.01) && pointInSector(s, mx - nx * 0.01, mz - nz * 0.01)) {
      nx = -nx
      nz = -nz
    }

    // Canonical endpoint ordering for deduplication; dir aligns with stored (ax,az)->(bx,bz)
    const swap = w.a[0] > w.b[0] || (w.a[0] === w.b[0] && w.a[1] > w.b[1])
    const ax = swap ? w.b[0] : w.a[0]
    const az = swap ? w.b[1] : w.a[1]
    const bx = swap ? w.a[0] : w.b[0]
    const bz = swap ? w.a[1] : w.b[1]
    const dirX = (bx - ax) / length
    const dirZ = (bz - az) / length

    const pushWall = (y0: number, y1: number) => {
      if (y1 <= y0 + 0.05) return
      const key = `${Math.round(ax * 50)},${Math.round(az * 50)}|${Math.round(bx * 50)},${Math.round(bz * 50)}|${Math.round(y0 * 50)},${Math.round(y1 * 50)}|${Math.round(nx * 50)},${Math.round(nz * 50)}`
      if (seen.has(key)) return
      seen.add(key)
      walls.push({
        ax,
        az,
        bx,
        bz,
        y0,
        y1,
        nx,
        nz,
        dirX,
        dirZ,
        length,
        sectorId: s.id,
      })
    }

    openings.length = 0
    if (w.portal) {
      const p = portalMap.get(w.portal)
      if (p) openings.push(p)
    }
    if (w.above) {
      for (let k = 0; k < w.above.length; k++) {
        const p = portalMap.get(w.above[k]!)
        if (p) openings.push(p)
      }
    }

    if (openings.length === 0) {
      pushWall(yFloor, yCeil)
    } else {
      if (openings.length > 1) {
        openings.sort((a, b) => a.bottom - b.bottom)
      }
      let cursor = yFloor
      for (let k = 0; k < openings.length; k++) {
        const op = openings[k]!
        if (op.kind === 'open' || op.kind === 'step') {
          if (op.top > cursor) cursor = op.top
        } else {
          if (op.bottom > cursor + 0.05) {
            pushWall(cursor, Math.min(op.bottom, yCeil))
          }
          if (op.top > cursor) cursor = op.top
        }
      }
      if (yCeil > cursor + 0.05) {
        pushWall(cursor, yCeil)
      }
    }
  }

  const mergedWalls = mergeColinearWalls(walls)

  const doors: DoorOccluderBox[] = []
  for (let i = 0; i < block.pieces.length; i++) {
    const p = block.pieces[i]!
    if (p.kind !== 'door' && p.kind !== 'partition') continue
    const b = p.bounds
    doors.push({
      pieceId: p.id,
      kind: p.kind,
      restBounds: [b[0], b[1], b[2], b[3], b[4], b[5]] as const,
      x0: b[0],
      y0: b[1],
      z0: b[2],
      x1: b[3],
      y1: b[4],
      z1: b[5],
      active: true,
    })
  }

  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  for (let i = 0; i < sectors.length; i++) {
    const s = sectors[i]!
    if (s.x0 < minX) minX = s.x0
    if (s.x1 > maxX) maxX = s.x1
    if (s.z0 < minZ) minZ = s.z0
    if (s.z1 > maxZ) maxZ = s.z1
  }
  for (let i = 0; i < mergedWalls.length; i++) {
    const w = mergedWalls[i]!
    const wx0 = w.ax < w.bx ? w.ax : w.bx
    const wx1 = w.ax > w.bx ? w.ax : w.bx
    const wz0 = w.az < w.bz ? w.az : w.bz
    const wz1 = w.az > w.bz ? w.az : w.bz
    if (wx0 < minX) minX = wx0
    if (wx1 > maxX) maxX = wx1
    if (wz0 < minZ) minZ = wz0
    if (wz1 > maxZ) maxZ = wz1
  }

  if (!Number.isFinite(minX)) {
    return {
      walls: mergedWalls,
      doors,
      block,
      sectors,
      gridMinX: 0,
      gridMinZ: 0,
      gridMaxX: 0,
      gridMaxZ: 0,
      cellSize: CELL_SIZE,
      invCellSize: INV_CELL_SIZE,
      gridCols: 0,
      gridRows: 0,
      wallCellOffsets: EMPTY_I32,
      wallCellIndices: EMPTY_I16,
      wallStamps: EMPTY_U32,
      stamp: 0,
      aoWallOffsets: EMPTY_I32,
      aoWallIndices: EMPTY_I16,
      aoSectorOffsets: EMPTY_I32,
      aoSectorIndices: EMPTY_I16,
    }
  }

  // Pad outer grid bounds by 1.0 m so every wall and 0.90 m AO region falls strictly inside.
  const gridMinX = Math.floor((minX - 1.0) * INV_CELL_SIZE) * CELL_SIZE
  const gridMinZ = Math.floor((minZ - 1.0) * INV_CELL_SIZE) * CELL_SIZE
  const gridMaxX = Math.ceil((maxX + 1.0) * INV_CELL_SIZE) * CELL_SIZE
  const gridMaxZ = Math.ceil((maxZ + 1.0) * INV_CELL_SIZE) * CELL_SIZE
  const gridCols = Math.max(1, Math.round((gridMaxX - gridMinX) * INV_CELL_SIZE))
  const gridRows = Math.max(1, Math.round((gridMaxZ - gridMinZ) * INV_CELL_SIZE))

  const getWallBounds = (i: number, out: [number, number, number, number]): boolean => {
    const w = mergedWalls[i]!
    out[0] = w.ax < w.bx ? w.ax : w.bx
    out[1] = w.az < w.bz ? w.az : w.bz
    out[2] = w.ax > w.bx ? w.ax : w.bx
    out[3] = w.az > w.bz ? w.az : w.bz
    return true
  }
  const getInsideSectorBounds = (i: number, out: [number, number, number, number]): boolean => {
    const s = sectors[i]!
    if (!s.inside) return false
    out[0] = s.x0
    out[1] = s.z0
    out[2] = s.x1
    out[3] = s.z1
    return true
  }

  const wallGrid = buildCellCsr(
    mergedWalls.length,
    getWallBounds,
    WALL_GRID_PAD,
    gridMinX,
    gridMinZ,
    INV_CELL_SIZE,
    gridCols,
    gridRows,
  )
  const aoWallGrid = buildCellCsr(
    mergedWalls.length,
    getWallBounds,
    AO_WALL_PAD,
    gridMinX,
    gridMinZ,
    INV_CELL_SIZE,
    gridCols,
    gridRows,
  )
  const aoSectorGrid = buildCellCsr(
    sectors.length,
    getInsideSectorBounds,
    AO_SECTOR_PAD,
    gridMinX,
    gridMinZ,
    INV_CELL_SIZE,
    gridCols,
    gridRows,
  )

  return {
    walls: mergedWalls,
    doors,
    block,
    sectors,
    gridMinX,
    gridMinZ,
    gridMaxX,
    gridMaxZ,
    cellSize: CELL_SIZE,
    invCellSize: INV_CELL_SIZE,
    gridCols,
    gridRows,
    wallCellOffsets: wallGrid.offsets,
    wallCellIndices: wallGrid.indices,
    wallStamps: new Uint32Array(mergedWalls.length),
    stamp: 0,
    aoWallOffsets: aoWallGrid.offsets,
    aoWallIndices: aoWallGrid.indices,
    aoSectorOffsets: aoSectorGrid.offsets,
    aoSectorIndices: aoSectorGrid.indices,
  }
}

/** Merge touching colinear wall segments that share sector, facing normal, and `[y0, y1]` span. */
function mergeColinearWalls(raw: SectorWallSegment[]): SectorWallSegment[] {
  const groups = new Map<string, SectorWallSegment[]>()
  for (let i = 0; i < raw.length; i++) {
    const seg = raw[i]!
    const lineDist = seg.ax * seg.nx + seg.az * seg.nz
    const key = `${seg.sectorId}|${Math.round(seg.nx * 100)},${Math.round(seg.nz * 100)}|${Math.round(lineDist * 100)}|${Math.round(seg.y0 * 50)},${Math.round(seg.y1 * 50)}`
    let list = groups.get(key)
    if (!list) {
      list = []
      groups.set(key, list)
    }
    list.push(seg)
  }

  const out: SectorWallSegment[] = []
  for (const list of groups.values()) {
    if (list.length === 1) {
      out.push(list[0]!)
      continue
    }
    const dirX = list[0]!.dirX
    const dirZ = list[0]!.dirZ
    list.sort((a, b) => a.ax * dirX + a.az * dirZ - (b.ax * dirX + b.az * dirZ))

    let cur = list[0]!
    let curEnd = cur.bx * dirX + cur.bz * dirZ
    for (let i = 1; i < list.length; i++) {
      const next = list[i]!
      const nextStart = next.ax * dirX + next.az * dirZ
      const nextEnd = next.bx * dirX + next.bz * dirZ
      if (nextStart <= curEnd + 0.015) {
        if (nextEnd > curEnd) {
          const length = Math.hypot(next.bx - cur.ax, next.bz - cur.az)
          cur = {
            ...cur,
            bx: next.bx,
            bz: next.bz,
            dirX: (next.bx - cur.ax) / length,
            dirZ: (next.bz - cur.az) / length,
            length,
          }
          curEnd = nextEnd
        }
      } else {
        out.push(cur)
        cur = next
        curEnd = nextEnd
      }
    }
    out.push(cur)
  }
  return out
}

/**
 * Sync live world-space AABBs for hinged inward-swinging doors (`door-grocery`, `door-laundry`)
 * and breakable partitions from `world.transform` with zero heap allocations.
 */
export function syncDoorOccluders(occ: SectorOcclusionIndex, world: Pick<World, 'transform'>): void {
  const doors = occ.doors
  for (let i = 0; i < doors.length; i++) {
    const door = doors[i]!
    const tr = world.transform(door.pieceId)
    if (!tr) {
      door.active = false
      continue
    }
    const rb = door.restBounds
    if (door.kind === 'door') {
      const openFrac = clamp01(Math.abs(tr[12]!) / 0.85)
      if (openFrac > 0.08) {
        door.active = false
      } else {
        door.x0 = rb[0]
        door.y0 = rb[1]
        door.z0 = rb[2]
        door.x1 = rb[3]
        door.y1 = rb[4]
        door.z1 = rb[5]
        door.active = true
      }
      continue
    }

    const rx0 = rb[0]
    const ry0 = rb[1]
    const rz0 = rb[2]
    const rx1 = rb[3]
    const ry1 = rb[4]
    const rz1 = rb[5]

    // Arvo tight AABB transform for column-major 4x4 matrix
    let x0 = tr[12]!
    let x1 = x0
    let y0 = tr[13]!
    let y1 = y0
    let z0 = tr[14]!
    let z1 = z0

    const m00 = tr[0]!
    const m01 = tr[1]!
    const m02 = tr[2]!
    if (m00 >= 0) { x0 += m00 * rx0; x1 += m00 * rx1 } else { x0 += m00 * rx1; x1 += m00 * rx0 }
    if (m01 >= 0) { y0 += m01 * rx0; y1 += m01 * rx1 } else { y0 += m01 * rx1; y1 += m01 * rx0 }
    if (m02 >= 0) { z0 += m02 * rx0; z1 += m02 * rx1 } else { z0 += m02 * rx1; z1 += m02 * rx0 }

    const m10 = tr[4]!
    const m11 = tr[5]!
    const m12 = tr[6]!
    if (m10 >= 0) { x0 += m10 * ry0; x1 += m10 * ry1 } else { x0 += m10 * ry1; x1 += m10 * ry0 }
    if (m11 >= 0) { y0 += m11 * ry0; y1 += m11 * ry1 } else { y0 += m11 * ry1; y1 += m11 * ry0 }
    if (m12 >= 0) { z0 += m12 * ry0; z1 += m12 * ry1 } else { z0 += m12 * ry1; z1 += m12 * ry0 }

    const m20 = tr[8]!
    const m21 = tr[9]!
    const m22 = tr[10]!
    if (m20 >= 0) { x0 += m20 * rz0; x1 += m20 * rz1 } else { x0 += m20 * rz1; x1 += m20 * rz0 }
    if (m21 >= 0) { y0 += m21 * rz0; y1 += m21 * rz1 } else { y0 += m21 * rz1; y1 += m21 * rz0 }
    if (m22 >= 0) { z0 += m22 * rz0; z1 += m22 * rz1 } else { z0 += m22 * rz1; z1 += m22 * rz0 }

    door.x0 = x0
    door.y0 = y0
    door.z0 = z0
    door.x1 = x1
    door.y1 = y1
    door.z1 = z1
    door.active = true
  }
}

/**
 * Compute per-leaf Y-axis inward hinge rotation specs (`${piece.id}-l`, `${piece.id}-r`)
 * for every `kind === 'door'` piece in `block` from live `world.transform` slide progress.
 */
export function doorHingeOffsets(
  block: WorldBlock,
  world: Pick<World, 'transform'>,
): Record<string, DoorHingeSpec> {
  const out: Record<string, DoorHingeSpec> = {}
  for (let i = 0; i < block.pieces.length; i++) {
    const piece = block.pieces[i]!
    if (piece.kind !== 'door') continue
    const b = piece.bounds
    const tr = world.transform(piece.id)
    const openFrac = tr ? clamp01(Math.abs(tr[12]!) / 0.85) : 0
    const ease = openFrac * openFrac * (3 - 2 * openFrac)
    const midZ = (b[2] + b[5]) * 0.5
    out[`${piece.id}-l`] = {
      axis: 'y',
      angle: ease === 0 ? 0 : -1.50 * ease,
      pivot: [b[0] + 0.058, b[1], midZ],
    }
    out[`${piece.id}-r`] = {
      axis: 'y',
      angle: 1.50 * ease,
      pivot: [b[3] - 0.058, b[1], midZ],
    }
  }
  return out
}

/**
 * Allocation-free segment occlusion check against active door/partition boxes and spatially indexed sector walls.
 */
export function wallBetween(
  occ: SectorOcclusionIndex,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
): boolean {
  const dx = x1 - x0
  const dy = y1 - y0
  const dz = z1 - z0

  const doors = occ.doors
  for (let i = 0; i < doors.length; i++) {
    const door = doors[i]!
    if (!door.active) continue

    let tMin = 0.025
    let tMax = 0.975

    if (dx > -1e-9 && dx < 1e-9) {
      if (x0 < door.x0 || x0 > door.x1) continue
    } else {
      const inv = 1 / dx
      let a = (door.x0 - x0) * inv
      let b = (door.x1 - x0) * inv
      if (a > b) {
        const tmp = a
        a = b
        b = tmp
      }
      if (a > tMin) tMin = a
      if (b < tMax) tMax = b
      if (tMin > tMax) continue
    }

    if (dy > -1e-9 && dy < 1e-9) {
      if (y0 < door.y0 || y0 > door.y1) continue
    } else {
      const inv = 1 / dy
      let a = (door.y0 - y0) * inv
      let b = (door.y1 - y0) * inv
      if (a > b) {
        const tmp = a
        a = b
        b = tmp
      }
      if (a > tMin) tMin = a
      if (b < tMax) tMax = b
      if (tMin > tMax) continue
    }

    if (dz > -1e-9 && dz < 1e-9) {
      if (z0 < door.z0 || z0 > door.z1) continue
    } else {
      const inv = 1 / dz
      let a = (door.z0 - z0) * inv
      let b = (door.z1 - z0) * inv
      if (a > b) {
        const tmp = a
        a = b
        b = tmp
      }
      if (a > tMin) tMin = a
      if (b < tMax) tMax = b
      if (tMin > tMax) continue
    }

    return true
  }

  const walls = occ.walls
  const gridCols = occ.gridCols
  const gridRows = occ.gridRows
  if (walls.length === 0 || gridCols === 0 || gridRows === 0) return false

  const rMinX = x0 < x1 ? x0 : x1
  const rMaxX = x0 > x1 ? x0 : x1
  const rMinZ = z0 < z1 ? z0 : z1
  const rMaxZ = z0 > z1 ? z0 : z1
  if (rMaxX < occ.gridMinX || rMinX > occ.gridMaxX || rMaxZ < occ.gridMinZ || rMinZ > occ.gridMaxZ) {
    return false
  }

  const invCell = occ.invCellSize
  let c0 = Math.floor((rMinX - occ.gridMinX) * invCell)
  let c1 = Math.floor((rMaxX - occ.gridMinX) * invCell)
  let r0 = Math.floor((rMinZ - occ.gridMinZ) * invCell)
  let r1 = Math.floor((rMaxZ - occ.gridMinZ) * invCell)
  if (c0 < 0) c0 = 0
  if (c1 >= gridCols) c1 = gridCols - 1
  if (r0 < 0) r0 = 0
  if (r1 >= gridRows) r1 = gridRows - 1
  if (c1 < c0 || r1 < r0) return false

  let stamp = occ.stamp + 1
  if (stamp >= 0xffffffff) {
    occ.wallStamps.fill(0)
    stamp = 1
  }
  occ.stamp = stamp

  const yMin = y0 < y1 ? y0 : y1
  const yMax = y0 > y1 ? y0 : y1
  const wallCellOffsets = occ.wallCellOffsets
  const wallCellIndices = occ.wallCellIndices
  const wallStamps = occ.wallStamps

  for (let r = r0; r <= r1; r++) {
    const rowBase = r * gridCols
    for (let c = c0; c <= c1; c++) {
      const cell = rowBase + c
      const start = wallCellOffsets[cell]!
      const end = wallCellOffsets[cell + 1]!
      for (let k = start; k < end; k++) {
        const wi = wallCellIndices[k]!
        if (wallStamps[wi] === stamp) continue
        wallStamps[wi] = stamp

        const seg = walls[wi]!
        if (yMax < seg.y0 + 0.01 || yMin > seg.y1 - 0.01) continue

        const sx = seg.bx - seg.ax
        const sz = seg.bz - seg.az
        const denom = dx * sz - dz * sx
        if (denom > -1e-8 && denom < 1e-8) continue

        const rx = seg.ax - x0
        const rz = seg.az - z0
        const t = (rx * sz - rz * sx) / denom
        if (t <= 0.02 || t >= 0.98) continue

        const u = (rx * dz - rz * dx) / denom
        if (u < -1e-4 || u > 1.0001) continue

        const yAtT = y0 + dy * t
        if (yAtT >= seg.y0 + 0.01 && yAtT <= seg.y1 - 0.01) {
          return true
        }
      }
    }
  }

  return false
}

/**
 * Sample interior architectural corner & wall-base/ceiling cove ambient occlusion `[0.62..1.0]`
 * from spatially indexed sector wall segments and interior room bounds.
 */
export function sampleSectorAo(
  occ: SectorOcclusionIndex,
  wx: number,
  wy: number,
  wz: number,
  nx: number,
  ny: number,
  nz: number,
): number {
  const gridCols = occ.gridCols
  const gridRows = occ.gridRows
  if (gridCols === 0 || gridRows === 0) return 1.0

  const col = Math.floor((wx - occ.gridMinX) * occ.invCellSize)
  const row = Math.floor((wz - occ.gridMinZ) * occ.invCellSize)
  if (col < 0 || col >= gridCols || row < 0 || row >= gridRows) {
    return 1.0
  }
  const cell = row * gridCols + col

  let minPosX = 1.0
  let minNegX = 1.0
  let minPosZ = 1.0
  let minNegZ = 1.0
  let diagOpen = 1.0

  const walls = occ.walls
  const aoWallOffsets = occ.aoWallOffsets
  const aoWallIndices = occ.aoWallIndices
  const wStart = aoWallOffsets[cell]!
  const wEnd = aoWallOffsets[cell + 1]!
  for (let k = wStart; k < wEnd; k++) {
    const seg = walls[aoWallIndices[k]!]!
    if (wy < seg.y0 - 0.05 || wy > seg.y1 + 0.05) continue

    const d = (wx - seg.ax) * seg.nx + (wz - seg.az) * seg.nz
    if (d < -0.02 || d > 0.85) continue

    const t = (wx - seg.ax) * seg.dirX + (wz - seg.az) * seg.dirZ
    if (t < -0.05 || t > seg.length + 0.05) continue

    // Skip coplanar self-face
    if (d < 0.06 && nx * seg.nx + nz * seg.nz > 0.7) continue

    const reach = Math.exp(-Math.max(0, d) / 0.28)
    const weight = ny > 0.5 ? 0.26 : ny >= -0.5 ? 0.22 : 0.14
    const factor = 1 - weight * reach

    if (seg.nx > 0.7) {
      if (factor < minPosX) minPosX = factor
    } else if (seg.nx < -0.7) {
      if (factor < minNegX) minNegX = factor
    } else if (seg.nz > 0.7) {
      if (factor < minPosZ) minPosZ = factor
    } else if (seg.nz < -0.7) {
      if (factor < minNegZ) minNegZ = factor
    } else {
      diagOpen *= factor
    }
  }

  let open = minPosX * minNegX * minPosZ * minNegZ * diagOpen

  if (Math.abs(ny) <= 0.5) {
    // Nudge slightly inward along surface normal so wall faces select only the room they enclose
    const px = wx + nx * 0.02
    const pz = wz + nz * 0.02
    const sectors = occ.sectors
    const aoSectorOffsets = occ.aoSectorOffsets
    const aoSectorIndices = occ.aoSectorIndices
    const sStart = aoSectorOffsets[cell]!
    const sEnd = aoSectorOffsets[cell + 1]!
    for (let k = sStart; k < sEnd; k++) {
      const s = sectors[aoSectorIndices[k]!]!
      if (
        px >= s.x0 - 1e-3 &&
        px <= s.x1 + 1e-3 &&
        pz >= s.z0 - 1e-3 &&
        pz <= s.z1 + 1e-3 &&
        pointInSector(s.sector, px, pz)
      ) {
        const floor = sectorHeight(s.sector, px, pz), ceiling = sectorHeight(s.sector, px, pz, true)
        if (wy < floor - 0.02 || wy > ceiling + 0.02) continue
        open *= 1 - 0.16 * Math.exp(-Math.max(0, wy - floor) / 0.35)
        open *= 1 - 0.16 * Math.exp(-Math.max(0, ceiling - wy) / 0.35)
        break
      }
    }
  }

  return open < 0.62 ? 0.62 : open
}
