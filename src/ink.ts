import {createRequire} from 'node:module'
import type {Paint,Vec3} from './scenery/paint.ts'
// The pinned authoring toolkit has a CommonJS entry. It never enters the player.
const studio=createRequire(import.meta.url)('@shapeshift-labs/ink-studio')
let template:Vec3[]|undefined
function orb(){
 if(template)return template
 const {makeBuilder,makeSculpt,KIT}=studio.load()
 const b=makeBuilder(73), sculpt=KIT.sculpt(makeSculpt(b))
 sculpt.ball([0,0,0],1,{r:[1,2,3,4]},{res:.26})
 sculpt.bake()
 const {data,count}=b.finish({cam:{target:[0,0,0],dist:10,pitch:.2,yaw:.4},detail:14})
 if(!count||data.length!==16*count)throw Error('Check pinned Ink Studio sample layout')
 template=[]
 for(let i=0;i<count;i++)template.push([data[16*i],data[16*i+1],data[16*i+2]])
 return template
}
// An ellipsoidal lamp shade or cushion with inverse-scale surface normals.
export function soft(p:Paint,at:Vec3,r:Vec3,color:number) {
 for(const n of orb()){
  const v=n.map((x,i)=>x/r[i])
  const len=Math.hypot(...v)
  p.dot(n.map((x,i)=>at[i]+r[i]*x) as Vec3,Math.max(...r)*.235,color,v.map(x=>x/len) as Vec3)
 }
}
