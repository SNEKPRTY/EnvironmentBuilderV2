import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { queens } from '../src/block.ts'
import { compileBlock } from '../src/sectors.ts'
import { compileExpr, evalExpr, loadAnatomyCatalog, compileAnatomyFromDir } from '../src/anatomy/engine.ts'
import { compileAnatomy, DEFAULT_ANATOMY_DIR } from '../src/anatomy/build-block.ts'
import { assertAnatomyClean, auditAnatomy } from '../src/anatomy/audit.ts'
import { AnatomyBuilder } from '../src/anatomy/kit.ts'
import { decodeAnatomyPack, encodeAnatomyPack, type AnatomyPack } from '../src/anatomy/mesh-codec.ts'
import { renderAnatomySolids } from '../src/render/anatomy-raster.ts'
import { automataMaterials } from '../src/automata/materials.ts'
import { bundleViewer, loadBlockAssets } from '../viewer/bundle.ts'

function computeGroupBounds(pack: AnatomyPack, groupId: string) {
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  let found = 0
  for (const g of pack.groups) {
    if (g.id !== groupId) continue
    found++
    for (let v = g.vertOffset; v < g.vertOffset + g.vertCount; v++) {
      const i3 = v * 3
      const x = pack.positions[i3]!
      const y = pack.positions[i3 + 1]!
      const z = pack.positions[i3 + 2]!
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
    }
  }
  assert.ok(found > 0, `Expected at least one mesh group with id "${groupId}"`)
  return { minX, minY, minZ, maxX, maxY, maxZ }
}

function makeSmokeAnatomyPack(): AnatomyPack {
  const builder = new AnatomyBuilder()

  // Static backing plate (opaque, partId >= 1)
  builder.box([4.2, 0.2, 10.75, 5.8, 1.36, 10.95], {
    id: 'smoke-wall',
    sector: 'laundry',
    layer: 0,
    role: 'inside',
    finish: 'enamel',
    tint: 0xd0d8dc,
  })

  // Washer rotor bar offset asymmetrically from pivot [5, 0.78, 10.4] so rotation moves rendered pixels clearly
  builder.box([5.02, 0.73, 10.35, 5.27, 0.83, 10.42], {
    id: 'smoke-washer-rotor',
    sector: 'laundry',
    layer: 0,
    role: 'inside',
    finish: 'chrome',
    tint: 0x30e1b9,
    pieceId: 'washer',
  })

  // Translucent glass pane in front of wall and rotor
  builder.box([4.3, 0.3, 10.2, 5.7, 1.25, 10.22], {
    id: 'smoke-glass',
    sector: 'laundry',
    layer: 0,
    role: 'inside',
    finish: 'glass',
    tint: 0x6ba3c9,
    opacity: 0.4,
  })

  return builder.finish(['washer'])
}

