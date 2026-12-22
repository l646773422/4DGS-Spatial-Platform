import * as T from '../../../vendor/three/build/three.module.min.js';
import {bakedReflectionGLSL,pavilionReflectionGLSL} from './pavilion-sky.js';
import {PAVILION_LAMPS,lampField} from './pavilion-lamps.js';
import {pavilionBreeze} from './pavilion-life.js';

const REACH=45;

// Tileable slope and roughness. Integral periods yield a seamless surface.
// The wicks use a finer octave to break up the narrow streaks.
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
 uniform vec4 viewport,theatreCues;
 uniform sampler2D windField;
 uniform vec2 tide; // reach and reveal
 uniform vec4 ripple;
 uniform float breeze;
 varying vec3 lakePoint,lakeEye;
 const float level=-.38;
 const vec3 amber=vec3(1.,.398,.105);
 float narrow(float d,float w){
  return exp2(-abs(d)/w);
 }
 vec3 waves(vec3 p,out vec4 fine){
  float t=clock;
  vec2 uv=p.xz;
  vec4 a=texture2D(windField,uv*.074+vec2(.004,.011)*t)-.5;
  vec2 crossWind=mat2(.824,.566,-.566,.824)*uv;
  vec4 b=texture2D(windField,crossWind*vec2(.22,.32)+.17*a.rg-vec2(.008,.014)*t)-.5;
  float wind=.79+.49*a.r-.28*a.g+.065*breeze;
  vec2 slope=(a.rg*.034+a.ba*.022+b.rg*.069+b.ba*.041)*wind;
  vec2 delta=uv-ripple.xy;
  if(ripple.w>0.&&dot(delta,delta)<.56){
   float r=max(.001,length(delta)),d=r-ripple.z+.008*b.r;
   float crest=sin(91.*d)*exp2(-213.*d*d);
   slope+=delta/r*(ripple.w*crest*.022);
  }
  fine=vec4(a.b+b.g,b.b+a.g,b.a-a.r,a.a+b.b);
  return normalize(vec3(slope.x,1.,slope.y));
 }
 float wet(float cosine){
  float rim=1.-cosine;
  return .079+.62*rim*rim*rim;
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
 uniform vec2 tide;
 varying vec3 lakePoint,lakeEye;
 void main(){
  lakePoint=vec3(position.x*tide.x,-.38,position.z*tide.x);
  lakeEye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(lakePoint,1.);
 }`;

// Intersect the reflected eye ray with the inside elevations. The pavilions
// project farther over the water than the straight runs of the gallery.
const architecture=`
 vec3 colonnade(vec3 lake,vec3 p,vec3 ray,float fresnel,vec4 ripple){
  float signX=ray.x<0.?-1.:1.;
  vec2 t=(vec2(4.61,3.81)-signX*p.x)/max(.0001,abs(ray.x));
  vec2 walk=p.zy+ray.zy*t.x,tower=p.zy+ray.zy*t.y;
  float side=step(0.,t.x);
  float bay=step(0.,t.y)*(1.-smoothstep(1.78,2.06,abs(tower.x+7.8)+.35*ripple.w));
  side*=smoothstep(-17.6,-13.2,walk.x+1.9*ripple.x)*step(walk.x,1.2);
  if(max(side,bay)==0.)return lake;
  vec2 hit=mix(walk,tower,bay);
  float y=hit.y+.075*ripple.y;
  float span=mix(abs(mod(hit.x+2.4,2.4)-1.2),abs(abs(hit.x+7.8)-1.36),bay);
  float post=1.-smoothstep(.077,.12,span);
  float rail=(1.-smoothstep(.82,.96,y))*(.54+.46*narrow(y-.81,.07));
  float plinth=1.-smoothstep(.14,.18,y);
  float frieze=smoothstep(1.98,2.1,y);
  float roof=mix(2.68,4.96-.32*abs(hit.x+7.8),bay);
  float material=max(max(post,rail),max(plinth,frieze));
  float occlusion=max(side,bay)*material*(1.-smoothstep(roof-.11,roof+.12,y));
  vec3 wood=vec3(.076,.018,.009)*(.67+.27*ripple.y);
  vec3 image=mix(wood,vec3(.014,.028,.047),smoothstep(2.29,2.53,y));
  image=mix(image,vec3(.024,.036,.046),plinth);
  image+=vec3(.09,.115,.148)*narrow(y-.113,.048);
  image+=amber*(.078*narrow(y-2.14,.031)+.037*narrow(y-.89,.024))*theatreCues.y;
  return mix(lake,image*(.23+.94*fresnel)*theatreCues.z,occlusion*.83);
 }`;

const surface=architecture+`
 #ifdef PREMIERE
 uniform sampler2D dancerMap;
 uniform float dancerGain;
 #endif
 void main(){
  vec3 p=lakePoint;
  vec4 fine;
  vec3 n=waves(p,fine),eye=normalize(lakeEye-p);
  vec3 ray=reflect(-eye,n);
  ray.y=max(.005,ray.y);
  float r=length(p.xz);
  float view=clamp(dot(eye,n),0.,1.);
  float fresnel=wet(view);
  float eddy=smoothstep(-.55,.77,fine.x*.74+fine.z*.52);
  vec3 c=mix(vec3(.001,.003,.007),vec3(.005,.012,.018),eddy)*theatreCues.z;
  // The long, low waves break the reflected disc into glints. A shorter
  // cross swell disperses the azimuth even for a grazing sight line.
  vec3 d=normalize(ray+vec3(.042*fine.x,.031*fine.z,.023*fine.y));
  vec3 sky=samplePavilionSky(p,d);
  float glint=smoothstep(.09,.48,sky.r);
  float fragments=.091+.63*smoothstep(-.18,.47,fine.w+.34*fine.z);
  vec2 offset=(d-pavMoon).xy*vec2(9.,5.);
  float lunar=exp2(-dot(offset,offset))*max(0.,-d.z);
  c+=theatreCues.w*fresnel*(sky*mix(.81,fragments,glint)
    +vec3(.15,.22,.28)*lunar*smoothstep(.28,.87,fine.y));
  if(ripple.w>0.&&distance(p.xz,ripple.xy)<.76){
   float rd=length(p.xz-ripple.xy)-ripple.z+.012*fine.x;
   float arc=narrow(rd,.012)+.43*narrow(rd+.073,.008);
   c+=vec3(.022,.041,.047)*arc*ripple.w*smoothstep(-.34,.57,fine.y)*theatreCues.z;
  }
  c=colonnade(c,p,ray,fresnel,fine);
  // Reflected marble nosing and indirect near-shore warmth from its cove.
  vec2 slope=ray.xz/max(.024,ray.y);
  float under=length(p.xz+.12*slope)-2.91;
  float rim=length(p.xz+.37*slope)-2.46;
  float occlusion=1.-smoothstep(-.027,.027,min(under,rim));
  c=mix(c,vec3(.003,.007,.013)*theatreCues.z,occlusion*.91);
  c+=amber*theatreCues.y*(.046*narrow(rim,.065)+.107*narrow(under,.083))*(.84+.31*fine.x);
  c=mix(c,vec3(.037,.068,.112)*theatreCues.w,smoothstep(23.,44.,r));
  #ifdef PREMIERE
  if(dancerGain>0.&&r>2.92){
   vec2 atLip=p.xz+(lakeEye.xz-p.xz)*(-level)/max(.001,lakeEye.y-level);
   float clearLip=smoothstep(2.43,2.52,length(atLip));
   vec2 uv=(gl_FragCoord.xy-viewport.xy)/viewport.zw+n.xz*vec2(.026,.055);
   vec4 ghost=texture2D(dancerMap,clamp(uv,vec2(.002),vec2(.998)));
   vec3 rgb=ghost.rgb/max(ghost.a,.002);
   vec3 reflected=pow(clamp(rgb,vec3(0.),vec3(1.)),vec3(2.2))*vec3(.72,.91,1.12);
   float visibility=clearLip*(1.-smoothstep(6.,15.,r))*(.51+.48*fresnel)*theatreCues.z;
   c=mix(c,reflected,clamp(ghost.a*visibility,0.,.87));
  }
  #endif
  float grit=fract(52.982*fract(dot(gl_FragCoord.xy-viewport.xy,vec2(.06711056,.00583715))))-.5;
  vec3 display=seaDisplay(c)+grit*step(.0001,gain)*mix(1./1800.,1./255.,step(.3,linearToOutputTexel(vec4(.25)).r));
  float alpha=mix(shore(r),1.,smoothstep(.75,.86,tide.y))*smoothstep(.0,.12,tide.y);
  gl_FragColor=vec4(max(display,vec3(0.))*alpha,alpha);
 }`;

// Project tight bounds around the mirrored wicks onto the water. Each eye
// gets its own parallax and the solid deck occludes the light naturally.
const reflectionVertex=`
 uniform mat4 stageInverse;
 uniform vec3 wick[${PAVILION_LAMPS.length}];
 uniform float dimmer[${PAVILION_LAMPS.length}];
 varying float power;
 varying vec3 lakePoint,lakeEye,source;
 void main(){
  const float y=-.38;
  lakeEye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  source=wick[gl_InstanceID];
  power=dimmer[gl_InstanceID];
  if(power<.005){gl_Position=vec4(2.,2.,2.,1.);return;}
  vec3 box=vec3(source.x,2.*y-mix(y+.003,source.y+1.54,.5-position.y),source.z);
  box.xz+=.68*position.xz;
  float t=max(.0,lakeEye.y-y)/max(.001,lakeEye.y-box.y);
  lakePoint=mix(lakeEye,box,t);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(lakePoint,1.);
  gl_Position.z-=2.e-6*gl_Position.w;
 }`;

const drops=[[-2.49,-3.44],[2.63,-2.77],[-3.52,.41],[3.52,1.89],[-.64,-5.9],[4.27,-3.41]];

const reflection=common+`
 varying float power;
 varying vec3 source;
 void main(){
  // Resolve lateral and vertical offsets in the plane perpendicular
  // to the flat reflected ray. Perturb the streak instead of the ray.
  vec4 wind=texture2D(windField,lakePoint.xz*vec2(.21,.34)+vec2(.011,.028)*clock)-.5;
  vec3 ray=normalize((lakeEye-lakePoint)*vec3(-1.,1.,-1.));
  vec3 delta=source-lakePoint;
  float along=dot(ray,delta);
  float inv=inversesqrt(max(.0001,dot(ray.xz,ray.xz)));
  float x=dot(delta.xz,vec2(ray.z,-ray.x))*inv;
  float y=(delta.y-ray.y*along)*inv;
  vec2 uv=vec2(x+.25*wind.r+.23*wind.b,y+.69*wind.g+.58*wind.a);
  float flame=exp2(-dot(uv*uv,vec2(50.,14.)));
  float glow=exp2(-dot(uv*uv,vec2(25.,1.8)));
  float light=(1.72*flame+.32*glow)*wet(ray.y)*max(0.,.71+1.37*wind.b);
  light*=1.-smoothstep(.24,.34,abs(x));
  float mask=smoothstep(.0,.18,along)*shore(length(lakePoint.xz))*smoothstep(.03,.68,tide.y);
  vec3 c=mix(amber,vec3(1.,.68,.26),flame*.67)*light*power;
  gl_FragColor=vec4(seaDisplay(c)*mask,0.);
 }`;

export function createPavilionWater(back,uniforms,lamps){
 const tide=new T.Vector2(),ripple=new T.Vector4(),field=lamps??lampField(uniforms);
 const shared={theatreCues:{value:new T.Vector4(1,1,1,1)},...uniforms,dimmer:field.dimmer,
  windField:{value:windField()},tide:{value:tide},wick:field.wick,ripple:{value:ripple},breeze:{value:0}};
 const sky=uniforms.pavilionSkyMap?bakedReflectionGLSL:pavilionReflectionGLSL;
 const lake=new T.Mesh(new T.CircleGeometry(1,96).rotateX(-Math.PI/2),new T.ShaderMaterial({
  uniforms:shared,defines:uniforms.dancerMap?{PREMIERE:1}:{},vertexShader:vertex,fragmentShader:common+sky+surface
 }));
 lake.name='Mirror pool';lake.frustumCulled=false;lake.renderOrder=2;
 const box=new T.BoxGeometry(),bounds=new T.InstancedBufferGeometry();
 bounds.index=box.index;bounds.attributes=box.attributes;
 bounds.instanceCount=PAVILION_LAMPS.length;
 const reflected=new T.Mesh(bounds,new T.ShaderMaterial({
  uniforms:shared,vertexShader:reflectionVertex,fragmentShader:reflection,
  transparent:true,depthWrite:false,blending:T.CustomBlending,
  blendEquation:T.AddEquation,blendSrc:T.OneFactor,blendDst:T.OneFactor,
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
   reflected.visible=progress>.15&&(state.theatreCues?.[1]??1)>0;
   // Keep the shore lights and both pavilions. The three most distant
   // pairs recede into mist when the adaptive beam budget is reduced.
   const reduced=state.quality==='lite'||state.effects?.beams===false;
   bounds.instanceCount=reduced?12:PAVILION_LAMPS.length;
   const time=uniforms.clock.value,still=!!scene?.intro?.reducedMotion;
   tide.set(REACH*built*built,progress);
   shared.breeze.value=still?0:pavilionBreeze(time);
   const event=Math.max(0,time/3.86+.34),index=Math.floor(event),age=event-index;
   const [x,z]=drops[index%drops.length];
   const fade=T.MathUtils.smoothstep(age,0,.1)*(1-T.MathUtils.smoothstep(age,.18,.78));
   ripple.set(x,z,.052+.81*age,still||state.quality==='lite'?0:fade);
   if(!lamps)field.update(state,still);
  }
 };
}
