// Based on Cast's CRT pass and Timothy Lottes' public-domain reconstruction.
// https://raw.githubusercontent.com/libretro/glsl-shaders/master/crt/shaders/crt-lottes.glsl
const vertex=`#version 300 es
void main(){
  vec2 p=vec2(gl_VertexID==1?3.0:-1.0,gl_VertexID==2?3.0:-1.0);
  gl_Position=vec4(p,0,1);
}`

const fragment=`#version 300 es
precision highp float;
uniform sampler2D frame;
uniform vec2 nativeSize, screen;
uniform float glow, response;
uniform sampler2D history;
out vec4 color;
const vec3 weights=vec3(.2126,.7152,.0722);
vec3 accent(vec3 v){
  return v*smoothstep(.80,.955,dot(v,weights));
}

void main(){
  vec2 pixel=vec2(gl_FragCoord.x,screen.y-gl_FragCoord.y);
  vec2 scale=screen/nativeSize;
  float pitch=min(scale.x,scale.y);
  vec2 uv=pixel/screen;
  vec2 at=uv*nativeSize-0.5;
  vec2 d=fract(at);
  // Narrower vertical transitions hold the lid and the single-dot highlights.
  vec2 edge=mix(vec2(.18,.21),vec2(.095,.15),glow);
  vec2 t=mix(d,smoothstep(edge,1.0-edge,d),smoothstep(.76,2.55,pitch));
  vec2 center=uv+(t-d)/nativeSize;
  vec3 core=texture(frame,center).rgb;
  // Convergence falls off only near the perimeter. Neutral center, no drift on flat fields.
  vec2 field=abs(uv*2.0-1.0);
  float rim=smoothstep(.51,1.0,max(field.x,field.y))*smoothstep(1.9,4.5,pitch);
  vec2 dx=vec2(.30/nativeSize.x,0);
  vec3 left=texture(frame,center-dx).rgb;
  vec3 right=texture(frame,center+dx).rgb;
  core+=smoothstep(1.3,4.1,pitch)*mix(.11,.17,glow)*(left+right-2.0*core)
       +rim*vec3(.072,0,-.072)*(right-left);

  // Short, registered surround. Switch to a four-point area sample on reduction.
  vec2 r=max(vec2(mix(.64,.79,glow)),.25/scale)/nativeSize;
  vec2 s=vec2(r.x,-r.y);
  vec3 v0=texture(frame,uv+r).rgb, v1=texture(frame,uv-r).rgb;
  vec3 v2=texture(frame,uv+s).rgb, v3=texture(frame,uv-s).rgb;
  vec3 halo=.25*(v0+v1+v2+v3);
  vec3 ink=mix(halo,core,smoothstep(.31,.96,pitch));
  if(response>0.0){
    vec3 previous;
    {
      vec3 core=texture(history,center).rgb;
      // Convergence falls off only near the perimeter. Neutral center, no drift on flat fields.
      vec2 field=abs(uv*2.0-1.0);
      float rim=smoothstep(.51,1.0,max(field.x,field.y))*smoothstep(1.9,4.5,pitch);
      vec2 dx=vec2(.30/nativeSize.x,0);
      vec3 left=texture(history,center-dx).rgb;
      vec3 right=texture(history,center+dx).rgb;
      core+=smoothstep(1.3,4.1,pitch)*mix(.11,.17,glow)*(left+right-2.0*core)
           +rim*vec3(.072,0,-.072)*(right-left);

      // Short, registered surround. Switch to a four-point area sample on reduction.
      vec2 r=max(vec2(mix(.64,.79,glow)),.25/scale)/nativeSize;
      vec2 s=vec2(r.x,-r.y);
      vec3 v0=texture(history,uv+r).rgb, v1=texture(history,uv-r).rgb;
      vec3 v2=texture(history,uv+s).rgb, v3=texture(history,uv-s).rgb;
      vec3 halo=.25*(v0+v1+v2+v3);
      previous=mix(halo,core,smoothstep(.31,.96,pitch));
    }
    // Native display codes, with exactly zero delta for identical samples.
    ink+=(previous-ink)*response;
  }
  // Gate each tap separately so a lone glint survives averaging. No veiling lift.
  vec3 spill=.25*(accent(v0)+accent(v1)+accent(v2)+accent(v3));
  ink+=mix(.086,.154,glow)*max(spill-ink,0.0)*smoothstep(.85,3.1,pitch);
  float high=max(ink.r,max(ink.g,ink.b)), low=min(ink.r,min(ink.g,ink.b));
  float vivid=smoothstep(.36,.72,(high-low)/max(high,.001));
  float warm=smoothstep(.01,.10,ink.r-ink.g)*smoothstep(-.01,.07,ink.g-ink.b);
  ink+=.105*vivid*(1.0-warm)*(ink-dot(ink,weights));
  ink=clamp(ink,0.0,1.0);

  // One aligned aperture per native texel. Fade each harmonic before Nyquist,
  // including on noninteger scales. No free-running subpixel or scanline pitch.
  vec2 a=6.2831853*d;
  vec2 c=cos(a);
  float grid=smoothstep(2.15,4.5,pitch);
  float fine=smoothstep(4.35,7.4,pitch);
  vec2 opening=c-.47*fine*(2.0*c*c-1.0)+.17*smoothstep(6.4,9.1,pitch)*c*(4.0*c*c-3.0);
  float luma=dot(ink,vec3(.25,.65,.10));
  float white=smoothstep(.73,.99,min(ink.r,min(ink.g,ink.b)));
  vec2 strength=mix(vec2(.089,.102),vec2(.099,.143),glow);
  strength.y*=1.52-1.21*smoothstep(.08,.93,luma);
  float mask=dot(opening,strength);
  // Red, green and blue share the same reconstructed sample.
  float wing=sin(a.x)*(1.0-.45*fine*c.x);
  vec3 stripes=vec3(-.50*c.x-.866*wing,c.x,-.50*c.x+.866*wing);
  vec3 pattern=mask+mix(.115,.156,glow)*stripes*smoothstep(2.8,6.1,pitch);
  // Match Cast's dark surround while easing the gain back up through midtones.
  float shadow=mix(.805,.666,smoothstep(1.2,5.1,pitch));
  float gain=mix(shadow,mix(1.0,mix(.958,.929,glow),grid),smoothstep(.115,.50,luma));
  vec3 rgb=ink*mix(gain,.993,white)*(1.0+grid*pattern*(1.0-.92*white));
  vec3 excess=max(rgb-.93,0.0);
  color=vec4(rgb-(1.0-white)*excess*excess/(.07+excess),1);
}`

