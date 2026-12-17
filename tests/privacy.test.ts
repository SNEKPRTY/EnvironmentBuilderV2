import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'
import { checkViewer } from '../viewer/bundle.ts'

const FORBIDDEN_TOKENS = [
  'snekprty',
  'duelPalette',
  'DUEL_RAMPS',
  'surfaceAtlas',
  'signAtlas',
  'cast-a',
  'cast-b',
  'shadeStudioActor',
  'frameNotes',
  'data:image/png;base64,',
  'src/private/',
  'packages/studio-render/',
  'fabricAtlas',
  'wardrobe-raster',
  'drawHairCards',
  'finishStudioFrame',
] as const

const FORBIDDEN_HTML_IDS = [
  'id="inspector"',
  'id="pin-btn"',
  'id="env-style"',
] as const

const run = (...args: string[]) => spawnSync(process.execPath, args, { encoding: 'utf8' })

function listFilesRecursively(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...listFilesRecursively(fullPath))
    } else if (entry.isFile()) {
      files.push(fullPath)
    }
  }
  return files.sort()
}

test('automata viewer build excludes private/studio tokens, studio UI, and rejects --cast', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'automata-privacy-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const blockDir = join(tmp, 'block')
  const outDir = join(tmp, 'automata-viewer')
  const badOutDir = join(tmp, 'automata-viewer-with-cast')

  const blockBuild = run('tools/build.ts', blockDir)
  assert.equal(blockBuild.status, 0, blockBuild.stderr)

  const viewerBuild = run('viewer/build.ts', blockDir, outDir, '--profile', 'automata')
  assert.equal(viewerBuild.status, 0, viewerBuild.stderr)

  const emittedFiles = listFilesRecursively(outDir)
  const relPaths = emittedFiles.map(file => relative(outDir, file).replaceAll('\\', '/'))
  for (const required of ['index.html', 'style.css', 'viewer.js', 'world-trace.json', 'scene/manifest.json', 'scene/world.json', 'scene/surfaces.json']) {
    assert.ok(relPaths.includes(required), `Expected emitted file ${required}`)
  }

  for (const file of emittedFiles) {
    const rel = relative(outDir, file).replaceAll('\\', '/')
    const text = readFileSync(file).toString('utf8')
    for (const token of FORBIDDEN_TOKENS) {
      assert.equal(
        text.includes(token),
        false,
        `Emitted file ${rel} must not contain forbidden token ${JSON.stringify(token)}`,
      )
    }
  }

  const indexHtml = readFileSync(join(outDir, 'index.html')).toString('utf8')
  for (const htmlId of FORBIDDEN_HTML_IDS) {
    assert.equal(
      indexHtml.includes(htmlId),
      false,
      `index.html must not contain ${htmlId} in automata profile`,
    )
  }

  const rejected = run('viewer/build.ts', blockDir, badOutDir, '--profile', 'automata', '--cast', blockDir)
  assert.notEqual(rejected.status, 0, 'Expected --profile automata --cast to fail')
  assert.match(rejected.stderr, /--cast requires --profile snekprty/)
  assert.equal(existsSync(badOutDir), false, 'Rejected build must not create output directory')
})

test('checkViewer blocks packages/studio-render inputs and studio-render tokens in automata profile', () => {
  assert.throws(
    () =>
      checkViewer('automata', 'console.log("clean")', {
        inputs: { 'packages/studio-render/src/textiles.ts': { bytes: 1, imports: [] } },
        outputs: {},
      }),
    /Forbidden studio\/private input/,
  )
  for (const token of ['fabricAtlas', 'wardrobe-raster', 'drawHairCards', 'finishStudioFrame']) {
    assert.throws(
      () => checkViewer('automata', `const leak = ${JSON.stringify(token)};`),
      new RegExp(`Forbidden studio/private token "${token}"`),
    )
  }
})
