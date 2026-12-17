import * as T from '../../../vendor/three/build/three.module.min.js';
import {pavilionReflectionGLSL} from './pavilion-sky.js';
import {lampSites,lampPose,lampAccent} from './pavilion-lamps.js';
import {pavilionBreeze} from './pavilion-life.js';

const REACH=45;

// Tileable slope and roughness. Integral periods yield a seamless surface.
// Both passes read the same advected samples, filtered down with distance.
function windField(){
 const size=128;
 const rgba=new Uint8ClampedArray(size*size*4);
 const periods=[
  [1,2],[2,-3],[3,-1],[-3,4],[2,5],[-5,3],[7,2],[3,7],
  [2,9],[-6,11],[7,-13],[1,17],[-7,18],[-11,21],[3,25],[8,-29]
 ];
 const terms=periods.map(([x,y],i)=>{
  const d=Math.hypot(x,y);
  const tab=new Float32Array(size);
  for(let j=0;j<size;j++)tab[j]=Math.sin(j*Math.PI*2/size+i*1.721+i*i*.27);
  return {x,y,dx:x/d,dz:y/d,tab};
 });
 for(let z=0,k=0;z<size;z++){
  for(let x=0;x<size;x++){
   let a=0,b=0,c=0,d=0;
   for(let i=0;i<terms.length;i++){
    const t=terms[i],s=t.tab[(x*t.x+z*t.y)&127];
    if(i<8){a+=t.dx*s;b+=t.dz*s;}
    else{c+=t.dx*s;d+=t.dz*s;}
   }
   rgba[k++]=128+a*22;rgba[k++]=128+b*22;
   rgba[k++]=128+c*27;rgba[k++]=Math.max(0,Math.min(255,128+d*18));
  }
 }
 const tex=new T.DataTexture(new Uint8Array(rgba.buffer),size,size);
 tex.name='Pavilion wind slopes';
 tex.wrapS=tex.wrapT=T.RepeatWrapping;
 tex.minFilter=T.LinearMipmapLinearFilter;
 tex.magFilter=T.LinearFilter;
 tex.generateMipmaps=true;
 tex.needsUpdate=true;
 return tex;
}

// Invert the camera, not the room. All calculations are in stage metres.
// Re-evaluate the reflected direction at each wave facet for each eye.
const common=`
 uniform float clock,gain;
 uniform mat4 stageInverse;
 uniform vec4 viewport;
 uniform sampler2D windField;
 uniform vec4 tide; // reach, travelled beat phase, pulse, reveal
 uniform vec4 ripple;
 uniform float breeze;
 varying vec3 lakePoint,lakeEye;
 const float level=-.38;
 const vec3 leafGold=vec3(1.,.575,.207);
 float narrow(float d,float w){
  return exp2(-abs(d)/w);
 }
 vec3 waves(vec3 p,out vec4 fine){
  float t=clock;
  vec2 uv=p.xz;
  vec4 a=texture2D(windField,uv*vec2(.114,.156)+vec2(.007,.024)*t)-.5;
  vec2 crossWind=mat2(.968,.251,-.251,.968)*uv;
  vec4 b=texture2D(windField,crossWind*vec2(.159,.437)-vec2(.011,.032)*t)-.5;
  vec4 c=texture2D(windField,uv*vec2(.43,.93)+vec2(.019,.068)*t)-.5;
  float wind=.91+.58*a.r-.52*a.g+.076*breeze;
  vec2 slope=(a.rg*.047+a.ba*.022+b.rg*.041+b.ba*.039+c.rg*.018+c.ba*.006)*wind;
  vec2 delta=uv-ripple.xy;
  if(ripple.w>0.&&dot(delta,delta)<.56){
   float r=max(.001,length(delta)),d=r-ripple.z+.008*c.r;
   float crest=sin(91.*d)*exp2(-213.*d*d);
   slope+=delta/r*(ripple.w*crest*.022);
  }
  fine=vec4(a.b+b.g+c.r,b.b+a.g+c.a,b.a-a.r+c.g,a.a+b.b+c.b);
  return normalize(vec3(slope.x,1.,slope.y));
 }
 float wet(float cosine){
  float rim=1.-cosine;
  return .079+.62*rim*rim*rim;
 }
 vec3 reproject(vec3 normal){
  vec3 d=reflect(normalize(lakePoint-lakeEye),normal);
  d.y=max(.005,d.y);
  return normalize(d);
 }
 float shore(float r){
  return 1.-smoothstep(tide.x-.42,tide.x,r);
 }
 vec3 seaDisplay(vec3 linear){
  vec3 c=max(linear*gain,vec3(0.));
  float ldr=step(.3,linearToOutputTexel(vec4(.25)).r);
  vec3 soft=clamp((c*(2.51*c+.03))/(c*(2.43*c+.59)+.14),0.,1.);
  return linearToOutputTexel(vec4(mix(c,soft,ldr),1.)).rgb;
 }`;