test('evalExpr & compileExpr handle arithmetic, precedence, ternary, builtins, dotted access, caching, and safe parsing', () => {
  const scope = {
    a: 3,
    b: 4,
    obj: { nested: { scale: 2.5, flag: true }, items: [10, 20, 30] },
    palette: { red: 0xea4f36 },
  }

  // Arithmetic & operator precedence
  assert.equal(evalExpr('1 + 2 * 3 - 4 / 2', scope), 5)
  assert.equal(evalExpr('(1 + 2) * 3', scope), 9)
  assert.equal(evalExpr('17 % 5', scope), 2)
  assert.equal(evalExpr('-a + +b', scope), 1)
  assert.equal(evalExpr('!0 && a < b', scope), 1)

  // Comparisons, logical operators & ternary
  assert.equal(evalExpr('a < b && b <= 4 ? 100 : 200', scope), 100)
  assert.equal(evalExpr('a > b || b != 4 ? 10 : a == 3 ? 42 : 0', scope), 42)
  assert.equal(evalExpr('b >= 4 ? (a == 3 ? 7 : 8) : 9', scope), 7)

  // Math builtins
  assert.equal(evalExpr('clamp(1.75, 0, 1)', scope), 1)
  assert.equal(evalExpr('clamp(-0.5, 0, 1)', scope), 0)
  assert.equal(evalExpr('lerp(10, 20, 0.25)', scope), 12.5)
  assert.equal(evalExpr('mix(4, 12, 0.5)', scope), 8)
  const h1 = evalExpr("hash(1, 'washer', a)", scope)
  const h2 = evalExpr("hash(1, 'washer', 3)", scope)
  assert.equal(h1, h2)
  assert.ok(h1 >= 0 && h1 < 1, `Expected deterministic hash in [0, 1), got ${h1}`)
  assert.notEqual(h1, evalExpr("hash(2, 'washer', 3)", scope))

  // Dotted & indexed member access + palette ref
  assert.equal(evalExpr('obj.nested.scale * obj.items[1] + obj.items.length', scope), 53)
  assert.equal(evalExpr('$red', scope), 0xea4f36)

  // Error messages with position and scope context
  assert.throws(
    () => evalExpr('missingIdent + 1', scope),
    /Unknown identifier "missingIdent" in expression "missingIdent \+ 1"/,
  )
  assert.throws(
    () => compileExpr('1 + * 2'),
    /position 4.*1 \+ \* 2/,
  )
  assert.throws(
    () => evalExpr('obj.__proto__', scope),
    /Disallowed property "__proto__"/,
  )

  // AST caching returns identical reference for identical expression strings
  const expr = 'clamp(a * obj.nested.scale, 0, 10)'
  assert.strictEqual(compileExpr(expr), compileExpr(expr))

  // Security: confirm engine.ts never calls eval() or new Function()
  const engineSrc = readFileSync(join(import.meta.dirname, '..', 'src', 'anatomy', 'engine.ts'), 'utf8')
  assert.equal(/\beval\s*\(/.test(engineSrc), false, 'engine.ts must not invoke eval()')
  assert.equal(/\bnew\s+Function\b/.test(engineSrc), false, 'engine.ts must not invoke new Function()')
})

test('loadAnatomyCatalog & compileAnatomyFromDir pass audit on default and parameterized queens() blocks', () => {
  const catalog = loadAnatomyCatalog(DEFAULT_ANATOMY_DIR)
  assert.equal(catalog.manifest.version, 1)
  assert.ok(catalog.catalogs.length >= 4)

  const defaultBlock = compileBlock(queens())
  const defaultPack = compileAnatomy(defaultBlock)
  const defaultReport = auditAnatomy(defaultPack, defaultBlock)

  assert.equal(defaultReport.ok, true)
  assert.equal(defaultReport.errors.length, 0)
  assert.ok(defaultReport.triCount > 0 && defaultReport.triCount < 180_000, `triCount=${defaultReport.triCount}`)

  const replaced = new Set(defaultPack.replacedAssemblyIds)
  for (const expectedReplaced of ['face-grocery', 'washroom', 'washer', 'rail', 'train', 'hydrant', 'column-0-35', 'neighbours']) {
    assert.ok(replaced.has(expectedReplaced), `Expected "${expectedReplaced}" in replacedAssemblyIds`)
  }
  assert.ok(defaultPack.groups.some(g => g.id === 'machines'), 'Expected crafted "machines" mesh group in AnatomyPack')
  for (const expectedKept of ['tree-west', 'tree-east', 'tree-cafe']) {
    assert.equal(replaced.has(expectedKept), false, `Expected organic "${expectedKept}" to remain as splats`)
  }

  // Parameterized block adaptation
  const modifiedBlock = compileBlock(queens({ front: 5, groceryFloor: 0.22, awningDepth: 2.0 }))
  const modifiedPack = compileAnatomyFromDir(DEFAULT_ANATOMY_DIR, modifiedBlock)
  assertAnatomyClean(modifiedPack, modifiedBlock)
  const modReport = auditAnatomy(modifiedPack, modifiedBlock)
  assert.equal(modReport.errors.length, 0)

  const doorBounds = computeGroupBounds(modifiedPack, 'door-grocery')
  assert.ok(Math.abs(doorBounds.minY - 0.22) < 0.02, `door-grocery minY=${doorBounds.minY} should adapt to groceryFloor=0.22`)
  assert.ok(doorBounds.minZ < 5.0 && doorBounds.maxZ > 5.0, `door-grocery Z=[${doorBounds.minZ}, ${doorBounds.maxZ}] should center on front=5`)

  const canopyBounds = computeGroupBounds(modifiedPack, 'canopy')
  assert.ok(Math.abs(canopyBounds.maxZ - 5.0) < 0.02, `canopy maxZ=${canopyBounds.maxZ} should meet front=5`)
  assert.ok(canopyBounds.minZ <= 3.05 && canopyBounds.minZ >= 2.9, `canopy minZ=${canopyBounds.minZ} should reflect awningDepth=2.0`)
})

test('auditAnatomy catches oversized washer rotor (r > 0.308) and invalid ground contact', () => {
  const block = compileBlock(queens())

  // 1. Oversized washer rotor (> 0.308 m around pivot [5, 0.78, 10.4])
  const rotorBuilder = new AnatomyBuilder()
  rotorBuilder.box(
    [4.6, 0.4, 10.35, 5.4, 1.16, 10.42],
    {
      id: 'washer',
      sector: 'laundry',
      layer: 0,
      role: 'inside',
      finish: 'chrome',
      tint: 0xcfdbe0,
      pieceId: 'washer',
    },
    {
      name: 'oversized-rotor',
      assembly: 'washer',
      contact: 'rotor',
    },
  )
  const oversizedPack = rotorBuilder.finish(['washer'])
  const rotorReport = auditAnatomy(oversizedPack, block)
  assert.equal(rotorReport.ok, false)
  assert.ok(
    rotorReport.errors.some(e => e.code === 'rotor-clearance' || e.code === 'rotor-bounds'),
    `Expected rotor clearance/bounds error, got ${JSON.stringify(rotorReport.errors)}`,
  )

  // 2. Floating ground-contact part
  const groundBuilder = new AnatomyBuilder()
  groundBuilder.box(
    [-1.1, 0.35, 0.2, -0.9, 1.0, 0.4],
    {
      id: 'hydrant',
      sector: 'sidewalk',
      layer: 0,
      role: 'outside',
      finish: 'enamel',
      tint: 0xcc3129,
    },
    {
      name: 'floating-hydrant',
      assembly: 'hydrant',
      contact: 'ground',
      expectedY: 0,
    },
  )
  const floatingPack = groundBuilder.finish(['hydrant'])
  const groundReport = auditAnatomy(floatingPack, block)
  assert.equal(groundReport.ok, false)
  assert.ok(
    groundReport.errors.some(e => e.code === 'ground-contact' && e.part === 'floating-hydrant'),
    `Expected ground-contact error, got ${JSON.stringify(groundReport.errors)}`,
  )
})

test('encodeAnatomyPack / decodeAnatomyPack AN01 roundtrip preserves buffers, groups, labels, and replacedAssemblyIds', () => {
  const builder = new AnatomyBuilder()
  builder.box(
    [5.2, 1.4, 3.95, 5.8, 1.8, 3.99],
    {
      id: 'sign-panel',
      sector: 'laundry',
      layer: 0,
      role: 'outside',
      finish: 'enamel',
      tint: 0x165a4c,
      opacity: 1,
      emissive: 0.25,
      pieceId: 'door-laundry',
      label: { text: 'OPEN\n洗衣', fg: 0xffffff },
    },
    {
      name: 'sign-plaque',
      assembly: 'door-laundry',
      contact: 'wall',
      expectedZ: 4,
    },
  )

  builder.box([5.2, 0.4, 3.99, 5.8, 1.35, 4.01], {
    id: 'pane',
    sector: 'laundry',
    layer: 0,
    role: 'outside',
    finish: 'glass',
    tint: 0x6ba3c9,
    opacity: 0.28,
  })

  const original = builder.finish(['door-laundry', 'face-laundry'])
  assert.ok(original.parts.length > 0)

  const encoded = encodeAnatomyPack(original)
  assert.equal(String.fromCharCode(encoded[0]!, encoded[1]!, encoded[2]!, encoded[3]!), 'AN01')
  const decoded = decodeAnatomyPack(encoded)

  assert.equal(decoded.version, 1)
  assert.deepEqual(decoded.positions, original.positions)
  assert.deepEqual(decoded.normals, original.normals)
  assert.deepEqual(decoded.uvs, original.uvs)
  assert.deepEqual(decoded.partIds, original.partIds)
  assert.deepEqual(decoded.indices, original.indices)
  assert.deepEqual(decoded.groups, original.groups)
  assert.deepEqual(decoded.groups[0]!.label, { text: 'OPEN\n洗衣', fg: 0xffffff })
  assert.deepEqual(decoded.replacedAssemblyIds, original.replacedAssemblyIds)
  // AN01 intentionally omits authoring-only parts records on decode
  assert.deepEqual(decoded.parts, [])

  // Also roundtrip the full Queens AnatomyPack cleanly
  const defaultPack = compileAnatomy(compileBlock(queens()))
  const fullDecoded = decodeAnatomyPack(encodeAnatomyPack(defaultPack))
  assert.equal(fullDecoded.positions.length, defaultPack.positions.length)
  assert.equal(fullDecoded.normals.length, defaultPack.normals.length)
  assert.equal(fullDecoded.uvs.length, defaultPack.uvs.length)
  assert.equal(fullDecoded.partIds.length, defaultPack.partIds.length)
  assert.equal(fullDecoded.indices.length, defaultPack.indices.length)
  assert.deepEqual(fullDecoded.groups, defaultPack.groups)
  assert.deepEqual(fullDecoded.replacedAssemblyIds, defaultPack.replacedAssemblyIds)
  assert.deepEqual(fullDecoded.parts, [])
})

test('renderAnatomySolids renders opaque/translucent passes, writes owner >= 2000, and rotates washer via pieceOffsets', () => {
  const pack = makeSmokeAnatomyPack()
  const w = 160
  const h = 120
  const cam = {
    eye: [5.0, 0.78, 9.1] as const,
    target: [5.0, 0.78, 10.6] as const,
    fov: 0.9,
    width: w,
    height: h,
    background: 0x16192c,
    ambient: 0.7,
    light: [-0.35, 0.55, -0.75] as const,
  }

  const renderFrame = (angleRad: number) => {
    const data = new Uint8ClampedArray(w * h * 4)
    for (let i = 0; i < w * h; i++) {
      data[i * 4] = 0x16
      data[i * 4 + 1] = 0x19
      data[i * 4 + 2] = 0x2c
      data[i * 4 + 3] = 255
    }
    const depth = new Float32Array(w * h).fill(Infinity)
    const owner = new Int32Array(w * h).fill(-1)

    renderAnatomySolids(pack, {
      view: cam,
      data,
      depth,
      owner,
      materials: automataMaterials,
      pass: 'opaque',
      pieceOffsets: {
        washer: { angle: angleRad, axis: 'z', pivot: [5, 0.78, 10.4] },
      },
    })

    let solidCount = 0
    const opaqueDepthSnapshot = depth.slice()
    const opaqueOwnerSnapshot = owner.slice()
    const opaqueDataSnapshot = data.slice()
    for (let i = 0; i < owner.length; i++) {
      if (owner[i]! >= 2000) {
        solidCount++
        assert.ok(Number.isFinite(depth[i]!) && depth[i]! < 10)
      }
    }
    assert.ok(solidCount > 100, `Expected solid pixels with owner >= 2000, got ${solidCount}`)
    assert.equal(owner[0], -1, 'Corner sky pixel must keep owner -1')

    renderAnatomySolids(pack, {
      view: cam,
      data,
      depth,
      owner,
      materials: automataMaterials,
      pass: 'translucent',
    })

    // Translucent glass pane blends over opaque pixels without mutating depth or owner
    assert.deepEqual(depth, opaqueDepthSnapshot, 'Translucent pass must preserve opaque depth')
    assert.deepEqual(owner, opaqueOwnerSnapshot, 'Translucent pass must preserve opaque owner')
    let blendedDiffs = 0
    for (let i = 0; i < data.length; i += 4) {
      if (
        data[i] !== opaqueDataSnapshot[i] ||
        data[i + 1] !== opaqueDataSnapshot[i + 1] ||
        data[i + 2] !== opaqueDataSnapshot[i + 2]
      ) {
        blendedDiffs++
      }
    }
    assert.ok(blendedDiffs > 100, `Expected translucent glass pass to blend pixels, got ${blendedDiffs}`)
    return { data, depth, owner }
  }

  const frame0 = renderFrame(0)
  const frame90 = renderFrame(Math.PI * 0.5)

  // Rotating washer rotor by 90 degrees around pivot must change rendered rotor pixels & depths
  let diffPixels = 0
  for (let i = 0; i < frame0.owner.length; i++) {
    if (frame0.owner[i] !== frame90.owner[i] || Math.abs(frame0.depth[i]! - frame90.depth[i]!) > 1e-3) {
      diffPixels++
    }
  }
  assert.ok(diffPixels > 20, `Expected rotating washer rotor via pieceOffsets to move pixels, got ${diffPixels}`)
})

test('tools/build.ts, loadBlockAssets, bundleViewer, and viewer/build.ts emit and hash-verify scene/anatomy.bin', async t => {
  const tmp = mkdtempSync(join(tmpdir(), 'anatomy-build-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const blockDir = join(tmp, 'block')
  const viewerDir = join(tmp, 'viewer-snekprty')

  const blockRes = spawnSync(process.execPath, ['tools/build.ts', blockDir], { encoding: 'utf8' })
  assert.equal(blockRes.status, 0, blockRes.stderr)
  assert.ok(existsSync(join(blockDir, 'anatomy.bin')), 'tools/build.ts must emit anatomy.bin')

  const anatomyBytes = readFileSync(join(blockDir, 'anatomy.bin'))
  const decoded = decodeAnatomyPack(anatomyBytes)
  assert.ok(decoded.groups.length > 0)

  const assets = await loadBlockAssets({ blockDir, profile: 'automata' })
  assert.ok(assets.anatomyRaw, 'loadBlockAssets must load anatomy.bin')
  assert.match(assets.hashes.anatomy ?? '', /^[0-9a-f]{64}$/)

  const automataBundle = await bundleViewer({
    profile: 'automata',
    hashes: assets.hashes,
    reference: null,
  })
  assert.ok(automataBundle.js.includes(assets.hashes.anatomy!), 'automata viewer.js must embed ANATOMY_HASH')
  assert.ok(automataBundle.js.includes('scene/anatomy.bin'), 'automata viewer.js must fetch scene/anatomy.bin')

  const viewerRes = spawnSync(process.execPath, ['viewer/build.ts', blockDir, viewerDir, '--profile', 'snekprty'], {
    encoding: 'utf8',
  })
  assert.equal(viewerRes.status, 0, viewerRes.stderr)
  assert.ok(existsSync(join(viewerDir, 'scene', 'anatomy.bin')), 'viewer/build.ts must emit scene/anatomy.bin')
  assert.deepEqual(readFileSync(join(viewerDir, 'scene', 'anatomy.bin')), anatomyBytes)
})
