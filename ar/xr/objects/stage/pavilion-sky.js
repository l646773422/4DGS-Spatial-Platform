import * as T from '../../../vendor/three/build/three.module.min.js';
import {upload} from './assets.js';
import {renderPanorama,panoramaGLSL} from './sky-bake.js';

// StageRoot local coordinates, metres, Y up. The three rings sit at
// 38/24/14 metres. A projected ray hitting a different ring has a different
// azimuth and elevation, including after reflection from the water.
const moon=`
 const vec3 pavMoon=normalize(vec3(-.105,.169,-1.));
 float pavBell(float d){return exp2(-d*d);}
`;
const shared=moon+`
 uniform sampler2D pavilionAtlas;
 uniform float pavilionWind;
 vec3 pavNoise(vec2 p){
  // 32 repeats of a 128px-periodic wash across the atlas.
  return textureLod(pavilionAtlas,vec2(p.x/32.,p.y),0.).gba;
 }
 float pavQuiet(vec3 d){
  return 1.-.116*pavBell(length(d.xy*vec2(3.94,4.7)))*(1.-smoothstep(-.91,-.69,d.z));
 }
 vec3 pavHeavens(vec3 d){
  float horizon=pavBell(d.y*5.1);
  vec3 c=vec3(.0014,.0034,.0124)+vec3(.019,.041,.082)*horizon;
  c+=vec3(.016,.039,.056)*pavBell((d.y-.032)*13.);
  vec3 offset=d-pavMoon;
  float r=length(offset)/.0665;
  c+=vec3(.051,.076,.12)*exp2(-.26*r*r);
  c+=vec3(.091,.119,.16)*exp2(-max(0.,r-1.)*3.6);
  if(r<1.06){
   vec2 uv=offset.xy*7.46;
   vec3 stone=pavNoise(uv+vec2(.48,.32));
   vec3 detail=pavNoise(uv*2.4+stone.gb*.1);
   float maria=smoothstep(.36,.67,stone.r*.64+detail.r*.22+stone.g*.14);
   float relief=.61+.43*maria+.105*stone.b+.17*detail.g;
   vec3 disc=mix(vec3(.65,.79,.97),vec3(1.17,1.31,1.51),stone.r);
   disc*=relief*(1.-.2*r*r);
   disc+=vec3(.36,.45,.59)*pavBell((r-.982)*25.);
   #ifdef PANORAMA
    c=mix(c,disc,1.-smoothstep(.994,1.006,r));
   #else
    c=mix(c,disc,1.-smoothstep(.985,1.014,r));
   #endif
  }
  return c;
 }
 vec4 pavProfile(float u,float layer){
  return textureLod(pavilionAtlas,vec2(u,(layer+.5)/128.),0.);
 }
 vec3 pavInk(float layer,float h,float summit,float shade){
  float edge=1.-exp2(-max(0.,summit-h)*14.);
  vec3 ink=mix(vec3(.021,.043,.082),vec3(.003,.009,.022),layer*.5);
  float mist=(.39-.103*layer)*edge;
  return mix(ink*(.75+.56*shade),vec3(.068,.126,.175),mist);
 }`;

// Water receives linear radiance. The caller owns exposure and attenuation.
export const pavilionReflectionGLSL=shared+`
 uniform float stageDetail;
 vec3 samplePavilionSky(vec3 origin,vec3 ray){
  vec3 c=pavHeavens(ray);
  if(ray.y>.34)return c;
  float lengthXZ=max(.00001,length(ray.xz));
  vec2 dir=ray.xz/lengthXZ;
  float closest=dot(dir,origin.xz);
  float b=dot(origin.xz,origin.xz)-closest*closest;
  for(int i=0;i<3;i++){
   if(stageDetail<1.&&i<2)continue;
   float layer=float(i),radius=i==0?38.:i==1?24.:14.;
   float t=sqrt(max(0.,radius*radius-b))-closest;
   float h=(origin.y+.38+ray.y*t/lengthXZ)/radius;
   if(t>0.&&b<radius*radius&&h<.32){
    vec2 p=origin.xz+dir*t;
    float u=atan(p.x,-p.y)*.1591549431+.5;
    float summit=.32*pavProfile(u,layer).r;
    float shade=pavNoise(vec2(8.*u,h+pavilionWind*.003)).r;
    vec3 ink=pavInk(layer,h,summit,shade)*pavQuiet(ray);
    float veil=smoothstep(0.,1.65,t)*smoothstep(.008,.044,summit)*(1.-smoothstep(summit-.006,summit+.006,h));
    c=mix(c,ink,veil);
   }
  }
  return c;
 }`;

