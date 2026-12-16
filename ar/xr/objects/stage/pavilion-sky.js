import * as T from '../../../vendor/three/build/three.module.min.js';

// StageRoot local coordinates, metres, Y up. The three rings sit at
// 38/24/14 metres. A projected ray hitting a different ring has a different
// azimuth and elevation, including after reflection from the water.
const shared=`
 uniform sampler2D pavilionAtlas;
 uniform float pavilionWind;
 const vec3 pavMoon=vec3(-0.1737117,0.0814580,-0.9814219);
 float pavBell(float d){return exp2(-d*d);}
 vec3 pavNoise(vec2 p){
  // 32 repeats of a 128px-periodic wash across the atlas.
  return textureLod(pavilionAtlas,vec2(p.x/32.,p.y),0.).gba;
 }
 float pavQuiet(vec3 d){
  return 1.-.53*pavBell(length(d.xy*vec2(3.94,4.7)))*(1.-smoothstep(-.91,-.69,d.z));
 }
 vec3 pavHeavens(vec3 d){
  float horizon=pavBell(d.y*4.7);
  float quiet=pavQuiet(d);
  vec3 c=vec3(.0009,.0028,.010)+vec3(.012,.026,.058)*horizon*quiet;
  c+=vec3(.009,.024,.036)*pavBell((d.y+.05)*11.)*quiet;
  vec3 offset=d-pavMoon;
  float r=length(offset)/.0819;
  c+=vec3(.117,.066,.031)*exp2(-max(0.,r-1.)*2.5);
  c+=vec3(.077,.051,.022)*pavBell((r-1.)*9.);
  if(r<1.06){
   vec2 uv=offset.xy*6.3;
   vec3 stone=pavNoise(uv+vec2(.48,.32));
   vec3 detail=pavNoise(uv*2.4+stone.gb*.1);
   float maria=smoothstep(.36,.63,stone.r*.64+detail.r*.22+stone.g*.14);
   float relief=.70+.34*maria+.11*stone.b+.13*detail.g;
   vec3 cream=mix(vec3(1.64,.82,.36),vec3(2.34,1.4,.77),stone.r);
   cream*=relief*(1.-.14*r*r);
   cream+=vec3(1.12,.71,.37)*pavBell((r-.982)*25.);
   c=mix(c,cream,1.-smoothstep(.992,1.008,r));
  }
  return c;
 }
 vec4 pavProfile(float u,float layer){
  return textureLod(pavilionAtlas,vec2(u,(layer+.5)/128.),0.);
 }
 vec3 pavInk(float layer,float h,float summit,float shade){
  float edge=1.-exp2(-max(0.,summit-h)*16.);
  vec3 shadeFar=vec3(.009,.023,.046);
  vec3 shadeNear=vec3(.0015,.005,.013);
  vec3 ink=mix(shadeFar,shadeNear,layer*.5);
  float mist=(.54-.047*layer)*edge;
  return mix(ink*(.36+1.33*shade),vec3(.033,.071,.113),mist);
 }`;

// Water receives linear radiance. The caller owns exposure and attenuation.
export const pavilionReflectionGLSL=shared+`
 vec3 samplePavilionSky(vec3 origin,vec3 ray){
  vec3 c=pavHeavens(ray);
  if(ray.y>.34)return c;
  float lengthXZ=max(.00001,length(ray.xz));
  vec2 dir=ray.xz/lengthXZ;
  float closest=dot(dir,origin.xz);
  float b=dot(origin.xz,origin.xz)-closest*closest;
  for(int i=0;i<3;i++){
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

function atlas(){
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
    ridge[i]+=(ink[j]*(1-v)+ink[(j+1)%size]*v)*.057*(32/size)**.72;
   }
  }
  for(let i=0;i<w;i++){
   const a=(i/w-.5)*Math.PI*2;
   const wings=T.MathUtils.smoothstep(Math.abs(a),.075,.44);
   const moonGap=T.MathUtils.smoothstep(Math.abs(a+.19),.078,.214);
   // Leave a continuous channel of open water below the moon. Low
   // ridges otherwise stack like three dams through its reflected disk.
   const channel=T.MathUtils.smoothstep(Math.abs(a+.194+layer*.026),.059,.158);
   const top=.004+(.013+.011*layer)*channel+Math.max(0,ridge[i])*(.028+.88*wings*moonGap);
   pixels[4*(layer*w+i)]=255*top/.32;
  }
 }
 const map=new T.DataTexture(new Uint8Array(pixels.buffer),w,n,T.RGBAFormat);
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
  return vec4(max(vec3(0.),result+grit*mix(.00048,.00392,sdr)),pavilionFade*a);
 }`;
