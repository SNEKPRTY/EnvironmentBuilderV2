import type { Block, Piece } from '../sectors.ts'
import type { AnatomyPack } from './mesh-codec.ts'

export interface AuditIssue {
  severity: 'error' | 'warning'
  code: string
  part: string
  message: string
}

export interface AuditReport {
  ok: boolean
  errors: AuditIssue[]
  warnings: AuditIssue[]
  partCount: number
  triCount: number
  vertCount: number
}

const DEFAULT_WASHER_PIVOT: readonly [number, number, number] = [5, 0.78, 10.4]
const MAX_ROTOR_RADIUS_M = 0.308
const MAX_TRIANGLE_BUDGET = 180_000

/**
 * Audit a compiled `AnatomyPack` against geometric sanity invariants, triangle budget,
 * and structural placement tolerances relative to the source `Block`.
 */
export function auditAnatomy(pack: AnatomyPack, block: Block): AuditReport {
  const errors: AuditIssue[] = []
  const warnings: AuditIssue[] = []

  const addIssue = (severity: 'error' | 'warning', code: string, part: string, message: string) => {
    const issue: AuditIssue = { severity, code, part, message }
    if (severity === 'error') errors.push(issue)
    else warnings.push(issue)
  }

  const vertCount = Math.floor(pack.positions.length / 3)
  const triCount = Math.floor(pack.indices.length / 3)

  if (pack.version !== 1) {
    addIssue('error', 'invalid-version', 'pack', `Unsupported pack version ${String(pack.version)}`)
  }
  if (pack.positions.length % 3 !== 0) {
    addIssue('error', 'buffer-stride', 'positions', `positions length ${pack.positions.length} is not divisible by 3`)
  }
  if (pack.normals.length !== vertCount * 3) {
    addIssue('error', 'buffer-stride', 'normals', `normals length ${pack.normals.length} != ${vertCount * 3}`)
  }
  if (pack.uvs.length !== vertCount * 2) {
    addIssue('error', 'buffer-stride', 'uvs', `uvs length ${pack.uvs.length} != ${vertCount * 2}`)
  }
  if (pack.partIds.length !== vertCount) {
    addIssue('error', 'buffer-stride', 'partIds', `partIds length ${pack.partIds.length} != ${vertCount}`)
  }
  if (pack.indices.length % 3 !== 0) {
    addIssue('error', 'buffer-stride', 'indices', `indices length ${pack.indices.length} is not divisible by 3`)
  }
  if (vertCount === 0 || triCount === 0 || pack.groups.length === 0) {
    addIssue('error', 'empty-pack', 'pack', `AnatomyPack must be non-empty (verts=${vertCount}, tris=${triCount}, groups=${pack.groups.length})`)
  }
  if (triCount >= MAX_TRIANGLE_BUDGET) {
    addIssue('error', 'tri-budget', 'pack', `Triangle count ${triCount} meets or exceeds budget ${MAX_TRIANGLE_BUDGET}`)
  }

  // Group range checks
  for (const g of pack.groups) {
    if (g.vertOffset < 0 || g.vertCount < 0 || g.vertOffset + g.vertCount > vertCount) {
      addIssue('error', 'group-bounds', g.id, `Group vertex range [${g.vertOffset}, ${g.vertOffset + g.vertCount}) exceeds ${vertCount}`)
    }
    if (g.triOffset < 0 || g.triCount < 0 || g.triOffset + g.triCount > triCount) {
      addIssue('error', 'group-bounds', g.id, `Group triangle range [${g.triOffset}, ${g.triOffset + g.triCount}) exceeds ${triCount}`)
    }
  }

  // Per-vertex finiteness and unit normal validation
  let nonFinitePos = 0
  let firstNonFinitePos = -1
  let nonFiniteNorm = 0
  let nonUnitNorm = 0
  let firstNonUnitNorm = -1
  let maxNormErr = 0
  let nonFiniteUv = 0
  let firstNonFiniteUv = -1

  for (let i = 0; i < vertCount; i++) {
    const i3 = i * 3
    const px = pack.positions[i3]!
    const py = pack.positions[i3 + 1]!
    const pz = pack.positions[i3 + 2]!
    if (!Number.isFinite(px + py + pz)) {
      nonFinitePos++
      if (firstNonFinitePos < 0) firstNonFinitePos = i
    }

    if (i3 + 2 < pack.normals.length) {
      const nx = pack.normals[i3]!
      const ny = pack.normals[i3 + 1]!
      const nz = pack.normals[i3 + 2]!
      const nLen = Math.hypot(nx, ny, nz)
      if (!Number.isFinite(nLen)) {
        nonFiniteNorm++
      } else {
        const err = Math.abs(nLen - 1)
        if (err > 0.015) {
          nonUnitNorm++
          if (firstNonUnitNorm < 0) firstNonUnitNorm = i
          if (err > maxNormErr) maxNormErr = err
        }
      }
    }

    const i2 = i * 2
    if (i2 + 1 < pack.uvs.length) {
      const u = pack.uvs[i2]!
      const v = pack.uvs[i2 + 1]!
      if (!Number.isFinite(u + v)) {
        nonFiniteUv++
        if (firstNonFiniteUv < 0) firstNonFiniteUv = i
      }
    }
  }

  if (nonFinitePos > 0) {
    addIssue('error', 'non-finite-position', 'positions', `${nonFinitePos} non-finite position(s) (first at vertex ${firstNonFinitePos})`)
  }
  if (nonFiniteNorm > 0) {
    addIssue('error', 'non-finite-normal', 'normals', `${nonFiniteNorm} non-finite normal(s)`)
  }
  if (nonUnitNorm > 0) {
    addIssue(
      'error',
      'non-unit-normal',
      'normals',
      `${nonUnitNorm} non-unit normal(s) exceeding 0.015 tolerance (max |len-1|=${maxNormErr.toFixed(4)} at vertex ${firstNonUnitNorm})`,
    )
  }
  if (nonFiniteUv > 0) {
    addIssue('error', 'non-finite-uv', 'uvs', `${nonFiniteUv} non-finite UV(s) (first at vertex ${firstNonFiniteUv})`)
  }

  // Per-triangle index bounds, positive area, and outward winding validation
  let outOfBoundsIdx = 0
  let firstBadIdx = -1
  let degenerateTris = 0
  let firstDegenerateTri = -1
  let invertedTris = 0
  let firstInvertedTri = -1

  for (let t = 0; t < triCount; t++) {
    const o = t * 3
    const i0 = pack.indices[o]!
    const i1 = pack.indices[o + 1]!
    const i2 = pack.indices[o + 2]!
    if (i0 >= vertCount || i1 >= vertCount || i2 >= vertCount) {
      outOfBoundsIdx++
      if (firstBadIdx < 0) firstBadIdx = t
      continue
    }

    const a3 = i0 * 3
    const b3 = i1 * 3
    const c3 = i2 * 3
    const e1x = pack.positions[b3]! - pack.positions[a3]!
    const e1y = pack.positions[b3 + 1]! - pack.positions[a3 + 1]!
    const e1z = pack.positions[b3 + 2]! - pack.positions[a3 + 2]!
    const e2x = pack.positions[c3]! - pack.positions[a3]!
    const e2y = pack.positions[c3 + 1]! - pack.positions[a3 + 1]!
    const e2z = pack.positions[c3 + 2]! - pack.positions[a3 + 2]!

    const cx = e1y * e2z - e1z * e2y
    const cy = e1z * e2x - e1x * e2z
    const cz = e1x * e2y - e1y * e2x
    const area2 = Math.hypot(cx, cy, cz)
    if (!Number.isFinite(area2) || area2 <= 1e-12) {
      degenerateTris++
      if (firstDegenerateTri < 0) firstDegenerateTri = t
      continue
    }

    if (a3 + 2 < pack.normals.length && b3 + 2 < pack.normals.length && c3 + 2 < pack.normals.length) {
      const nAvgX = pack.normals[a3]! + pack.normals[b3]! + pack.normals[c3]!
      const nAvgY = pack.normals[a3 + 1]! + pack.normals[b3 + 1]! + pack.normals[c3 + 1]!
      const nAvgZ = pack.normals[a3 + 2]! + pack.normals[b3 + 2]! + pack.normals[c3 + 2]!
      const d = cx * nAvgX + cy * nAvgY + cz * nAvgZ
      if (d < -1e-4 * area2) {
        invertedTris++
        if (firstInvertedTri < 0) firstInvertedTri = t
      }
    }
  }

  if (outOfBoundsIdx > 0) {
    addIssue('error', 'index-bounds', 'indices', `${outOfBoundsIdx} triangle(s) reference vertices >= ${vertCount} (first at tri ${firstBadIdx})`)
  }
  if (degenerateTris > 0) {
    addIssue('error', 'degenerate-triangles', 'indices', `${degenerateTris} zero-area/degenerate triangle(s) (first at tri ${firstDegenerateTri})`)
  }
  if (invertedTris > 0) {
    addIssue('error', 'inverted-winding', 'indices', `${invertedTris} triangle(s) have winding opposing their vertex normals (first at tri ${firstInvertedTri})`)
  }

  // Washer rotor vertex clearance check against pivot XY
  const piecesById = new Map<string, Piece>()
  for (const piece of block.pieces) piecesById.set(piece.id, piece)
  const washerPiece = piecesById.get('washer')
  const pivot = washerPiece?.pivot ?? DEFAULT_WASHER_PIVOT

  const washerGroups = pack.groups.filter(g => g.pieceId === 'washer')
  if (washerGroups.length > 0) {
    let maxR = 0
    let worstGroup = ''
    for (const g of washerGroups) {
      const end = Math.min(vertCount, g.vertOffset + g.vertCount)
      for (let v = g.vertOffset; v < end; v++) {
        const dx = pack.positions[v * 3]! - pivot[0]
        const dy = pack.positions[v * 3 + 1]! - pivot[1]
        const r = Math.hypot(dx, dy)
        if (r > maxR) {
          maxR = r
          worstGroup = g.id
        }
      }
    }
    if (maxR > MAX_ROTOR_RADIUS_M) {
      addIssue(
        'error',
        'rotor-clearance',
        worstGroup || 'washer',
        `Washer rotor XY radial extent ${maxR.toFixed(4)} m around [${pivot[0]}, ${pivot[1]}] exceeds ${MAX_ROTOR_RADIUS_M} m limit (must preserve >= 0.015 m inside 0.326 m seal)`,
      )
    }
  }

  // Structural placement checks over recorded parts
  for (const part of pack.parts) {
    const b = part.bounds
    if (b.length !== 6 || !b.every(Number.isFinite) || b[0] > b[3] || b[1] > b[4] || b[2] > b[5]) {
      addIssue('error', 'invalid-part-bounds', part.name, `Part ${part.name} has invalid bounds [${b.join(', ')}]`)
      continue
    }

    switch (part.contact) {
      case 'ground': {
        const expectedY = part.expectedY ?? 0
        if (Math.abs(b[1] - expectedY) > 0.02) {
          addIssue(
            'error',
            'ground-contact',
            part.name,
            `Ground part bottom Y=${b[1].toFixed(4)} differs from expectedY=${expectedY} by ${Math.abs(b[1] - expectedY).toFixed(4)} m (> 0.02 m)`,
          )
        }
        break
      }
      case 'rail': {
        const expectedY = part.expectedY ?? 5.72
        if (Math.abs(b[1] - expectedY) > 0.02) {
          addIssue(
            'error',
            'rail-contact',
            part.name,
            `Rail-mounted part bottom Y=${b[1].toFixed(4)} differs from expectedY=${expectedY} by ${Math.abs(b[1] - expectedY).toFixed(4)} m (> 0.02 m)`,
          )
        }
        break
      }
      case 'wall': {
        const expectedZ = part.expectedZ ?? 4
        const dzFront = Math.abs(b[2] - expectedZ)
        const dzBack = Math.abs(b[5] - expectedZ)
        if (dzFront > 0.05 && dzBack > 0.05) {
          addIssue(
            'error',
            'wall-contact',
            part.name,
            `Wall-mounted part Z=[${b[2].toFixed(4)}, ${b[5].toFixed(4)}] does not meet expectedZ=${expectedZ} within 0.05 m`,
          )
        }
        break
      }
      case 'ceiling': {
        if (part.expectedY !== undefined && Math.abs(b[4] - part.expectedY) > 0.02) {
          addIssue(
            'error',
            'ceiling-contact',
            part.name,
            `Ceiling-mounted part top Y=${b[4].toFixed(4)} differs from expectedY=${part.expectedY} by ${Math.abs(b[4] - part.expectedY).toFixed(4)} m (> 0.02 m)`,
          )
        }
        break
      }
      case 'support': {
        if (part.expectedY !== undefined && Math.abs(b[1] - part.expectedY) > 0.02) {
          addIssue(
            'error',
            'support-contact',
            part.name,
            `Support-mounted part bottom Y=${b[1].toFixed(4)} differs from expectedY=${part.expectedY} by ${Math.abs(b[1] - part.expectedY).toFixed(4)} m (> 0.02 m)`,
          )
        }
        break
      }
      case 'rotor': {
        if (washerGroups.length === 0) {
          addIssue('error', 'rotor-missing-group', part.name, 'Rotor part recorded but no mesh group with pieceId="washer" exists')
        }
        const maxHalfExtent = Math.max(
          Math.abs(b[0] - pivot[0]),
          Math.abs(b[3] - pivot[0]),
          Math.abs(b[1] - pivot[1]),
          Math.abs(b[4] - pivot[1]),
        )
        if (maxHalfExtent > MAX_ROTOR_RADIUS_M) {
          addIssue(
            'error',
            'rotor-bounds',
            part.name,
            `Rotor bounds half-extent ${maxHalfExtent.toFixed(4)} m around [${pivot[0]}, ${pivot[1]}] exceeds ${MAX_ROTOR_RADIUS_M} m`,
          )
        }
        break
      }
      case 'opening': {
        if (part.pieceId) {
          const piece = piecesById.get(part.pieceId)
          if (!piece) {
            addIssue('error', 'missing-piece', part.name, `Opening part references unknown block piece "${part.pieceId}"`)
          } else {
            const pb = piece.bounds
            const diffs = pb.map((v, k) => Math.abs(b[k]! - v))
            const maxDiff = Math.max(...diffs)
            if (maxDiff > 0.08) {
              addIssue(
                'error',
                'opening-mismatch',
                part.name,
                `Opening part bounds [${b.map(v => v.toFixed(3)).join(', ')}] differs from piece "${part.pieceId}" bounds [${pb.map(v => v.toFixed(3)).join(', ')}] by ${maxDiff.toFixed(4)} m (> 0.08 m)`,
              )
            }
          }
        }
        break
      }
      case undefined:
        break
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    partCount: pack.parts.length,
    triCount,
    vertCount,
  }
}

/** Assert that an `AnatomyPack` passes all audit checks; throw a detailed error listing failures otherwise. */
export function assertAnatomyClean(pack: AnatomyPack, block: Block): void {
  const report = auditAnatomy(pack, block)
  if (!report.ok) {
    const lines = report.errors.map(e => `- [${e.code}] (${e.part}): ${e.message}`)
    throw new Error(
      `Anatomy audit failed with ${report.errors.length} error(s) (parts=${report.partCount}, tris=${report.triCount}, verts=${report.vertCount}):\n${lines.join('\n')}`,
    )
  }
}