// Seeded multi-scale pigment, ink streaks and fine grain. No photographs.
function pigment(){
 let state=0xcafebabe;
 const random=()=>((state=(Math.imul(1664525,state)+1013904223)>>>0)/4294967296);
 const n=128;
 const film=new Float32Array(n*n);
 for(let size=4;size<=128;size*=2){
  const grid=Float32Array.from({length:size*size},()=>random()-.5);
  for(let y=0;y<n;y++){
   const v=y*size/n,j=Math.floor(v),row=j*size,next=((j+1)%size)*size;
   const b=(v-j)**2*(3-2*(v-j));
   for(let x=0;x<n;x++){
    const u=x*size/n,k=Math.floor(u),q=(k+1)%size;
    const a=(u-k)**2*(3-2*(u-k));
    const s=grid[row+k]*(1-a)+grid[row+q]*a;
    const t=grid[next+k]*(1-a)+grid[next+q]*a;
    film[y*n+x]+=(s*(1-b)+t*b)*(4/size)**.83;
   }
  }
 }
 const w=4096,pixels=new Uint8ClampedArray(w*n*4);
 for(let y=0;y<n;y++){
  for(let x=0;x<n;x++){
   const k=4*(y*w+x);
   pixels[k+1]=128+165*film[y*n+x];
   pixels[k+2]=128+171*film[((y+67)%n)*n+(x+39)%n];
   pixels[k+3]=255*random();
  }
  for(let x=n;x<w;x*=2)pixels.copyWithin(4*(y*w+x),4*y*w,4*(y*w+x));
 }
 return {pixels,w,n,random};
}

function atlas(maxWidth=4096){
 const {pixels,w,n,random}=pigment();
 for(let layer=0;layer<3;layer++){
  const ridge=new Float32Array(w);
  // Overlapping, offset spurs form broad karst shoulders. Rounding
  // their crests keeps individual peaks from turning into spires.
  for(let j=0;j<39;j++){
   const center=random()*Math.PI*2-Math.PI;
   const groupHeight=.054+.109*random();
   const width=.078+.139*random();
   for(let spur=0;spur<3;spur++){
    const a=center+(spur-1)*width*.57;
    const spread=width*(.38+.57*random());
    const altitude=groupHeight*(spur===1?1:.54+.32*random());
    const tilt=.49+.89*random(),power=1.27+1.2*random();
    const start=Math.floor((a-spread*1.53)/(Math.PI*2)*w+w/2);
    const end=Math.ceil((a+spread*1.53)/(Math.PI*2)*w+w/2);
    for(let x=start;x<=end;x++){
     const delta=(x/w-.5)*Math.PI*2-a;
     const distance=Math.abs(delta)/(spread*(delta>0?tilt:2-tilt));
     if(distance>=1)continue;
     const summit=(1-distance**power)**1.32;
     const k=(x+w)%w;
     ridge[k]=Math.max(ridge[k],altitude*summit);
    }
   }
  }
  for(let size=32;size<=2048;size*=2){
   const ink=Float32Array.from({length:size},()=>random()-.5);
   for(let i=0;i<w;i++){
    const u=size*i/w,j=Math.floor(u),v=u-j;
    ridge[i]+=(ink[j]*(1-v)+ink[(j+1)%size]*v)*.064*(32/size)**.59;
   }
  }
  for(let i=0;i<w;i++){
   const a=(i/w-.5)*Math.PI*2;
   // Overlapping saddles. The nearest shore falls away towards the centre.
   const shoulder=(centre,spread)=>Math.exp(-(((a-centre)/spread)**2));
   const wings=T.MathUtils.smoothstep(Math.abs(a),.09,.42);
   const spur=layer===0?.091*shoulder(.136,.104)+.047*shoulder(-.243,.064):
    layer===1?.073*shoulder(-.216,.052)+.068*shoulder(.204,.095):
     .026*shoulder(-.235,.124)+.054*shoulder(.211,.092);
   // Keep the valley below the reflected moon as seen from the house.
   const valley=1-[.27,.48,.53][layer]*shoulder(-.126,.098);
   const top=([.069,.037,.004][layer]+spur+Math.max(0,ridge[i])*(.28+.68*wings))*valley;
   pixels[4*(layer*w+i)]=255*top/.32;
  }
 }
 // The source atlas must also fit a 2K device before the panorama can bake.
 const width=maxWidth<w?w/2:w;
 if(width<w){
  const packed=new Uint32Array(pixels.buffer);
  for(let i=0;i<width*n;i++)packed[i]=packed[2*i];
 }
 const map=new T.DataTexture(new Uint8Array(pixels.buffer,0,width*n*4),width,n,T.RGBAFormat);
 map.name='Pavilion ink';
 map.wrapS=map.wrapT=T.RepeatWrapping;
 map.minFilter=map.magFilter=T.LinearFilter;
 map.needsUpdate=true;
 return map;
}

