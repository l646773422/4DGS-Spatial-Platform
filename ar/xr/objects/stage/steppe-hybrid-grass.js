import * as T from '../../../vendor/three/build/three.module.min.js';
import {displayGLSL} from './display.js';
import {groundingGLSL} from './grounding.js';
import {lensGLSL} from './lens.js';
import {naturalLightGLSL} from './natural-light.js';
import {shadowGLSL} from './sun-shadow.js';
import {alpsBackdropGLSL} from './steppe-sky.js';
import {fieldHeight} from './steppe-grass.js';
import {weather} from './steppe-weather.js';
import {windGLSL} from './wind-field.js';

const BLADE_COUNT=15500;

function mulberry32(seed){
 let a=seed>>>0;
 return ()=>{
  a=(a+0x6d2b79f5)>>>0;
  let t=Math.imul(a^(a>>>15),1|a);
  t=(t+Math.imul(t^(t>>>7),61|t))^t;
  return ((t^(t>>>14))>>>0)/4294967296;
 };
}

// 3-segment tapered 3D blade: 7 vertices, 5 triangles per instance (~77.5k tris total).
function createBladeGeometry(){
 const positions=new Float32Array([
  -.50,0.00, 0.000,   .50,0.00, 0.000,
  -.40,0.34, 0.016,   .40,0.34, 0.016,
  -.22,0.68, 0.052,   .22,0.68, 0.052,
   .00,1.00, 0.115
 ]);
 const normals=new Float32Array([
  -.24,.20,.95,   .24,.20,.95,
  -.22,.30,.93,   .22,.30,.93,
  -.16,.46,.87,   .16,.46,.87,
   .00,.64,.77
 ]);
 const uvs=new Float32Array([
  0,0,   1,0,
  0,.34, 1,.34,
  0,.68, 1,.68,
  .5,1
 ]);
 const indices=new Uint16Array([
  0,1,2, 1,3,2,
  2,3,4, 3,5,4,
  4,5,6
 ]);
 const geometry=new T.BufferGeometry();
 geometry.setAttribute('position',new T.BufferAttribute(positions,3));
 geometry.setAttribute('normal',new T.BufferAttribute(normals,3));
 geometry.setAttribute('uv',new T.BufferAttribute(uvs,2));
 geometry.setIndex(new T.BufferAttribute(indices,1));
 return geometry;
}

const vertexShader=`
 attribute vec4 aGrass;
 uniform mat4 stageInverse;
 uniform vec3 sun;
 uniform float clock,airMotion,lightLevel;
 uniform vec4 gesture,theatreCues,uContactBody;
 uniform vec3 uContactLeft,uContactRight;
 varying vec3 vWorldPos,vNormal;
 varying vec2 vUv;
 varying vec4 vStyle;
 varying float vWindow,vWind;
`+naturalLightGLSL+windGLSL+weather+`
 float windRing(vec2 xz){
  float d=(length(xz-uContactBody.xy)-gesture.x*4.7)*1.4;
  return gesture.x*exp2(-d*d);
 }
 vec2 partAround(vec2 xz,vec2 center,float radius,float strength){
  vec2 delta=xz-center;
  float dist=length(delta);
  if(dist>=radius||dist<1e-4)return vec2(0.);
  float push=(1.-dist/radius);
  return (delta/dist)*push*push*strength;
 }
 void main(){
  vUv=uv;
  vStyle=aGrass;
  float tip=uv.y;
  float bendWeight=tip*tip;
  vec3 basePos=(instanceMatrix*vec4(0.,0.,0.,1.)).xyz;
  float sway=wave(basePos.xz,clock)+.82*windRing(basePos.xz);
  float flutter=sin(clock*2.85+aGrass.w*6.2831853+basePos.x*2.1)*.18;
  vWind=sway;
  vWindow=groundWindow(basePos);

  vec3 localPos=position;
  localPos.z+=aGrass.x*bendWeight*.44;
  vec3 stagePos=(instanceMatrix*vec4(localPos,1.)).xyz;
  float bladeH=length(instanceMatrix[1].xyz);

  // Travelling alpine wind gusts bow the upper blades while keeping arc length natural.
  vec2 windDir=vec2(.86,.5);
  vec2 perpDir=vec2(-.5,.86);
  vec2 windOffset=(windDir*(.18+.42*sway)+perpDir*flutter)*bladeH*bendWeight*airMotion;

  // Part 3D grass gently around the dancer's boots and lower body.
  vec2 push=vec2(0.);
  if(uContactBody.w>.01){
   push+=partAround(basePos.xz,uContactBody.xy,.36,.13*uContactBody.w);
   if(uContactLeft.z>.05)push+=partAround(basePos.xz,uContactLeft.xy,.34,.18*uContactLeft.z);
   if(uContactRight.z>.05)push+=partAround(basePos.xz,uContactRight.xy,.34,.18*uContactRight.z);
  }
  vec2 totalXZ=windOffset+push*tip;
  float dispLen=length(totalXZ);
  stagePos.xz+=totalXZ;
  stagePos.y-=min(bladeH*.42,dispLen*.34*tip);

  vWorldPos=stagePos;
  vec3 localN=normalize(mat3(instanceMatrix)*normal);
  vNormal=normalize(localN+vec3(totalXZ.x*1.2,0.,totalXZ.y*1.2));
  vec4 worldPos=modelMatrix*vec4(stagePos,1.);
  gl_Position=projectionMatrix*viewMatrix*worldPos;
 }
`;