const vertex=`
 uniform mat4 stageInverse;
 uniform vec4 tide;
 varying vec3 lakePoint,lakeEye;
 void main(){
  lakePoint=vec3(position.x*tide.x,-.38,position.z*tide.x);
  lakeEye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(lakePoint,1.);
 }`;
const surface=common+pavilionReflectionGLSL+`
 #ifdef PREMIERE
 uniform sampler2D dancerMap;
 uniform float dancerGain,responseAge;
 uniform vec4 shortForm,uFootWake;
 uniform vec3 waterArc;
 uniform float replySide;
 #endif
 void main(){
  vec3 p=lakePoint;
  vec4 fine;
  vec3 n=waves(p,fine);
  vec3 ray=reproject(n);
  float r=length(p.xz);
  float view=clamp(dot(normalize(lakeEye-p),n),0.,1.);
  float fresnel=wet(view);
  vec3 sky=samplePavilionSky(p,ray);
  float eddy=smoothstep(-.36,.88,fine.x*.74+fine.z*.52);
  vec3 c=mix(vec3(.0038,.009,.014),vec3(.0075,.017,.021),eddy);
  c+=vec3(.019,.028,.034)*narrow(fine.w+.48*fine.x,.083)*smoothstep(.06,.67,fine.y);
  // Break the broad lunar disc into coherent streaks on long swell fronts.
  // They move in metres, so a head turn never drags the glints with it.
  float lunar=smoothstep(.095,.57,sky.r);
  float roll=texture2D(windField,p.xz*vec2(.043,.117)+clock*vec2(.003,.015)).g-.5;
  float path=smoothstep(.018,.23,roll+.42*fine.x-.16*fine.z);
  float fragments=.072+path*.71;
  c+=sky*fresnel*vec3(.92,.958,1.)*mix(1.,fragments,lunar);
  if(ripple.w>0.&&distance(p.xz,ripple.xy)<.76){
   float d=length(p.xz-ripple.xy)-ripple.z+.012*fine.x;
   float arc=narrow(d,.012)+.43*narrow(d+.073,.008);
   c+=vec3(.022,.041,.047)*arc*ripple.w*smoothstep(-.34,.57,fine.y);
  }
  // A broken gold path under the moon. Only short ripples facing the source
  // pick up the warm glints; the rest of the basin stays cold near-black.
  vec3 moon=pavMoon;
  vec2 track=vec2(dot(ray.xz,vec2(-moon.z,moon.x)),ray.y-moon.y);
  float glitter=exp2(-dot(track*vec2(166.,45.),track))*max(0.,dot(ray,moon));
  c+=leafGold*glitter*(.017+.46*smoothstep(.27,.74,fine.a))*(1.-view);

  // The curved jade undercut is only 11 cm above the water. Project its
  // reflected silhouette rather than painting a stationary ring on the floor.
  vec2 slope=ray.xz/max(.024,ray.y);
  float under=length(p.xz+.11*slope)-2.33;
  float rim=length(p.xz+.32*slope)-2.42;
  float occlusion=1.-smoothstep(-.019,.019,min(under,rim));
  c=mix(c,vec3(.0019,.0049,.006),occlusion*.93);
  c+=leafGold*(.061*narrow(rim,.017)+.013*narrow(under,.031));
  c*=mix(.21,1.,smoothstep(2.02,2.68,r));
  // One wave train per bar. Use unwrapped stage time, so seeking, pausing
  // and bullet time produce the same crest in both eyes without integration.
  float dist=r-2.42;
  float phase=fract(dist*.311-tide.y+.5)-.5;
  float px=max(.002,min(.12,fwidth(dist)*.31));
  float mask=smoothstep(.0,.32,dist)*(1.-smoothstep(1.,6.4,dist));
  float jitter=.018*fine.x+.026*fine.z;
  float ridge=narrow(phase+jitter,.005+px*.45)+.38*narrow(phase+.028+jitter,.003+px*.29);
  float flakes=smoothstep(-.34,.53,fine.y+.28*fine.w);
  float pulse=(.04+.043*tide.z)*(.34+2.31*flakes);
  c+=leafGold*mask*pulse*(ridge/(1.+px*41.)+.19*narrow(phase,.045));
  c+=leafGold*.031*narrow(dist-.075,.052);
  float goldDust=narrow(fine.x-.32*fine.y,.026)*smoothstep(.28,.72,fine.z);
  c+=leafGold*mask*goldDust*(.044+.22*narrow(phase,.079));
  c+=leafGold*narrow(r-tide.x+.19,.078)*(1.-tide.w)*.17;
  float grit=fract(52.982*fract(dot(gl_FragCoord.xy-viewport.xy,vec2(.06711056,.00583715))))-.5;
  c=mix(c,vec3(.009,.021,.032),smoothstep(35.,45.,r));
  #ifdef PREMIERE
  if(waterArc.z>.001&&r>2.39){
   float side=abs(waterArc.x)<.1?1.:smoothstep(.18,1.38,p.x*waterArc.x);
   float a=atan(p.z,abs(p.x))+1.03;
   float brush=waterArc.y*1.32-.39;
   float stroke=r-(3.43+.82*a+.46*waterArc.y)+.026*fine.x;
   float tip=narrow(a-brush,.36)+.5*narrow(a-brush+.24,.44);
   float line=narrow(stroke,.048)+.31*narrow(stroke+.13,.072);
   c+=mix(leafGold,vec3(.34,.97,.86),.44)*line*tip*side*waterArc.z*1.93;
  }
  if(dancerGain>0.&&r>2.398){
   // Along the specular ray, the intersection with deck height must
   // still be outside the jade lip. This also clips the low-angle dead zone.
   vec2 atLip=p.xz+(lakeEye.xz-p.xz)*(-level)/max(.001,lakeEye.y-level);
   float clearLip=smoothstep(2.398,2.472,length(atLip));
   vec2 uv=(gl_FragCoord.xy-viewport.xy)/viewport.zw+n.xz*vec2(.026,.055);
   vec4 ghost=texture2D(dancerMap,clamp(uv,vec2(.002),vec2(.998)));
   vec3 rgb=ghost.rgb/max(ghost.a,.002);
   vec3 reflected=pow(clamp(rgb,vec3(0.),vec3(1.)),vec3(2.2))*vec3(.72,.91,1.12);
   float visibility=clearLip*(1.-smoothstep(6.,15.,r))*(.51+.48*fresnel);
   c=mix(c,reflected,clamp(ghost.a*visibility,0.,.87));
  }
  if(uFootWake.w>0.){
   float crest=length(p.xz-uFootWake.xy)-uFootWake.z*3.12+.018*fine.z;
   c+=leafGold*uFootWake.w*(.33*narrow(crest,.042)+.17*narrow(crest+.12,.023))*(1.-smoothstep(.2,1.77,uFootWake.z));
  }
  if(responseAge>=0.&&responseAge<1.86){
   float wave=length(p.xz-vec2(2.1*replySide,-2.6))-responseAge*3.17+.017*fine.x;
   c+=shortForm.w*leafGold*(.46*narrow(wave,.035)+.17*narrow(wave+.21,.017))*(1.-smoothstep(.15,1.86,responseAge));
  }
  #endif
  vec3 display=seaDisplay(c);
  display+=grit*mix(1./1800.,1./255.,step(.3,linearToOutputTexel(vec4(.25)).r));
  float alpha=mix(shore(r),1.,smoothstep(.75,.86,tide.w))*smoothstep(.0,.12,tide.w);
  gl_FragColor=vec4(max(display,vec3(0.))*alpha,alpha);
 }`;