/** One dedicated overlay per enable. The native scene canvas remains visible underneath. */
export type Exposure={tick:number;timeMs:number;scene:string;playing:boolean;faint:boolean}
export function createMotion(source:HTMLCanvasElement,output:HTMLCanvasElement,tuning:'clear'|'glow'='clear'):{draw(sample?:Exposure):void;reset():void;dispose():void}{
 if(source===output)throw Error('Hybrid requires a separate display canvas')
 const gl=output.getContext('webgl2',{alpha:true,antialias:false,depth:false,stencil:false})
 if(!gl)throw Error('Hybrid requires WebGL 2')
 const program=gl.createProgram()
 let texture=gl.createTexture(),previous=gl.createTexture()
 let last:Exposure|undefined
 const reset=()=>{last=undefined}
 let closed=false
 const dispose=()=>{
  if(closed)return
  closed=true
  // Chromium can paint a placeholder for a lost context, even with alpha.
  output.style.visibility='hidden'
  output.removeEventListener('webglcontextlost',dispose)
  output.width=output.height=0
  if(!gl.isContextLost()){
   gl.useProgram(null)
   gl.deleteTexture(texture)
   gl.deleteTexture(previous)
   gl.deleteProgram(program)
   gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
 }
 try{
  if(!program||!texture||!previous)throw Error('Hybrid allocation failed')
  for(const [type,code] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]] as const){
   const shader=gl.createShader(type)
   if(!shader)throw Error('Hybrid shader unavailable')
   gl.shaderSource(shader,code)
   gl.compileShader(shader)
   gl.attachShader(program,shader)
   gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program)||'Hybrid shader failed')
  gl.useProgram(program)
  gl.uniform1f(gl.getUniformLocation(program,'glow'),tuning==='glow'?1:0)
  const screen=gl.getUniformLocation(program,'screen'),nativeSize=gl.getUniformLocation(program,'nativeSize')
  const target=gl.TEXTURE_2D
  const response=gl.getUniformLocation(program,'response')
  gl.uniform1i(gl.getUniformLocation(program,'history'),1)
  for(const tex of [texture,previous]){
  gl.bindTexture(target,tex)
  gl.texParameteri(target,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
  gl.texParameteri(target,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
  gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
  gl.texParameteri(target,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
  }
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true)
  output.addEventListener('webglcontextlost',dispose)
  let w=0,h=0
  const draw=(sample?:Exposure)=>{
   if(closed||gl.isContextLost())throw Error('Hybrid context unavailable')
   const box=source.getBoundingClientRect()
   if(!box.width||!box.height||!source.width||!source.height)return reset()
   // Cap the fill cost at about three megapixels including on high-DPI monitors.
   const ratio=Math.min(window.devicePixelRatio||1,2304/box.width,1296/box.height)
   const width=Math.max(1,Math.round(box.width*ratio)),height=Math.max(1,Math.round(box.height*ratio))
   const resize=output.width!==width||output.height!==height
   if(output.width!==width)output.width=width
   if(output.height!==height)output.height=height
   const allocate=w!==source.width||h!==source.height
   gl.activeTexture(gl.TEXTURE1)
   gl.bindTexture(target,previous)
   if(allocate)gl.texImage2D(target,0,gl.RGBA,source.width,source.height,0,gl.RGBA,gl.UNSIGNED_BYTE,null)
   gl.activeTexture(gl.TEXTURE0)
   gl.bindTexture(target,texture)
   if(allocate){
    w=source.width
    h=source.height
    gl.texImage2D(target,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null)
    gl.uniform2f(nativeSize,w,h)
   }
   if(resize||allocate){
    gl.viewport(0,0,width,height)
    gl.uniform2f(screen,width,height)
   }
   gl.texSubImage2D(target,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,source)
   const dt=sample&&last?sample.timeMs-last.timeMs:0
   const continuous=sample?.playing&&sample.faint&&last?.playing&&last.faint&&
     !resize&&!allocate&&sample.scene===last.scene&&sample.tick===last.tick+1&&dt>0&&dt<50
   gl.uniform1f(response,continuous?Math.min(.10,.085**(dt*.06)):0)
   gl.drawArrays(gl.TRIANGLES,0,3)
   last=sample?.playing?{...sample}:undefined
   const swap=texture
   texture=previous
   previous=swap
   if((resize||allocate)&&gl.getError()!==gl.NO_ERROR)throw Error('Hybrid surface unavailable')
  }
  return {draw,reset,dispose}
 }catch(error){
  dispose()
  throw error
 }
}