const output=`
 uniform float gain,pavilionFade;
 uniform vec4 viewport;
 vec4 pavDisplay(vec3 c,float a){
  c=max(vec3(0.),c*gain);
  float sdr=step(.3,linearToOutputTexel(vec4(.25)).r);
  vec3 mapped=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14);
  vec3 result=linearToOutputTexel(vec4(mix(c,mapped,sdr),1.)).rgb;
  float grit=fract(52.982*fract(dot(gl_FragCoord.xy-viewport.xy,vec2(.06711056,.00583715))))-.5;
  return vec4(max(vec3(0.),result+grit*step(.0001,gain)*mix(.00048,.00392,sdr)),pavilionFade*a);
 }`;
const skyVertex=`
 varying vec3 direction;
 void main(){
  direction=position;
  gl_Position=(projectionMatrix*vec4(mat3(modelViewMatrix)*position,1.)).xyww;
 }`;
const heavens=`
 vec3 paintSky(vec3 d){
  vec3 c=pavHeavens(d);
  // Seed point stars in direction space. No parallax or crawling at the seam.
  vec3 cell=d*82.,index=floor(cell);
  vec3 seed=fract(index*vec3(.1031,.103,.0973));
  seed+=dot(seed,seed.yzx+33.33);
  seed=fract((seed.xxy+seed.yzz)*seed.zyx);
  vec3 delta=fract(cell)-(.18+.64*seed);
  float sparkle=exp2(-dot(delta,delta)*309.)*smoothstep(.41,.91,seed.x);
  float veil=smoothstep(.09,.32,d.y)*smoothstep(.087,.2,length(d-pavMoon));
  c+=mix(vec3(.32,.57,.91),vec3(1.,.82,.62),seed.z)*sparkle*veil*(.65+.16*sin(pavilionWind*1.1+19.*seed.y));
  vec2 uv=vec2(d.x-d.z*.52+pavilionWind*.0015,d.y*3.6);
  vec3 clouds=pavNoise(uv);
  vec3 stroke=pavNoise(vec2(uv.x*2.,uv.y*4.+clouds.g*.17));
  float pigment=smoothstep(.42,.76,clouds.r*.72+stroke.g*.28);
  float horizon=pavBell((d.y-.08)*4.5);
  c*=.81+.28*clouds.g+.093*stroke.r;
  c=mix(c,vec3(.058,.088,.144)*pavQuiet(d),.17*pigment*horizon*smoothstep(.069,.164,length(d-pavMoon)));
  return c;
 }`;
const skyFragment=shared+heavens+output+`
 varying vec3 direction;
 void main(){
  gl_FragColor=pavDisplay(paintSky(normalize(direction)),1.);
 }`;