const skyVertex=`
 varying vec3 direction;
 void main(){
  direction=position;
  gl_Position=(projectionMatrix*vec4(mat3(modelViewMatrix)*position,1.)).xyww;
 }`;
const skyFragment=shared+output+`
 varying vec3 direction;
 void main(){
  vec3 d=normalize(direction);
  vec3 c=pavHeavens(d);
  vec2 uv=vec2(d.x-d.z*.52+pavilionWind*.002,d.y*4.8);
  vec3 clouds=pavNoise(uv);
  vec3 stroke=pavNoise(vec2(uv.x*2.,uv.y*4.+clouds.g*.17));
  float pigment=smoothstep(.42,.76,clouds.r*.72+stroke.g*.28);
  float horizon=pavBell((d.y-.08)*4.5);
  c*=.84+.22*clouds.g+.085*stroke.r;
  c=mix(c,vec3(.052,.091,.146)*pavQuiet(d),.19*pigment*horizon);
  gl_FragColor=pavDisplay(c,1.);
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
const ringFragment=shared+output+`
 varying vec2 st;
 varying vec3 ray;
 uniform float level;
 void main(){
  float u=st.x,h=st.y;
  vec3 d=normalize(ray);
  float quiet=pavQuiet(d);
  float t=pavilionWind;
  vec3 smear=pavNoise(vec2(u*8.+t*.003,h*11.+level*.27));
  vec3 fiber=pavNoise(vec2(u*26.-t*.002,h*24.+smear.g*.22));
  #ifdef MIST
   float mist=pavBell((h-.07+.036*(smear.r-.5))*22.);
   float air=smoothstep(.34,.78,.57*smear.g+.43*fiber.r);
   float wisp=pavBell((h-.114+.053*smear.g)*52.)*smear.r*fiber.g;
   vec3 c=vec3(.053,.115,.152)*quiet;
   c+=vec3(.044,.029,.018)*pavBell((d.x+.177)*9.)*max(-d.z,0.);
   gl_FragColor=pavDisplay(c,(mist*air*.54+wisp*.59)*smoothstep(-.013,.02,h));
  #else
   float summit=.32*pavProfile(u,level).r;
   float distance=summit-h;
   float aa=max(.0007,.71*fwidth(distance))+.0007*smear.g;
   float silhouette=smoothstep(-aa,aa,distance)*smoothstep(-.036,.024,h)*smoothstep(.008,.044,summit);
   float vertical=u*44.+h*1.46+.042*smear.r;
   vec3 rock=pavNoise(vec2(vertical,h*1.71));
   float facet=pavProfile(u-.00068,level).r-pavProfile(u+.00068,level).r;
   float shade=clamp(.59-2.28*facet+.81*(rock.r-.5)+.17*(rock.b-.5),0.,1.);
   vec3 c=pavInk(level,h,summit,shade);
   float ink=pavBell((distance-.006)*93.);
   c*=1.-.13*ink;
   float air=pavBell((h-.029+.027*smear.g)*24.)*(.19+.42*fiber.r);
   c=mix(c,vec3(.039,.067,.103),air);
   gl_FragColor=pavDisplay(c*quiet,silhouette);
  #endif
 }`;

export function createPavilionSky(back,uniforms){
 const group=new T.Group();
 group.name='Ink mountains';
 back.add(group);
 uniforms.pavilionAtlas={value:atlas()};
 uniforms.pavilionWind={value:0};
 const fade={value:1},skyGain={value:1};
 function add(name,geometry,vertexShader,fragmentShader,order,level=0){
  const material=new T.ShaderMaterial({
   uniforms:{...uniforms,gain:skyGain,pavilionFade:fade,level:{value:level}},
   defines:level===3?{MIST:1}:{},vertexShader,fragmentShader,
   transparent:true,depthWrite:false,side:T.DoubleSide
  });
  material.forceSinglePass=true;
  const mesh=new T.Mesh(geometry,material);
  mesh.name=name;
  mesh.renderOrder=order;
  mesh.frustumCulled=false;
  group.add(mesh);
 }
 add('Wax moon',new T.BoxGeometry(2,2,2),skyVertex,skyFragment,-998);
 for(const [i,r] of [38,24,14,10].entries()){
  add(i===3?'Cloud sea':'Ink ridge '+i,cylinder(r,i,uniforms.pavilionAtlas.value),ringVertex,ringFragment,-997+i,i);
 }
 return {update(state,scene){
  group.visible=state.reveal>.001;
  skyGain.value=Math.max(uniforms.gain.value,(state.hold??0)*.76);
  fade.value=T.MathUtils.smoothstep(state.reveal,.08,.99);
  uniforms.pavilionWind.value=scene.intro?.reducedMotion?0:scene.clock.time;
 }};
}
