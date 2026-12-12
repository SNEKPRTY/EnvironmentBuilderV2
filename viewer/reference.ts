import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadScene, validateManifest, type Cloud } from '@automataframework/splat'
import { solvePose, type Rig } from '@portable-scene/player'
import { palette } from './palette.ts'

const colors = new Set(palette)

/** The neutral export tags jacket, trousers and footwear as regions 5–7.
 * Test the samples too, so changing only the palette declaration cannot pass. */
export function checkOutfit(cloud:Pick<Cloud,'regions'|'positions'|'colors'>, height:number) {
  const counts = new Uint32Array(11)
  for (const [i,region] of cloud.regions.entries()) {
    const k = 4*i, c = cloud.colors
    if (!colors.has((c[k]<<16)|(c[k+1]<<8)|c[k+2]) || c[k+3]!==255) {
      throw Error('Expected opaque Resurrect 64 actor colors')
    }
    const x = Math.abs(cloud.positions[3*i])/height, y = cloud.positions[3*i+1]/height
    if (region>=counts.length || (region===0 && x<.085 && y>.14 && y<.78)) {
      throw Error('Unsupported or uncovered actor region')
    }
    counts[region]++
  }
  if (counts[5]<.1*cloud.regions.length || counts[6]<.1*cloud.regions.length ||
      counts[7]<.01*cloud.regions.length) throw Error('Expected jacket, trousers and shoes')
}

function cleanRig(input:Rig, count:number):Rig {
  const {height,joints} = input
  if (!Number.isFinite(height) || height<=0 || joints.length!==count) throw Error('Invalid actor binding')
  const rig = {height,joints:joints.map(({name,parent,position},i)=>{
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || !Number.isInteger(parent) || parent>=i ||
        parent<(i?0:-1) || !Array.isArray(position) || position.length!==3 ||
        !position.every(Number.isFinite)) throw Error('Invalid actor joint')
    return {name,parent,position}
  })}
  if (!solvePose(rig,{idle:1}).palette.every(Number.isFinite)) throw Error('Invalid actor pose')
  return rig
}

/** Validate the complete pair. Emit just one verified buffer, a fresh
 * one-resource manifest and the joint data needed for posing. */
export async function scaleReference(folder:string, resources:Map<string,Buffer>) {
  const read = (name:string)=>readFile(join(folder,name))
  const behavior = JSON.parse((await read('behavior.json')).toString())
  if (behavior.version!=='1.0' || behavior.player!=='1.0.0' || behavior.hz!==60 ||
      !Array.isArray(behavior.actors) || behavior.actors.length!==2 ||
      JSON.stringify(behavior.palette)!==JSON.stringify(palette)) throw Error('Expected neutral Resurrect 64 pair')
  const manifest = validateManifest(await read('manifest.json'))
  const ids = new Set(behavior.actors.map((a:{resource:string})=>a.resource))
  if (ids.size!==2 || manifest.resources.length!==2 || manifest.instances.length!==2 ||
      manifest.resources.some(r=>r.layout!=='skin4'||!ids.has(r.id)) ||
      new Set(manifest.instances.map(i=>i.resource)).size!==2) throw Error('Invalid actor bindings')
  const buffers = new Map<string,Buffer>()
  const pair = await loadScene(manifest,async file=>{
    const bytes=await read(file)
    buffers.set(file,bytes)
    return bytes
  })
  const models = behavior.actors.map((a:{resource:string,rig:Rig})=>{
    const row=manifest.resources.find(r=>r.id===a.resource)!
    const rig=cleanRig(a.rig,row.jointCount)
    checkOutfit(pair.clouds.get(a.resource)!,rig.height)
    return {rig,row}
  })
  const {rig,row}=models[1]
  const id='scale', file='scale.bin'
  if (resources.has(file)) throw Error('Reserved actor filename '+file)
  resources.set(file,buffers.get(row.file)!)
  const single=validateManifest({version:'1.0',required:['spheres','skin4'],
    resources:[{...row,id,file}],instances:[{id,resource:id,region:id,
      transform:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]}],
    regions:[{id,bounds:[-rig.height,0,-rig.height,rig.height,rig.height*1.1,rig.height],dependencies:[]}]})
  return {rig,manifest:single}
}
