import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive,pointCaps} from './lens.js';

function atlas(random){
 const n=256,bytes=new Uint8ClampedArray(n*n*4),field=new Float32Array(n*n);
 function octave(size,weight){
  const grid=Float32Array.from({length:size*size},()=>random()-.5);
  for(let y=0;y<n;y++){
   const v=y*size/n,j=Math.floor(v),row=j*size,next=((j+1)%size)*size;
   const b=(v-j)**2*(3-2*(v-j));
   for(let x=0;x<n;x++){
    const u=x*size/n,k=Math.floor(u),q=(k+1)%size;
    const a=(u-k)**2*(3-2*(u-k));
    const s=grid[row+k]*(1-a)+grid[row+q]*a;
    const t=grid[next+k]*(1-a)+grid[next+q]*a;
    field[y*n+x]+=(s+(t-s)*b)*weight;
   }
  }
 }
 for(let size=4;size<=128;size*=2)octave(size,(4/size)**.635);
 for(let i=0;i<field.length;i++){
  bytes[i*4]=128+156*field[i];
  const u=(i+79)%n,v=(Math.floor(i/n)+103)%n;
  bytes[i*4+1]=128+160*field[v*n+u];
  bytes[i*4+2]=255*random();
  bytes[i*4+3]=255*random();
 }
 const map=new T.DataTexture(new Uint8Array(bytes.buffer),n,n,T.RGBAFormat);
 map.name='Cloud strata';
 map.wrapS=map.wrapT=T.RepeatWrapping;
 map.magFilter=T.LinearFilter;
 map.minFilter=T.LinearMipmapLinearFilter;
 map.generateMipmaps=true;
 map.needsUpdate=true;
 return map;
}

const common=`
 uniform float gain,fade,clock;
 uniform vec4 viewport;
 uniform sampler2D clouds;
 uniform vec4 planet;
 uniform mat4 stageInverse;
 float bell(float x){return exp2(-x*x);}
 vec4 emit(vec3 light){
  float sdr=step(.3,linearToOutputTexel(vec4(.25)).r);
  vec3 c=max(vec3(0.),light*gain);
  vec3 mapped=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14);
  vec3 rgb=linearToOutputTexel(vec4(mix(c,mapped,sdr),1.)).rgb;
  float grain=fract(52.982*fract(dot(gl_FragCoord.xy-viewport.xy,vec2(.06711056,.00583715))))-.5;
  return vec4(max(vec3(0.),rgb+grain*mix(.00033,.00392,sdr)),fade);
 }`;


// A great circle of zodiacal dust passes over a second, much larger world
// far below the observatory. Its horizon is a small circle on the sky dome.
const heavens=`
 float horizon(vec3 d){return dot(d,vec3(-.054,.996,.072))+.261;}`;
const skyVertex=`
 varying vec3 direction;
 void main(){
  direction=position;
  gl_Position=(projectionMatrix*vec4(mat3(modelViewMatrix)*position,1.)).xyww;
 }`;

