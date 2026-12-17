import { bakeVertexLight, encodeSkyAsset } from '../src/vertex-light-asset.ts'
import { SKY_ASSET } from '../src/render/gl/vertex-light.ts'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { usesOrchard } from '../src/scene.ts'
import { queens } from '../src/block.ts'
import { compileBlock } from '../src/sectors.ts'
import { generate } from '../src/scenery/index.ts'
import { interiors } from '../src/interiors.ts'
import { pack } from '../src/pack.ts'
import { compileSurfaces } from '../src/surfaces.ts'
import { compileAnatomy } from '../src/anatomy/build-block.ts'
import { encodeAnatomyPack } from '../src/anatomy/mesh-codec.ts'

const { positionals: [out, file, ...rest], values } = parseArgs({
  allowPositionals: true,
  options: { anatomy: { type: 'string' } },
})
if (!out || rest.length) throw Error('Use node tools/build.ts new-output-dir [source.json] [--anatomy directory]')
const source = file ? JSON.parse(readFileSync(file, 'utf8')) : queens()
const block = compileBlock(source)
const surfaces = compileSurfaces(block)
const anatomy = values.anatomy || usesOrchard(block) ? compileAnatomy(block, values.anatomy) : null
const { manifest, buffers } = pack(block, [...generate(block, surfaces), ...interiors(block)])
const worldRaw = Buffer.from(JSON.stringify(block))
const surfacesRaw = Buffer.from(JSON.stringify(surfaces))
const anatomyRaw = anatomy ? encodeAnatomyPack(anatomy) : null
const samples = bakeVertexLight(block, surfaces, anatomy)
const vertexLight = encodeSkyAsset(worldRaw, surfacesRaw, anatomyRaw, samples)
mkdirSync(out)
for (const [f, bytes] of buffers) writeFileSync(join(out, f), bytes, { flag: 'wx' })
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest))
writeFileSync(join(out, 'world.json'), worldRaw)
writeFileSync(join(out, 'surfaces.json'), surfacesRaw)
if (anatomyRaw) writeFileSync(join(out, 'anatomy.bin'), anatomyRaw)
writeFileSync(join(out, SKY_ASSET), vertexLight)
console.log(
  block.revision,
  block.sectors.length,
  'sectors',
  manifest.instances.length,
  'assemblies',
  surfaces.quads.length + surfaces.tris.length,
  'surfaces',
  samples.length,
  'vertex light samples',
  anatomy?.groups.length ?? 0,
  'anatomy groups',
  Math.floor((anatomy?.indices.length ?? 0) / 3),
  'anatomy tris',
  manifest.resources.reduce((n, v) => n + v.count, 0),
  'splats',
  manifest.resources.reduce((n, v) => n + v.bytes, 0),
  'bytes',
)
