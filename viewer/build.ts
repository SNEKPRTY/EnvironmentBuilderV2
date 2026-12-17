import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bundleViewer, loadBlockAssets, type ViewerProfile } from './bundle.ts'
import { trace } from './trace.ts'

const USAGE = 'Use node viewer/build.ts <block-folder> <new-viewer-folder> [neutral-pair] [--profile snekprty|automata] [--cast <review-dir>] [--overwrite]'

function parseProfile(value: string): ViewerProfile {
  if (value === 'snekprty' || value === 'automata') return value
  throw new Error(`Invalid --profile "${value}". Expected snekprty or automata.`)
}

function readOptionValue(argv: string[], index: number, flag: string, inline?: string): { value: string; nextIndex: number } {
  const value = inline ?? argv[index + 1]
  if (!value || (!inline && value.startsWith('-'))) {
    throw new Error(`Missing value for ${flag}`)
  }
  return { value, nextIndex: inline !== undefined ? index : index + 1 }
}

function parseArgs(argv: string[]) {
  const positional: string[] = []
  let profile: ViewerProfile = 'automata'
  let castDir: string | undefined
  let overwrite = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--overwrite') {
      overwrite = true
    } else if (arg === '--profile' || arg.startsWith('--profile=')) {
      const inline = arg.startsWith('--profile=') ? arg.slice('--profile='.length) : undefined
      const parsed = readOptionValue(argv, i, '--profile', inline)
      profile = parseProfile(parsed.value)
      i = parsed.nextIndex
    } else if (arg === '--cast' || arg.startsWith('--cast=')) {
      const inline = arg.startsWith('--cast=') ? arg.slice('--cast='.length) : undefined
      const parsed = readOptionValue(argv, i, '--cast', inline)
      castDir = parsed.value
      i = parsed.nextIndex
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else {
      positional.push(arg)
    }
  }

  const [input, output, pair, ...extra] = positional
  if (!input || !output || extra.length > 0) {
    throw new Error(USAGE)
  }
  if (castDir && profile !== 'snekprty') {
    throw new Error('--cast requires --profile snekprty')
  }
  return { input, output, pair, profile, castDir, overwrite }
}

const { input, output, pair, profile, castDir, overwrite } = parseArgs(process.argv.slice(2))

const { manifest, world, surfacesRaw, anatomyRaw, worldData, scene, resources, hashes, reference, cast } =
  await loadBlockAssets({
    blockDir: input,
    profile,
    pairDir: pair,
    castDir,
  })

const worldTrace = trace(worldData, scene.packageHash)
const bundled = await bundleViewer({
  profile,
  hashes,
  reference,
  cast,
})

if (overwrite) {
  await rm(output, { recursive: true, force: true })
  await mkdir(output, { recursive: true })
} else {
  await mkdir(output)
}

await mkdir(join(output, 'scene'))
resources.set('manifest.json', manifest)
resources.set('world.json', world)
resources.set('surfaces.json', surfacesRaw)
if (anatomyRaw) {
  resources.set('anatomy.bin', anatomyRaw)
}

for (const [file, bytes] of resources) {
  await writeFile(join(output, 'scene', file), bytes, { flag: 'wx' })
}
await writeFile(join(output, 'viewer.js'), bundled.js, { flag: 'wx' })
await writeFile(join(output, 'style.css'), bundled.css, { flag: 'wx' })
await writeFile(join(output, 'world-trace.json'), JSON.stringify(worldTrace, null, 2), { flag: 'wx' })
await writeFile(join(output, 'index.html'), bundled.html, { flag: 'wx' })

console.log('Viewer', output, profile, scene.manifest.instances.length, 'assemblies', scene.packageHash)