const sphere=`
 // The shell and surface are evaluated on the eye ray, in StageRoot space.
 // This preserves the apparent limb and terminator for asymmetric eye views.
 vec3 world(vec3 background,vec3 d){
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 offset=(planet.xyz-eye)/planet.w;
  float t=dot(offset,d);
  vec3 delta=t*d-offset;
  float r2=dot(delta,delta);
  float px=clamp(.53*fwidth(r2),.001,.04);
  if(t<=0.||r2>2.15)return background;
  float r=sqrt(r2);
  vec3 sun=normalize(vec3(.69,.37,-.624));
  float lit=clamp(dot(sun,delta),0.,1.);
  lit=lit*lit;
  float glow=max(0.,r-1.);
  vec3 air=vec3(.068,.196,.48)*(.28+.68*lit)*exp2(-glow*71.);
  air+=vec3(1.,.414,.074)*lit*(1.65*exp2(-glow*48.)+.17*exp2(-glow*12.));
  background+=air*(1.-smoothstep(1.3,1.46,r));
  if(r2>=1.+px)return background;
  float mu=sqrt(max(0.,1.-r2));
  vec3 n=normalize(delta-d*mu);
  float ndl=dot(n,sun);
  float phase=.0042*clock;
  float c=cos(phase),s=sin(phase);
  vec3 w=n;
  w.xy=mat2(.926,.377,-.377,.926)*w.xy;
  w.xz=mat2(c,-s,s,c)*w.xz;
  // Warped, seam-free cloud bands. Oblique projections of the unit normal
  // give weather patterns a single coordinate system across both eye views.
  vec2 uv=vec2(w.x-.44*w.z,w.y+.17*w.z);
  // Fade subpixel cloud detail toward the limb. The ray differential
  // was measured before any branch, so this also works on mobile GPUs.
  float lod=max(0.,log2(83.*px/max(.21,mu)));
  vec2 ice=textureLod(clouds,uv*.66,lod).rg-.5;
  vec2 storm=textureLod(clouds,uv*vec2(.95,1.7)+ice*.41,lod).rg-.5;
  vec4 detail=textureLod(clouds,uv*vec2(1.81,4.81)+storm*.23+ice*.43,lod+.35);
  vec4 grain=textureLod(clouds,uv*vec2(6.1,10.)+detail.rg*.17,lod+1.);
  float water=.58*ice.r+.24*storm.g+.15*(detail.r-.5)+.105*(grain.r-.5);
  float land=smoothstep(-.05,.03,water);
  float vapor=smoothstep(.41,.69,detail.g+.56*storm.r+.42*ice.g+.27*(grain.g-.5));
  float polar=smoothstep(.7,.98,abs(w.y)+.16*storm.r);
  vec3 rock=mix(vec3(.005,.033,.082),vec3(.128,.247,.301),land);
  vec3 snow=vec3(.495,.66,.818);
  rock=mix(rock,snow,max(vapor,polar)*(.42+.52*grain.r));
  float dawn=smoothstep(-.12,.38,ndl);
  vec3 daylight=rock*(vec3(.46,.74,.99)*dawn+vec3(.76,.68,.62)*max(0.,ndl));
  vec3 night=vec3(.0014,.0039,.011)+rock*vec3(.012,.028,.051)*(.26+.41*mu);
  vec3 shade=night+daylight;
  float graze=exp2(-mu*4.);
  shade+=vec3(.009,.072,.186)*graze*(.47+.93*dawn);
  shade=mix(shade,vec3(1.92,.81,.24),lit*graze*.79);
  return mix(shade,background,smoothstep(1.-px,1.+px,r2));
 }`;

const skyFragment=common+heavens+sphere+`
 varying vec3 direction;
 void main(){
  vec3 d=normalize(direction);
  float h=horizon(d);
  vec2 q=vec2(d.x+.72*d.z,d.y-.25*d.z+.12*d.x);
  vec2 fog=texture2D(clouds,q*.48).rg-.5;
  vec2 smoke=texture2D(clouds,vec2(.61*d.x-d.z,d.y+.27*d.z)*1.86+fog*.179).rg-.5;
  vec4 dust=texture2D(clouds,vec2(d.x-.18*d.y,d.z+.58*d.y)*5.81+smoke*.188);
  float lane=d.y-.45*d.x+.34*d.z-.07+.18*fog.x+.082*smoke.y;
  float width=bell(lane*4.7);
  float split=1.-.88*bell((lane+.043*dust.r)*21.);
  float density=smoothstep(-.61,.39,.64*fog.y+.67*smoke.x+.32*(dust.g-.5));
  vec3 sky=vec3(.00056,.0013,.0054)+vec3(.0016,.0041,.012)*bell(d.y*1.9);
  vec3 galaxy=mix(vec3(.022,.048,.102),vec3(.061,.036,.088),smoothstep(-.71,.44,d.z));
  sky+=width*split*density*(galaxy+vec3(.012,.026,.052)*smoothstep(.74,.96,dust.a));
  sky+=vec3(.05,.028,.016)*bell((lane-.06)*15.)*density*density;
  float key=smoothstep(-.55,.72,.61*d.x-.36*d.z);
  vec3 dawn=mix(vec3(.008,.061,.21),vec3(.091,.28,.756),key);
  vec3 below=vec3(.0009,.0028,.0067)*(.82+dust.r+.71*fog.g);
  below+=vec3(.012,.036,.089)*smoothstep(-.18,.01,h)*density;
  sky=mix(below,sky,smoothstep(-.003,.006,h));
  sky+=dawn*(.39*exp2(-abs(h)*53.)+.067*exp2(-abs(h)*18.));
  sky+=vec3(.621,.32,.082)*key*bell(h*278.)*.31;
  gl_FragColor=emit(world(sky,d));
 }`;