const fragmentShader=`
 uniform mat4 stageInverse;
 uniform vec3 sun;
 uniform float clock,gain,airMotion,lightLevel;
 uniform vec4 theatreCues,gesture;
 varying vec3 vWorldPos,vNormal;
 varying vec2 vUv;
 varying vec4 vStyle;
 varying float vWindow,vWind;
`+lensGLSL+displayGLSL+naturalLightGLSL+weather+groundingGLSL+shadowGLSL+alpsBackdropGLSL+`
 void main(){
  if(insideLens())discard;
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 toEye=eye-vWorldPos;
  float dist=length(toEye);
  vec3 v=toEye/max(dist,1e-4);
  vec3 n=normalize(gl_FrontFacing?vNormal:-vNormal);

  float tip=vUv.y;
  float hue=vStyle.y;
  float warm=vStyle.z;
  float r=length(vWorldPos.xz);

  // Natural sunlit alpine meadow palette colour-matched to the 20K alps-peak pasture.
  // Soften root darkening with distance so mid-field blades melt without dark speckles.
  vec3 rootCol=mix(vec3(.048,.084,.022),vec3(.086,.132,.038),smoothstep(2.2,8.0,r));
  vec3 midCol=mix(vec3(.084,.138,.036),vec3(.126,.168,.049),hue);
  vec3 tipCol=mix(vec3(.172,.218,.063),vec3(.262,.266,.094),warm);
  vec3 albedo=mix(rootCol,midCol,smoothstep(0.,.42,tip));
  albedo=mix(albedo,tipCol,smoothstep(.38,1.,tip));
  albedo*=.93+.14*sin(vUv.x*3.14159265);

  float dancerShadow=actorShade(vWorldPos,sun,4.6);
  float direct=vWindow*(1.-.85*dancerShadow);
  float ndl=max(0.,dot(n,sun));
  float wrapLight=.34+.66*ndl;
  vec3 sky=steppeDiffuse()*(.52+.48*tip);
  vec3 sunlit=vec3(1.,.92,.77)*direct*(.24+1.34*wrapLight);

  // Golden backlit subsurface translucency through sunlit alpine grass tips.
  float backLight=pow(max(0.,dot(-v,sun)),3.);
  vec3 translucency=vec3(.38,.46,.10)*backLight*direct*(.25+.75*tip)*.66;

  // Delicate specular glint along curved upper blades.
  vec3 h=normalize(v+sun);
  float spec=pow(max(0.,dot(n,h)),28.)*direct*smoothstep(.35,.95,tip)*.065;

  float baseAO=mix(.58,.90,smoothstep(2.0,7.8,r));
  float rootAO=mix(baseAO,1.,smoothstep(0.,.46,tip));
  vec3 c=(albedo*(sky+sunlit)+translucency)*rootAO+vec3(1.,.96,.84)*spec;
  c*=.95+.07*vWind*airMotion;

  vec3 grounded=groundDancer(c,vWorldPos.xz);
  c=mix(grounded,c,smoothstep(.15,.85,tip)*.55);

  // Melt outer blades smoothly into the photographic valley meadow.
  float edgeFade=smoothstep(4.6,10.6,r);
  if(edgeFade>.001){
   vec3 distant=alpsLit(-v,.1);
   c=mix(c,distant,edgeFade*.88);
  }
  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }
`;