function cylinder(radius,layer,atlas){
 const p=[],uv=[],index=[];
 for(let i=0;i<=256;i++){
  const u=i/256,a=(u-.5)*Math.PI*2;
  // Clip each sector against an upper bound of its skyline. This saves
  // fragment work above the ridge without a discard or per-eye CPU updates.
  const {data,width}=atlas.image,step=width/256;
  let high=.21;
  if(layer<3){
   let peak=0;
   for(let k=-step-1;k<=step+1;k++){
    const x=(i*step+k+width)%width;
    peak=Math.max(peak,data[4*(layer*width+x)]);
   }
   high=.32*peak/255+.018;
  }
  for(const h of [-.04,high]){
   p.push(radius*Math.sin(a),h*radius-.38,-radius*Math.cos(a));
   uv.push(u,h);
  }
  if(i<256){
   const k=2*i;
   index.push(k,k+1,k+2,k+1,k+3,k+2);
  }
 }
 const geo=new T.BufferGeometry();
 geo.setAttribute('position',new T.Float32BufferAttribute(p,3));
 geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
 geo.setIndex(index);
 return geo;
}
const ringVertex=`
 uniform mat4 stageInverse;
 varying vec2 st;
 varying vec3 ray;
 void main(){
  st=uv;
  ray=position-(stageInverse*vec4(cameraPosition,1.)).xyz;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;
const ring=`
 vec4 paintRing(float u,float h,float level,vec3 d,bool cloud){
  float quiet=pavQuiet(d);
  float t=pavilionWind;
  vec3 smear=pavNoise(vec2(u*8.+t*.003,h*11.+level*.27));
  vec3 fiber=pavNoise(vec2(u*26.-t*.002,h*24.+smear.g*.22));
  if(cloud){
   float mist=pavBell((h-.103+.026*(smear.r-.5))*19.);
   float air=smoothstep(.34,.78,.57*smear.g+.43*fiber.r);
   float wisp=pavBell((h-.114+.053*smear.g)*52.)*smear.r*fiber.g;
   vec3 c=vec3(.053,.115,.152)*quiet;
   c+=vec3(.046,.069,.098)*pavBell((d.x+.105)*8.)*max(-d.z,0.);
   return vec4(c,(mist*air*.26+wisp*.26)*smoothstep(-.013,.02,h));
  }else{
   float summit=.32*pavProfile(u,level).r;
   float distance=summit-h;
   #ifdef PANORAMA
    float aa=.00038+.00042*smear.g+.00021*(2.-level);
   #else
    float aa=max(.0009,.67*fwidth(distance))+.0015*smear.g+.00065*(2.-level);
   #endif
   float silhouette=smoothstep(-aa,aa,distance)*smoothstep(-.036,.024,h)*smoothstep(.008,.044,summit);
   #ifdef CLASSIC_OPT
    // Keep the derivative and antialiased outline. Skip interior detail
    // below 1/16 of an 8-bit alpha step, including empty pixels.
    if(silhouette*pavilionFade<.000244){
     return vec4(pavInk(level,h,summit,.59)*quiet,silhouette);
    }
   #endif
   float vertical=u*113.+h*3.4+.177*smear.r;
   vec3 rock=pavNoise(vec2(vertical,h*2.71));
   float facet=pavProfile(u-.00068,level).r-pavProfile(u+.00068,level).r;
   float shade=clamp(.59-2.28*facet+.81*(rock.r-.5)+.17*(rock.b-.5),0.,1.);
   vec3 c=pavInk(level,h,summit,shade);
   float ink=pavBell((distance-.012)*65.);
   vec3 gully=pavNoise(vec2(vertical*1.7+.26*rock.r,h*6.29));
   float ridge=pow(clamp(.3+3.1*facet+.4*gully.g+.27*(rock.g-.5),0.,1.),2.);
   c*=.81-.047*ink+.15*fiber.r+.43*ridge;
   c+=vec3(.019,.035,.061)*pavBell((d.x+.105)*7.)*max(-d.z,0.)*(1.-level*.27);
   float air=pavBell((h-.069+.018*smear.g)*20.)*(.12+.23*fiber.r);
   c=mix(c,vec3(.039,.067,.103),air);
   return vec4(c*quiet,silhouette);
  }
 }`;
const ringFragment=shared+output+ring+`
 varying vec2 st;
 varying vec3 ray;
 uniform float level;
 void main(){
  vec4 ink=paintRing(st.x,st.y,level,normalize(ray),level==3.);
  gl_FragColor=pavDisplay(ink.rgb,ink.a);
 }`;

// Flatten the four rings from the house eye, retaining their different
// radii in the bake. Pack extra rows near the horizon and use square-root
// encoding for the dark washes and the disc's above-white highlights.
const panorama='#define PANORAMA\n'+shared+heavens+ring+`
 vec4 panoramaAt(vec2 st){
  float a=(st.x-.5)*6.28318530718,v=st.y*2.-1.;
  float y=sign(v)*(1.6-sqrt(2.56-2.4*abs(v)))/1.2;
  vec2 dir=vec2(sin(a),-cos(a));
  float span=sqrt(1.-y*y);
  vec3 d=vec3(dir.x*span,y,dir.y*span);
  vec3 c=paintSky(d);
  for(int i=0;i<4;i++){
   float radius=i==0?38.:i==1?24.:i==2?14.:10.;
   float t=sqrt(radius*radius-4.2*4.2*dir.x*dir.x)-4.2*dir.y;
   vec2 p=vec2(0.,4.2)+dir*t;
   float u=atan(p.x,-p.y)*.1591549431+.5;
   float h=(1.55+.38+t*y/span)/radius;
   if(h<-.04||h>.32)continue;
   vec4 ink=paintRing(u,h,float(i),d,i==3);
   c=mix(c,ink.rgb,ink.a);
  }
  return vec4(sqrt(.5*c),1.);
 }`;

export const bakedReflectionGLSL=moon+panoramaGLSL+`
 uniform sampler2D pavilionSkyMap;
 vec3 samplePavilionSky(vec3 origin,vec3 ray){
  // Shift grazing lake samples toward the darker near shore without
  // moving the reflected moon. The sky passes a zero origin.
  float y=ray.y+origin.y*.19*(1.-smoothstep(.03,.104,ray.y));
  vec2 uv=vec2(atan(ray.x,-ray.z)*.1591549431,y*(.8-.3*abs(y)))+.5;
  vec3 ink=panoramaSample(pavilionSkyMap,uv,true).rgb;
  return 2.*ink*ink;
 }`;
const bakedSky=bakedReflectionGLSL+output+`
 varying vec3 direction;
 void main(){
  vec4 c=pavDisplay(samplePavilionSky(vec3(0.),normalize(direction)),1.);
  gl_FragColor=vec4(c.rgb*c.a,1.);
 }`;

export async function bakePavilionSky(layers,signal){
 let map;
 await upload(layers.renderer,signal,()=>{
  const ink=atlas(layers.renderer.capabilities.maxTextureSize);
  try{
   map=renderPanorama(layers,'Pavilion panorama',1024,panorama,{
    pavilionAtlas:{value:ink},pavilionWind:{value:0}
   });
  }finally{ink.dispose();}
 });
 globalThis.premiere?.trace?.step('pavilion-sky');
 signal.throwIfAborted();
 return map;
}

export function createPavilionSky(back,uniforms,classicOpt=false,skyMap){
 const group=new T.Group();
 group.name='Ink mountains';
 back.add(group);
 if(skyMap)uniforms.pavilionSkyMap=skyMap;
 else uniforms.pavilionAtlas={value:atlas()};
 uniforms.pavilionWind={value:0};
 uniforms.stageDetail??={value:1};
 const fade={value:1},skyGain={value:1};
 function add(name,geometry,vertexShader,fragmentShader,order,level=0){
  const material=new T.ShaderMaterial({
   uniforms:{...uniforms,gain:skyGain,pavilionFade:fade,level:{value:level}},
   defines:classicOpt&&fragmentShader===ringFragment?{CLASSIC_OPT:1}:{},vertexShader,fragmentShader,
   transparent:!skyMap,depthWrite:false,depthFunc:T.LessEqualDepth,side:skyMap?T.BackSide:T.DoubleSide
  });
  material.forceSinglePass=true;
  const mesh=new T.Mesh(geometry,material);
  mesh.name=name;
  mesh.renderOrder=order;
  mesh.frustumCulled=false;
  group.add(mesh);
 }
 add('Wax moon',new T.BoxGeometry(2,2,2),skyVertex,skyMap?bakedSky:skyFragment,skyMap?4:-998);
 // Baked mode needs neither the four transparent meshes nor their atlas.
 if(!skyMap)for(const [i,r] of [38,24,14,10].entries()){
  add(i===3?'Cloud sea':'Ink ridge '+i,cylinder(r,i,uniforms.pavilionAtlas.value),ringVertex,ringFragment,-997+i,i);
 }
 return {update(state,scene){
  group.visible=state.reveal>.001;
  skyGain.value=Math.max(uniforms.gain.value,(state.hold??0)*.76)*(state.theatreCues?.[3]??1);
  fade.value=T.MathUtils.smoothstep(state.reveal,.08,.99);
  uniforms.pavilionWind.value=scene.intro?.reducedMotion?0:scene.clock.time;
 }};
}