function stars(random){
 const pos=[],seed=[];
 for(let i=0;i<6300;i++){
  const a=random()*Math.PI*2,s=Math.sin(a),c=Math.cos(a);
  const y=i%3?.67-random()*.98+.33*random():.07+.45*s-.34*c+.38*(random()+random()-1.);
  const r=Math.sqrt(Math.max(0,1-y*y)),l=random()**7;
  pos.push(r*s,y,r*c);
  seed.push(.0016+.0019*l+.015*l**14,.07+.65*l,random()*20.);
 }
 const geo=new T.BufferGeometry();
 geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));
 geo.setAttribute('seed',new T.Float32BufferAttribute(seed,3));
 return geo;
}
const starVertex=heavens+`
 attribute vec3 seed;
 uniform vec4 viewport,planet;
 uniform vec2 pointCaps;
 uniform mat4 stageInverse;
 uniform float clock;
 varying vec3 starlight;
 varying float flare;
 void main(){
  vec3 d=normalize(position);
  gl_Position=(projectionMatrix*vec4(mat3(modelViewMatrix)*d,1.)).xyww;
  vec3 o=planet.xyz-(stageInverse*vec4(cameraPosition,1.)).xyz;
  float v=dot(o,d);
  float openSky=v>0.?smoothstep(1.003,1.042,length(o-v*d)/planet.w):1.;
  float diameter=seed.x*.5*projectionMatrix[1][1]*viewport.w;
  gl_PointSize=min(pointCaps.x,clamp(diameter,2.1,21.));
  flare=smoothstep(4.,11.,diameter);
  vec3 tint=mix(vec3(.34,.57,1.),vec3(.86,.96,1.),fract(seed.z));
  if(fract(seed.z*1.54)>.92)tint=vec3(1.,.61,.28);
  float energy=seed.y*(1.21+.23*sin(clock*.26+seed.z))*smoothstep(.002,.16,horizon(d));
  starlight=tint*energy*openSky;
 }`;
const starFragment=common+`
 varying vec3 starlight;
 varying float flare;
 void main(){
  vec2 p=abs(2.*gl_PointCoord-1.);
  float r2=dot(p,p);
  float star=exp2(-r2*mix(5.,75.,flare))+.083*flare*exp2(-r2*5.8);
  float spark=exp2(-46.*min(p.x,p.y))*.29*flare;
  gl_FragColor=emit(starlight*max(0.,1.-r2)*(star+spark));
 }`;

// These are physical inclined trajectories with distinct orbital periods.
// Longitudinal light packets travel on the rails without moving the observer.
function tracks(near){
 const levels=near?[
  [18,-2.15,.19,-.044,.0081,0],[18.32,-2.04,.19,-.044,.0079,1],
  [19.6,-2.34,.19,-.044,.0072,2],[22,-2.96,.22,-.05,.0065,3]
 ]:[
  [39,5.2,-.22,.175,-.0031,0],[39.7,5.6,-.22,.175,-.0030,1],
  [41,5.5,-.22,.175,-.0028,2],[44,6.8,-.21,.16,-.0025,3]
 ];
 const p=[],uv=[],flow=[],index=[];
 for(const [r,y,tilt,lean,rate,rail] of levels){
  const base=p.length/3;
  for(let i=0;i<=256;i++){
   const a=2*Math.PI*i/256;
   const x=r*Math.sin(a),z=-r*Math.cos(a);
   const altitude=y+x*tilt+z*lean;
   for(const sign of [-1,1]){
    p.push(x,altitude+sign*r*.013,z);
    uv.push(i/256,sign);
    flow.push(rate,rail);
   }
   const k=base+2*i;
   if(i<256)index.push(k,k+1,k+2,k+1,k+3,k+2);
  }
 }
 const geo=new T.BufferGeometry();
 geo.setAttribute('position',new T.Float32BufferAttribute(p,3));
 geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
 geo.setAttribute('flow',new T.Float32BufferAttribute(flow,2));
 geo.setIndex(index);
 return geo;
}
const trackVertex=`
 attribute vec2 flow;
 varying vec2 st,packet;
 varying vec3 site;
 void main(){
  site=position;
  st=uv;
  packet=flow;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  gl_Position.z=min(gl_Position.z,gl_Position.w*.999998);
 }`;