export function createHybridGrass(layers){
 const geometry=createBladeGeometry();
 const grassAttr=new Float32Array(BLADE_COUNT*4);
 const material=new T.ShaderMaterial({
  name:'HybridAlpineGrass',
  uniforms:{...layers.uniforms},
  vertexShader,
  fragmentShader,
  side:T.DoubleSide,
  depthWrite:true,
  depthTest:true
 });
 const mesh=new T.InstancedMesh(geometry,material,BLADE_COUNT);
 mesh.name='HybridAlpineGrass';
 mesh.frustumCulled=false;

 const rand=mulberry32(20260719);
 const dummy=new T.Object3D();

 // Three radial bands: dense fine underfoot framing (0.20..1.4 m), lush
 // foreground meadow (1.35..5.6 m), and soft transition sea (5.4..10.8 m).
 const bands=[
  {count:3000,rMin:.20,rMax:1.40,power:1.05,hMin:.11,hMax:.20,wMin:.009,wMax:.015,tuftSpread:.08},
  {count:8000,rMin:1.30,rMax:5.60,power:1.12,hMin:.14,hMax:.25,wMin:.010,wMax:.018,tuftSpread:.13},
  {count:4500,rMin:5.40,rMax:10.80,power:1.05,hMin:.12,hMax:.21,wMin:.016,wMax:.028,tuftSpread:.22}
 ];

 let idx=0;
 for(const band of bands){
  let placed=0;
  while(placed<band.count&&idx<BLADE_COUNT){
   const isTuft=rand()<.76;
   const clusterSize=isTuft?Math.min(band.count-placed,3+Math.floor(rand()*4)):1;
   const centerAngle=rand()*Math.PI*2;
   const centerR=band.rMin+(band.rMax-band.rMin)*Math.pow(rand(),band.power);
   const cx=Math.sin(centerAngle)*centerR;
   const cz=-Math.cos(centerAngle)*centerR;
   const tuftHue=rand();
   const tuftWarm=rand()<.26?(.55+.45*rand()):(rand()*.38);

   for(let j=0;j<clusterSize&&idx<BLADE_COUNT;j++){
    const jitterA=rand()*Math.PI*2;
    const jitterR=isTuft?rand()*band.tuftSpread:0;
    const x=cx+Math.cos(jitterA)*jitterR;
    const z=cz+Math.sin(jitterA)*jitterR;
    const r=Math.hypot(x,z);
    if(r<.18||r>11.0)continue;

    // Slight taper in the narrow front sightline so the dancer's boots nestle
    // into crisp 3D blades without being obscured.
    const frontLane=z>.30&&z<2.35&&Math.abs(x)<.52?1:0;
    let h=band.hMin+(band.hMax-band.hMin)*rand();
    if(band.rMin>1.0&&rand()<.07)h*=1.32;
    if(frontLane)h*=.80;
    const innerSoft=r<.60?(.74+.26*(r-.18)/.42):1;
    const outerSoft=r>7.8?Math.max(.42,1-(r-7.8)/5.2):1;
    h*=innerSoft*outerSoft;

    const w=band.wMin+(band.wMax-band.wMin)*rand();
    const y=fieldHeight(x,z)-.015;
    const yaw=rand()*Math.PI*2;

    dummy.position.set(x,y,z);
    dummy.rotation.set(0,yaw,0);
    dummy.scale.set(w,h,h);
    dummy.updateMatrix();
    mesh.setMatrixAt(idx,dummy.matrix);

    const lean=.38+.88*rand();
    const hue=Math.max(0,Math.min(1,tuftHue+(rand()-.5)*.22));
    const warm=Math.max(0,Math.min(1,tuftWarm+(rand()-.5)*.18));
    const phase=rand();
    grassAttr[idx*4]=lean;
    grassAttr[idx*4+1]=hue;
    grassAttr[idx*4+2]=warm;
    grassAttr[idx*4+3]=phase;
    idx++;
    placed++;
   }
  }
 }
 mesh.count=idx;
 mesh.instanceMatrix.needsUpdate=true;
 geometry.setAttribute('aGrass',new T.InstancedBufferAttribute(grassAttr,4));

 layers.back.add(mesh);
 return state=>{
  mesh.visible=(state.zones?.edge??state.reveal)>.001;
 };
}