// The second draw only touches projected bounds, never a second scene. Cast
// a ray toward each virtual object below the plane and slide the box vertex
// back to the real surface. This gives per-eye parallax and allows the usual
// depth buffer to reject pixels hidden by the jade platform and architecture.
function proxies(sitesList){
 const box=new T.BoxGeometry(1,1,1);
 const {position}=box.attributes;
 const pos=[],sites=[],index=[];
 function add(x,y,z,id){
  const start=pos.length/3;
  for(let i=0;i<position.count;i++){
   pos.push(position.getX(i),position.getY(i),position.getZ(i));
   sites.push(x,y,z,id);
  }
  for(const i of box.index.array)index.push(start+i);
 }
 // Stage-space transforms mirror tools/stages/build_celestial_pavilion.py.
 for(const sign of [-1,1]){
  add(sign*11.04,0,0,-2);
  for(let i=0;i<10;i++){
   const a=sign*(.94+i*.115),r=3.17+.317*i;
   add(Math.sin(a)*r,-.323+.009*Math.sin(i*1.41),-Math.cos(a)*r,-3-(.193+i*.0091));
  }
 }
 for(let i=0;i<6;i++){
  const theta=Math.PI*(1+2*i)/6;
  add(Math.sin(theta)*7.4,0,-Math.cos(theta)*7.4,-1);
 }
 for(let i=0;i<sitesList.length;i++)add(...sitesList[i],i);
 box.dispose();
 const batch=new T.BufferGeometry();
 batch.setAttribute('position',new T.Float32BufferAttribute(pos,3));
 batch.setAttribute('site',new T.Float32BufferAttribute(sites,4));
 batch.setIndex(index);
 return batch;
}

