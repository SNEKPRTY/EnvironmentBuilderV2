import {lettering} from './strokes.ts'

export type Vec3 = [number,number,number]
export interface Assembly {
  id:string
  region:string
  positions:Float32Array
  normals:Float32Array
  radii:Float32Array
  colors:Uint8Array
}

const diff = (a:Vec3,b:Vec3):Vec3 => [a[0]-b[0],a[1]-b[1],a[2]-b[2]]
const unit = (v:Vec3):Vec3 => {
  const len = Math.hypot(...v)
  return [v[0]/len,v[1]/len,v[2]/len]
}
const cross = (a:Vec3,b:Vec3):Vec3 => [
  a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0],
]
const along = (a:Vec3,b:Vec3,t:number):Vec3 => [a[0]+t*b[0],a[1]+t*b[1],a[2]+t*b[2]]
const up:Vec3=[0,1,0]
type Surface = number | ((x:number,y:number,z:number)=>number|null)

function positive(step:number) {
  if (!Number.isFinite(Math.fround(step)) || Math.fround(step)<=0) throw new Error('Expected a positive sample size')
}

/** F2 assembly generator. Object keys select independent deterministic wear streams. */
export class Paint {
  readonly id:string
  readonly region:string
  private xyz:number[]=[]
  private normals:number[]=[]
  private radii:number[]=[]
  private colors:number[]=[]
  private state:number

  constructor(id:string,region:string,seed=1) {
    this.id=id
    this.region=region
    this.state=seed
    for (const ch of id) this.state = Math.imul(this.state ^ ch.charCodeAt(0),16777619)
  }

  random() {
    this.state = (Math.imul(1664525,this.state)+1013904223)>>>0
    return this.state/4294967296
  }

  dot(point:Vec3,radius:number,color:number,normal:Vec3=up) {
    positive(radius)
    if (!Number.isFinite(Math.fround(point[0])+Math.fround(point[1])+Math.fround(point[2])) ||
      !(Math.abs(normal[0]**2+normal[1]**2+normal[2]**2-1)<1e-5) ||
      !Number.isInteger(color) || color<0 || color>0xffffff) throw new Error('Invalid splat on '+this.id)
    this.xyz.push(...point)
    this.normals.push(...normal)
    this.radii.push(radius)
    this.colors.push(color>>>16,color>>>8 & 255,color & 255,255)
  }

  line(a:Vec3,b:Vec3,radius:number,color:number,normal:Vec3=up) {
    positive(radius)
    const delta=diff(b,a)
    const n=Math.max(1,Math.ceil(Math.hypot(...delta)/(radius*1.35)))
    if (!Number.isSafeInteger(n)) throw new Error('Invalid line on '+this.id)
    for(let i=0;i<=n;i++) this.dot(along(a,delta,i/n),radius,color,normal)
  }

  /** Origin and two spanning vectors in metres. The cross product faces out. */
  sheet(a:Vec3,u:Vec3,v:Vec3,color:Surface,step=.16) {
    positive(step)
    const w=Math.hypot(...u), h=Math.hypot(...v)
    if (w===0 || h===0) return
    const nx=Math.ceil(w/step),ny=Math.ceil(h/step)
    if (!Number.isSafeInteger(nx*ny)) throw new Error('Invalid sheet on '+this.id)
    const normal=unit(cross(u,v)),radius=.535*Math.hypot(w/nx,h/ny)
    for (let i=0;i<nx;i++) {
      const column=along(a,u,(i+.5)/nx)
      for (let j=0;j<ny;j++) {
        const pos=along(column,v,(j+.5)/ny)
        const rgb=typeof color==='number'?color:color(...pos)
        if (rgb!==null) this.dot(pos,radius,rgb,normal)
      }
    }
  }

  box(x:number,y:number,z:number,X:number,Y:number,Z:number,color:Surface,step=.14) {
    const dx:Vec3=[X-x,0,0], dy:Vec3=[0,Y-y,0], dz:Vec3=[0,0,Z-z]
    this.sheet([x,y,z],dy,dx,color,step)
    this.sheet([x,y,Z],dx,dy,color,step)
    this.sheet([x,y,z],dz,dy,color,step)
    this.sheet([X,y,z],dy,dz,color,step)
    this.sheet([x,y,z],dx,dz,color,step)
    this.sheet([x,Y,z],dz,dx,color,step)
  }

  ring(center:Vec3,axis:'x'|'y'|'z',radius:number,width:number,color:number) {
    positive(width)
    positive(radius)
    const i = axis==='x'?0:axis==='y'?1:2
    const n=Math.max(12,Math.ceil(2*Math.PI*radius/(width*1.35)))
    if (!Number.isSafeInteger(n)) throw new Error('Invalid ring on '+this.id)
    for (let k=0;k<n;k++) {
      const v:Vec3=[0,0,0], t=k*2*Math.PI/n
      v[(i+1)%3]=Math.cos(t)
      v[(i+2)%3]=Math.sin(t)
      this.dot(along(center,v,radius),width,color,v)
    }
  }

  cylinder(a:Vec3,b:Vec3,radius:number,color:number,step=.07) {
    positive(step)
    positive(radius)
    const d=diff(b,a), length=Math.hypot(...d)
    positive(length)
    const axis=unit(d),u=unit(cross(axis,Math.abs(axis[1])>.95?[1,0,0]:up)),v=cross(axis,u)
    const rows=Math.ceil(length/step), rings=Math.ceil(radius/step)
    if (!Number.isSafeInteger(rings*(rows+rings))) throw new Error('Invalid cylinder on '+this.id)
    for (let i=0;i<=rings;i++) {
      const r=radius*i/rings, n=Math.max(1,Math.ceil(2*Math.PI*r/step))
      for (let k=0;k<n;k++) {
        const t=k*Math.PI*2/n
        const out=along(along([0,0,0],u,Math.cos(t)),v,Math.sin(t))
        const p=along(a,out,r)
        this.dot(p,step*.74,color,diff([0,0,0],axis))
        this.dot(along(p,d,1),step*.74,color,axis)
        if (i===rings) for (let j=1;j<rows;j++) this.dot(along(p,d,j/rows),step*.74,color,out)
      }
    }
  }

  /** Front signs read toward -X when viewed from the street, looking along +Z. */
  sign(text:string,x:number,y:number,z:number,width:number,height:number,color:number,back=false) {
    const dir=back?1:-1
    lettering(text,width,height,(u,v,U,V,r)=>{
      this.line([x+dir*u,y+v,z],[x+dir*U,y+V,z],r,color,[0,0,dir])
    })
  }

  finish():Assembly {
    return {id:this.id,region:this.region,positions:new Float32Array(this.xyz),
      normals:new Float32Array(this.normals), radii:new Float32Array(this.radii),colors:new Uint8Array(this.colors)}
  }
}