const trackFragment=common+`
 varying vec2 st,packet;
 varying vec3 site;
 void main(){
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 d=normalize(site-eye),o=planet.xyz-eye;
  float t=dot(d,o);
  float shadow=t>0.&&t<length(site-eye)?smoothstep(.995,1.004,length(o-t*d)/planet.w):1.;
  float rail=packet.y;
  float s=(st.x-packet.x*clock+rail*.237)*(packet.x>0.?6.:9.);
  float w=max(.002,fwidth(st.y));
  float spine=(1.-smoothstep(.025,.025+w,abs(st.y)))*min(1.,.092/w);
  float arc=fract(s);
  float pulse=exp2(-24.*arc)*smoothstep(0.,.008,arc);
  float beacon=bell((arc-.011)*103.);
  float glow=bell(st.y*2.69);
  float brightness=.86-.175*rail;
  float line=(.094+.052*cos(6.283*s))*spine+.007*glow;
  float beam=(2.1*pulse+.66*beacon)*spine+(.096*pulse+.13*beacon)*glow;
  float quiet=1.-.91*bell(d.x*5.6)*smoothstep(.62,.93,-d.z);
  vec3 color=packet.x>0.?vec3(.097,.41,1.):vec3(.98,.47,.16);
  gl_FragColor=emit(color*(line+beam)*shadow*quiet*brightness);
 }`;

export function createObservatorySky(back,uniforms){
 let seed=0x533928;
 const random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
 const group=new T.Group();
 group.name='Planetary horizon';
 back.add(group);
 const shared={...uniforms,pointCaps:uniforms.pointCaps??pointCaps(),clock:{value:0},fade:{value:1},clouds:{value:atlas(random)},
  planet:{value:new T.Vector4(-10,6.4,-24.8,4.51)}};
 const sky=new T.Mesh(new T.BoxGeometry(2,2,2),new T.ShaderMaterial({
  uniforms:shared,vertexShader:skyVertex,fragmentShader:skyFragment,
  transparent:true,depthWrite:false,side:T.BackSide
 }));
 const points=new T.Points(stars(random),new T.ShaderMaterial({
  ...additive,uniforms:shared,vertexShader:starVertex,fragmentShader:starFragment
 }));
 const trail=new T.ShaderMaterial({
  ...additive,uniforms:shared,vertexShader:trackVertex,fragmentShader:trackFragment,side:T.DoubleSide
 });
 trail.forceSinglePass=true;
 const far=new T.Mesh(tracks(false),trail);
 const near=new T.Mesh(tracks(true),trail);
 sky.name='Crescent world';
 points.name='Fixed stars';
 far.name='Outer routes';
 near.name='Inner routes';
 group.add(sky,points,far,near);
 group.children.forEach((o,i)=>{o.frustumCulled=false;o.renderOrder=-1000+3*i;});
 return {update(state,scene){
  group.visible=state.reveal>.001;
  shared.fade.value=T.MathUtils.smoothstep(state.reveal,.05,.94);
  shared.clock.value=scene.intro?.reducedMotion?0:scene.clock.time;
  const lite=state.quality==='lite';
  points.geometry.setDrawRange(0,lite?2400:6300);
  near.geometry.setDrawRange(0,lite?3072:Infinity);
  far.geometry.setDrawRange(0,lite?3072:Infinity);
 }};
}