const reflectionVertex=`
 attribute vec4 site;
 uniform mat4 stageInverse;
 uniform vec3 wick[8];
 uniform float accent[24];
 varying float reply;
 varying vec3 lakePoint,lakeEye;
 varying vec4 source;
 void main(){
  const float y=-.38;
  lakeEye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  source=site;reply=0.;
  vec2 width=vec2(5.05);
  float top=5.64;
  if(site.w>=0.){
   source.xyz=wick[int(site.w)];reply=accent[int(site.w)];
   width=vec2(1.95);top=source.y+1.36;
  }else if(site.w< -3.){
   width=vec2(1.24);top=.03;
  }else if(site.w< -1.5){
   width=vec2(3.56,18.42);top=2.12;
  }
  vec3 box=vec3(source.x,2.*y-mix(y+.003,top,.5-position.y),source.z);
  box.xz+=width*position.xz;
  float t=max(.0,lakeEye.y-y)/max(.001,lakeEye.y-box.y);
  lakePoint=mix(lakeEye,box,t);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(lakePoint,1.);
  gl_Position.z-=2e-6*gl_Position.w;
 }`;
const reflection=common+`
 varying float reply;
 varying vec4 source;
 // Distance intervals along the incident ray for the six column footings,
 // shaft collars and the swept eaves. The three ranges share inverse slopes.
 vec2 slab(vec3 base,vec3 reciprocal,vec3 offset,vec3 halfSize){
  vec3 t=(offset-base)*reciprocal;
  vec3 h=abs(reciprocal)*halfSize;
  vec3 near=t-h,far=t+h;
  return vec2(max(0.,max(near.x,max(near.y,near.z))),min(far.x,min(far.y,far.z)));
 }
 vec4 pagoda(vec3 p,vec3 d,float strength,vec4 fine){
  vec2 f=source.xz/7.4,r=vec2(f.y,-f.x);
  vec2 local=p.xz-source.xz;
  vec3 o=vec3(dot(local,r),p.y,dot(local,f));
  vec3 v=vec3(dot(d.xz,r),d.y,dot(d.xz,f));
  vec3 inv=mix(vec3(-1.),vec3(1.),step(vec3(0.),v))/max(abs(v),vec3(.0002));
  vec2 base=slab(o,inv,vec3(0.,-.06,0.),vec3(.586,.32,.586));
  vec2 post=slab(o,inv,vec3(0.,1.77,0.),vec3(.183,1.54,.183));
  vec2 cap=slab(o,inv,vec3(0.,3.87,0.),vec3(1.45,.62,1.45));
  vec2 pole=slab(o,inv,vec3(0.,4.51,0.),vec3(.083,.47,.083));
  vec3 foot=o+base.x*v,wood=o+post.x*v,roof=o+v*cap.x;
  float hb=step(base.x,base.y);
  float hs=step(post.x,post.y);
  float brass=narrow(wood.y-.396,.045)+narrow(wood.y-3.06,.047)+.64*narrow(wood.y-.64,.017);
  vec3 shaft=vec3(.011,.006,.005)+leafGold*(brass*.135+.14*narrow(min(abs(wood.x),abs(wood.z))-.143,.022));
  float band=.046*narrow(foot.y-.24,.019)+.053*narrow(foot.y+.046,.023)
     +.074*narrow(foot.y+.22,.017);
  float corner=narrow(min(abs(foot.x),abs(foot.z))-.56,.043);
  float sideLight=.018+.018*corner+.010*fine.z;
  vec3 stone=vec3(.011,.021,.028)+vec3(.49,.68,.74)*sideLight+leafGold*band;
  // Profile of a square swept roof. Raise each of the four tips separately
  // and run an amber drip edge around the underside.
  vec2 q=abs(roof.xz)/1.45;
  float peak=1.-max(q.x,q.y);
  float curl=.49*q.x*q.x*q.y*q.y;
  float underside=3.47+curl-.21*peak;
  float top=3.602+curl+.912*peak;
  float exitHeight=o.y+cap.y*v.y;
  float h=step(cap.x,cap.y)*step(roof.y,top)*step(underside,exitHeight);
  float spire=step(pole.x,pole.y);
  float trim=narrow(roof.y-underside,.037)+.44*narrow(roof.y-top,.027);
  float lip=narrow(max(abs(roof.x),abs(roof.z))-1.39,.056);
  vec3 tile=vec3(.005,.015,.022)+leafGold*(trim*.214+.042*spire+.08*lip);
  float hit=max(max(hb,hs),max(h,spire));
  vec3 col=mix(mix(tile,shaft,hs),stone,hb);
  float tideLight=narrow(fine.y-.17*fine.w,.077)*smoothstep(.07,.55,fine.z);
  col+=vec3(.005,.011,.016)+leafGold*.042*tideLight;
  hit*=clamp(.83+.26*fine.x,.61,.99);
  return vec4(seaDisplay(col*(.64+strength))*hit,hit);
 }
 vec4 bridge(vec3 p,vec3 d,float strength,vec4 fine){
  vec3 local=p-source.xyz;
  float t=((local.x>0.?.91:-.91)-local.x)/((d.x<0.?-1.:1.)*max(.0005,abs(d.x)));
  vec3 q=local+d*t;
  float z=q.z/8.37;
  float above=q.y-.76+1.194*z*z;
  float rail=narrow(above-.442,.036)+.42*narrow(above-.16,.04);
  float post=1.-smoothstep(.031,.079,abs(fract(z*6.+.5)-.5)*1.395);
  float upright=post*step(.0,above)*step(above,.58);
  float stone=step(-.38,above)*step(above,.0);
  float mask=clamp(stone+upright+rail,0.,1.)*step(0.,t)*step(abs(z),1.);
  float w=clamp(.83+.25*fine.z,.58,1.)*mask;
  vec3 color=vec3(.012,.023,.032)+leafGold*(.057*rail+.044*post*narrow(above-.56,.024));
  return vec4(seaDisplay(color*(.57+strength))*w,w);
 }
 vec4 island(vec3 p,vec3 d,float strength,vec4 fine){
  float r=-3.-source.w;
  vec2 local=p.xz-source.xz;
  float dist=length(local)-r;
  float t=(source.y-p.y)/max(.025,d.y);
  float mask=(1.-smoothstep(-.018,.018,length(local+t*d.xz)-r))*.43;
  mask+=.253*narrow(dist,.043);
  float rim=narrow(dist+.017*fine.x-.022,.017)*(.026+.025*fine.w);
  vec3 c=vec3(.008,.018,.019)*mask+leafGold*rim+vec3(.009,.016,.017)*narrow(dist,.095);
  return vec4(seaDisplay(c),mask);
 }
 vec4 lantern(vec3 p,vec3 d,float strength,vec4 fine){
  // Resolve the nearest point to the wick in the plane normal to this ray.
  // Looking down shortens the glass body instead of stretching the reflection.
  vec3 offset=source.xyz-p;
  float travel=dot(d,offset);
  vec3 perp=offset-d*travel;
  float h=length(d.xz);
  float y=perp.y/max(.01,h);
  float x=sqrt(max(.0,dot(perp,perp)-y*y));
  float height=.162+.072*h;
  vec2 uv=vec2(x/.172,y/height);
  float core=dot(uv,uv);
  float side=1.-smoothstep(.65,1.09,abs(uv.x));
  float cap=narrow(abs(uv.y)-.96,.19);
  float glass=(1.-smoothstep(.68,1.15,abs(uv.y)))*side;
  float silk=.68+.28*cos(uv.x*15.);
  float tassel=narrow(x,.024)*narrow(y-.39*h,.084);
  float ember=exp2(-core*1.28)+glass*silk+.31*cap*side+.31*tassel;
  float halo=exp2(-core*.21)*.122;
  float broken=.78+.44*fine.b;
  float glint=narrow(x,.116)*narrow(y,.44)*(.07+.58*smoothstep(.25,.71,fine.y));
  float light=(ember*1.72+halo+glint)*strength*broken;
  vec3 c=mix(vec3(1.,.326,.066),vec3(1.,.66,.21),glass*.64)*light;
  return vec4(seaDisplay(c)*smoothstep(.0,.18,travel),0.);
 }
 void main(){
  vec3 p=lakePoint;
  vec4 fine;
  vec3 n=waves(p,fine);
  vec3 ray=reproject(n);
  float view=clamp(dot(normalize(lakeEye-p),n),0.,1.);
  float strength=wet(view);
  vec4 reflected;
  if(source.w>=0.)reflected=lantern(p,ray,strength,fine);
  else if(source.w< -3.)reflected=island(p,ray,strength,fine);
  else if(source.w< -1.5)reflected=bridge(p,ray,strength,fine);
  else reflected=pagoda(p,ray,strength,fine);
  float mask=shore(length(p.xz))*smoothstep(.03,.68,tide.w);
  gl_FragColor=reflected*mask*(1.+reply);
 }`;

