import { usesOrchard } from './scene.ts'
import type {Assembly} from './scenery/paint.ts'
import type {Block} from './sectors.ts'
import {createHash} from 'node:crypto'
import {endianness} from 'node:os'

const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]
export function pack(block:Block, assemblies:Assembly[]){
 if(endianness()!=='LE')throw Error('Authoring requires a little-endian host')
 const buffers=new Map<string,Buffer>()
 const regions=structuredClone(block.regions)
 const parts=[...assemblies].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)
 const resources=parts.map(({id,region,positions,normals,radii,colors})=>{
  const zone=regions.find(r=>r.id===region)
  const count=radii.length
  if(!zone||!/^[a-zA-Z0-9_-]{1,64}$/.test(id))throw Error('Bad assembly '+id+' in '+region)
  if(!count||count>2e6||positions.length!==3*count||normals.length!==3*count||colors.length!==4*count)
    throw Error('Invalid channels in '+id)
  // weather() translates the carriage across [-28,56) metres, then wraps.
  // A receiver can cull whole regions before applying that presentation motion.
  const train=usesOrchard(block)&&id==='train'
  const left=train?-28:0,right=train?56:0
  for(let i=0;i<count;i++){
   const j=3*i,r=radii[i]
   if(!(Math.abs(Math.hypot(normals[j],normals[j+1],normals[j+2])-1)<.01))throw Error('Invalid normal on '+id+' '+i)
   for(let k=0;k<3;k++){
    const p=positions[j+k]
    if(!(r>0&&Number.isFinite(p+r)))throw Error('Invalid position or radius in '+id)
    zone.bounds[k]=Math.min(zone.bounds[k],p-r+(k===0?left:0))
    zone.bounds[k+3]=Math.max(zone.bounds[k+3],p+r+(k===0?right:0))
   }
  }
  const file=id+'.bin'
  if(buffers.has(file))throw Error('Duplicate assembly '+id)
  const bytes=Buffer.concat([positions,normals,radii,colors].map(v=>new Uint8Array(v.buffer,v.byteOffset,v.byteLength)))
  buffers.set(file,bytes)
  return {id,file,count,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),layout:'static',jointCount:0}
 })
 const instances=parts.map(({id,region})=>({id,region,resource:id,transform:[...identity]}))
 return {manifest:{version:'1.0',required:['spheres'],resources,instances,regions},buffers}
}
