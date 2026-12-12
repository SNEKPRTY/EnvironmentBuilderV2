import { scaleReference } from './reference.ts'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'
import { loadScene } from '@automataframework/splat'
import { trace } from './trace.ts'

const [input, output, pair] = process.argv.slice(2)
if (!input || !output) throw new Error('Use node viewer/build.ts block-folder new-viewer-folder [neutral-pair]')
const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const manifest = await readFile(join(input,'manifest.json'))
const world = await readFile(join(input,'world.json'))
const data = JSON.parse(world.toString())
const {revision, ...body} = data
if (revision!==hash(JSON.stringify(body))) throw new Error('World revision hash mismatch')
const resources = new Map<string,Buffer>()
const scene = await loadScene(manifest,async file => {
  const bytes = await readFile(join(input,file))
  resources.set(file,bytes)
  return bytes
})
for (const r of data.regions) {
  if (!scene.manifest.regions.some(v=>v.id===r.id)) throw new Error('Unlisted world region '+r.id)
}
const reference = pair ? await scaleReference(pair,resources) : null
const proof = trace(data,scene.packageHash)
const result = await build({
  entryPoints:[join(import.meta.dirname,'app.ts')], write:false, bundle:true, minify:true,
  platform:'browser', format:'esm', target:'es2022', legalComments:'inline',
  define:{ REFERENCE:JSON.stringify(reference), PACKAGE_HASH:JSON.stringify(scene.packageHash), WORLD_HASH:JSON.stringify(hash(world)) },
})
const page = await readFile(join(import.meta.dirname,'index.html'))
const style = await readFile(join(import.meta.dirname,'style.css'))
await mkdir(output)
await mkdir(join(output,'scene'))
resources.set('manifest.json',manifest)
resources.set('world.json',world)
for (const [file,bytes] of resources) await writeFile(join(output,'scene',file),bytes,{flag:'wx'})
await writeFile(join(output,'viewer.js'),result.outputFiles[0].contents)
await writeFile(join(output,'style.css'),style)
await writeFile(join(output,'world-trace.json'),JSON.stringify(proof,null,2))
await writeFile(join(output,'index.html'),page)
console.log('Viewer',output,scene.manifest.instances.length,'assemblies',scene.packageHash)