const drops=[[-2.49,-3.44],[2.63,-2.77],[-3.52,.41],[3.52,1.89],[-.64,-5.9],[4.27,-3.41]];

export function createPavilionWater(back,uniforms){
 const wind=windField();
 const tide=new T.Vector4();
 const extended=!!uniforms.shortForm,sites=lampSites(extended);
 const wick=sites.map(p=>new T.Vector3(...p));
 const ripple=new T.Vector4();
 const accent=new Float32Array(24);
 const shared={...uniforms,accent:{value:accent},windField:{value:wind},tide:{value:tide},
  wick:{value:wick},ripple:{value:ripple},breeze:{value:0}};
 const lake=new T.Mesh(new T.CircleGeometry(1,96).rotateX(-Math.PI/2),new T.ShaderMaterial({
  uniforms:shared,defines:uniforms.dancerMap?{PREMIERE:1}:{},vertexShader:vertex,fragmentShader:surface
 }));
 lake.name='Mirror pool';lake.frustumCulled=false;lake.renderOrder=10;
 const reflected=new T.Mesh(proxies(sites),new T.ShaderMaterial({
  uniforms:shared,vertexShader:extended?reflectionVertex.replace('wick[8]','wick[24]'):reflectionVertex,fragmentShader:reflection,
  transparent:true,depthWrite:false,blending:T.CustomBlending,
  blendEquation:T.AddEquation,blendSrc:T.OneFactor,blendDst:T.OneMinusSrcAlphaFactor,
  blendSrcAlpha:T.ZeroFactor,blendDstAlpha:T.OneFactor
 }));
 reflected.name='Pavilion reflection bounds';
 reflected.frustumCulled=false;reflected.renderOrder=1;
 back.add(lake,reflected);
 return {
  update(state,scene){
   const progress=T.MathUtils.clamp(state.reveal,0,1);
   const built=Math.min(1,progress*1.33);
   lake.visible=progress>.001;
   reflected.visible=progress>.15;
   const start=state.quality==='lite'||state.effects?.beams===false?22*36:0;
   const inactive=extended&&(state.festivalTime??scene.clock.time)<18?16*36:0;
   reflected.geometry.setDrawRange(start,reflected.geometry.index.count-start-inactive);
   const time=uniforms.clock.value;
   const still=scene.intro?.reducedMotion;
   const bpm=scene.clock.bpm??120;
   tide.set(REACH*built*built,still?0:time*bpm/240,still?0:uniforms.beat.value,progress);
   shared.breeze.value=pavilionBreeze(time);
   const event=Math.max(0,time/3.86+.34),index=Math.floor(event),age=event-index;
   const [x,z]=drops[index%drops.length];
   const fade=T.MathUtils.smoothstep(age,0,.1)*(1-T.MathUtils.smoothstep(age,.18,.78));
   ripple.set(x,z,.052+.81*age,still||state.quality==='lite'?0:fade);
   for(let i=0;i<wick.length;i++){
    lampPose(wick[i],i,state,scene,time,extended);
    accent[i]=lampAccent(i,state);
   }
  }
 };
}
