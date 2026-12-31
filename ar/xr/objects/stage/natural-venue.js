import * as T from '../../../vendor/three/build/three.module.min.js';
import {assembleVenue} from './venue.js';
import {groundingGLSL} from './grounding.js';
import {updateAir} from './air-split.js';
import {windGLSL} from './wind-field.js';
import {displayGLSL,reliefGLSL} from './display.js';
import {noiseGLSL,noiseTile} from './noise-lut.js';
import {shadowReceiver,shadowGLSL} from './sun-shadow.js';
import {actorShadowGLSL} from './actor-shadow-glsl.js';
import {naturalLightGLSL,prepareSky,skySlice,skyViewLUT,ridgeHeights,updateRidgeSun} from './natural-light.js';

const unit=value=>({value});
const windows=[
 [0,.26,[.38,0,0],0],[.11,.5,[.05,0,0],0],
 [.24,.41,[0,.24,-.035],.04],[.3,.4,[0,.28,.03],0],
 [.37,.49,[.035,.068,0],0],[.48,.52,[0,.151,0],0]
];

const vertex=`
 #ifndef USE_TANGENT
  attribute vec4 tangent;
 #endif
 #ifndef USE_UV1
  attribute vec2 uv1;
 #endif
 uniform mat4 stageInverse;
 uniform float clock,airMotion;
 uniform vec4 gesture,uFootWake,uContactBody;
 varying vec2 tile,lightUV;
 varying vec3 p,paint,n0;
 varying vec4 tan0;
 #ifdef GROTTO_FRESCO
  attribute float lampBlack;
  varying float soot;
 #endif
`+windGLSL;
const project=`
 void main(){
  vec4 world=modelMatrix*vec4(position,1.);
  p=(stageInverse*world).xyz;
  mat3 viewToLocal=mat3(stageInverse)*transpose(mat3(viewMatrix));
  n0=normalize(viewToLocal*normalMatrix*normal);
  tan0=vec4(normalize(mat3(stageInverse*modelMatrix)*tangent.xyz),tangent.w);
  paint=color.rgb;tile=uv;lightUV=uv1;
  #ifdef GROTTO_FRESCO
   soot=lampBlack;
  #endif
  vec3 delta=bend();
  p+=delta;
  #ifdef GROTTO_VERTEX
   vLampPool=lampPools(p,n0);
  #endif
  world.xyz+=transpose(mat3(stageInverse))*delta;
  gl_Position=projectionMatrix*viewMatrix*world;
 }`;

const site=`
 uniform mat4 stageInverse,inverseProjection;
 uniform vec4 viewport,theatreCues,gesture,uFootWake;
 uniform vec3 sun;
 uniform vec2 base,skyLayer;
 uniform float clock,gain,beat,solarAge,airMotion,airLight,lightLevel;
 uniform highp sampler2D skyline,skyLUT;
`+naturalLightGLSL+windGLSL+displayGLSL+reliefGLSL+noiseGLSL;

// Three r170 generateCubeUVSize uses the packed target, including the extra roughness levels.
function probeDefines(environment){
 if(!environment)return {};
 const h=environment.image.height,maxMip=Math.log2(h)-2;
 return {ENVMAP_TYPE_CUBE_UV:'',CUBEUV_MAX_MIP:maxMip.toFixed(1),
  CUBEUV_TEXEL_HEIGHT:1/h,CUBEUV_TEXEL_WIDTH:1/(3*Math.max(2**maxMip,112))};
}

const surface=`
 #include <common>
 #include <cube_uv_reflection_fragment>
 uniform sampler2D baseMap,bumpMap,dataMap,lightMap,probe,dancerMap;
 uniform float dancerGain,horizonRange;
 varying vec2 tile,lightUV;
 varying vec3 p,paint,n0;
 varying vec4 tan0;
 vec3 bumpNormal(vec3 texel,float strength){
  vec3 n=normalize(n0),t=normalize(tan0.xyz-n*dot(n,tan0.xyz)),b=cross(n,t)*tan0.w;
  return normalize(n+strength*(t*(texel.r*2.-1.)+b*(texel.g*2.-1.)));
 }
 vec3 probeLight(vec3 ray,float rough){
  #ifdef ENVMAP_TYPE_CUBE_UV
   return textureCubeUV(probe,ray,rough).rgb;
  #else
   return vec3(0.);
  #endif
 }
 vec3 reflectionProbe(vec3 v,vec3 n,float rough){
  return min(vec3(2.),probeLight(reflect(-v,n),rough));
 }
 float normalVariance(vec3 n){
  vec3 dx=dFdx(n),dy=dFdy(n);
  return dot(dx,dx)+dot(dy,dy);
 }
 // Kaplanyan filtering broadens the squared slope, with a bounded kernel at silhouettes.
 float specularKernel(float varN){return min(.16,.5*varN);}
 float ggx(vec3 n,vec3 v,vec3 l,float a,float varN){
  vec3 h=normalize(v+l);
  float nh=max(0.,dot(n,h)),nv=max(.025,dot(n,v)),nl=max(0.,dot(n,l));
  float a2=min(1.,a*a+specularKernel(varN)),d=nh*nh*(a2-1.)+1.;
  float k=sqrt(a2)*.5;
  return min(30.,nl*a2/(12.56637*d*d*mix(nv,1.,k)*mix(nl,1.,k)));
 }
 float horizon(vec3 atlas){
  return smoothstep(-.006,.006,atan(sun.y,length(sun.xz))-atlas.b*horizonRange);
 }
 float schlick(float f0,float nv){return f0+(1.-f0)*pow(1.-clamp(nv,0.,1.),5.);}
`+groundingGLSL+shadowGLSL+actorShadowGLSL;
const output=`
 void main(){
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 c=finishSurface(normalize(eye-p),texture2D(lightMap,lightUV).rgb);
  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }`;

function atmosphere(layers,shader,defines={},maps){
 const geometry=new T.BufferGeometry();
 geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
 const sky=new T.Mesh(geometry,new T.ShaderMaterial({
  uniforms:{...layers.uniforms,...maps},defines,depthWrite:false,depthFunc:T.LessEqualDepth,
  vertexShader:`
   uniform mat4 inverseProjection,stageInverse;
   varying vec3 localRay;
   void main(){
    vec4 q=inverseProjection*vec4(position.xy,1.,1.);
    localRay=mat3(stageInverse)*transpose(mat3(viewMatrix))*q.xyz;
    gl_Position=vec4(position.xy,1.,1.).xyww;
   }`,
  fragmentShader:site+shader+`
   varying vec3 localRay;
   void main(){
    vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
    vec3 c=landscape(eye,normalize(localRay));
    gl_FragColor=vec4(displayRGB(c*gain),1.);
   }`
 }));
 sky.frustumCulled=false;sky.renderOrder=4;sky.name='Horizon';
 layers.back.add(sky);
 return sky;
}

function halfTexture(data,w,h,format){
 const texture=new T.DataTexture(data,w,h,format,T.HalfFloatType);
 texture.magFilter=texture.minFilter=T.LinearFilter;
 texture.needsUpdate=true;
 return texture;
}

function pbrSurface(mesh,u,spec,code){
 const {map,normalMap,roughnessMap,aoMap}=mesh.material;
 if(!map||!normalMap||!roughnessMap||!aoMap||!mesh.geometry.attributes.tangent)throw Error('Incomplete PBR '+mesh.name);
 return new T.ShaderMaterial({
  name:mesh.userData.finish,vertexColors:true,defines:probeDefines(u.probe.value),uniforms:{...u,
   baseMap:unit(map),bumpMap:unit(normalMap),dataMap:unit(roughnessMap),lightMap:unit(aoMap)},
  vertexShader:vertex+(spec.bend??'vec3 bend(){return vec3(0.);}')+project,
  fragmentShader:site+surface+code+spec.fragment+output,
  forceSinglePass:true,side:spec.double?T.DoubleSide:T.FrontSide
 });
}

export async function naturalVenue(layers,assets,signal,style){
 const u=layers.uniforms,key=new Float32Array(3),maps={};
 const omitted=[];
 assets.scene.traverse(o=>{
  if(!o.isMesh)return;
  maps[o.userData.finish]=o.material;
  if(style.omitMesh?.(o))omitted.push(o);
 });
 // The asset owner retains the decoded materials and geometry for disposal.
 // A detached mesh can still supply a source texture to a one-time bake.
 for(const mesh of omitted)mesh.removeFromParent();
 Object.assign(u,{
  sun:unit(key),solarAge:unit(4),lightLevel:unit(1),skyLayer:unit(new T.Vector2()),
  horizonRange:unit(style.horizonRange??.56),probe:unit(assets.environment),airPlane:unit(new T.Vector4()),airLight:unit(1),airMotion:unit(1),
  gesture:unit(new T.Vector4()),...style.textures(maps)
 });
 u.dancerMap??=unit(null);u.dancerGain??=unit(0);
 if(assets.scene.userData.rings){
  const raw=Uint8Array.from(atob(assets.scene.userData.rings),x=>x.charCodeAt(0));
  const data=new Uint16Array(raw.buffer);
  if(data.length!==8192)throw Error('Invalid skyline');
  u.skyline=unit(layers.ownTexture(halfTexture(data,2048,4,T.RedFormat)));
  u.skyline.value.wrapS=T.RepeatWrapping;
  style.profile=Float32Array.from(data,T.DataUtils.fromHalfFloat);
  if(layers.experiments.ridgeLut&&style.id==='snowfield-sunrise'){
   const heights=ridgeHeights(style.profile,T.DataUtils);
   const map=layers.ownTexture(halfTexture(heights,2048,1,T.RGBAFormat));
   map.name='Solar ridge heights';
   map.wrapS=map.wrapT=T.ClampToEdgeWrapping;
   map.generateMipmaps=false;
   u.ridgeMap=unit(map);
   u.ridgeSun=unit(new T.Vector4(0,0,0,0));
  }
 }
 if(style.skyLUT){
  const sky=style.fixedAltitude?skyViewLUT([style.fixedAltitude]):await prepareSky(signal);
  signal.throwIfAborted();
  u.skyLUT=unit(layers.ownTexture(halfTexture(Uint16Array.from(sky,T.DataUtils.toHalfFloat),128,sky.length/512,T.RGBAFormat)));
 }
 if(layers.experiments.noiseLut&&style.id!=='snowfield-sunrise'){
  u.noiseMap=unit(layers.ownTexture(noiseTile()));
 }
 // Three cannot clone render-target textures. Install shared fields in
 // the live uniform blocks once all scan and terrain variants exist.
 const bindFields=[];
 const skyMaps=style.bakeSky?await style.bakeSky(layers,signal):null;
 signal.throwIfAborted();
 const shadow=shadowReceiver(u,key);
 const material=(mesh,uniforms)=>{
  const spec=style.surfaces[mesh.userData.finish];
  const result=pbrSurface(mesh,uniforms,spec,style.common??'');
  if(u.ridgeMap)result.defines.RIDGE_LUT=1;
  if(u.noiseMap&&spec.colourNoise)result.defines.NOISE_LUT=1;
  for(const [field,flag] of Object.entries(spec.fields??{})){
   if(!skyMaps?.[field])continue;
   result.defines[flag]=1;
   bindFields.push(()=>{result.uniforms[field]=skyMaps[field];});
  }
  style.configureMaterial?.(mesh,result);
  return spec.partition?.(mesh,result)??result;
 };
 function lightRig(light,state,scene){
  light.bounce*=style.bounce;
  light.frontFill=style.fill;
  light.strength*=style.incident?.(u,style.profile,scene)??1;
 }
 const venue=assembleVenue(layers,assets,{...style,windows,key,lightRig,shadow,material,lights:[],environment:1,
  dress(back,uniforms,meshes){
   const sky=style.sky?atmosphere(layers,style.sky,style.skyDefines,skyMaps):null;
   const skyEye=style.skyEye?.(sky);
   const update=style.air(layers,meshes);
   const eye=view=>{
    skyEye?.(view);
    layers.beamEye?.(view);
    layers.wakeEye?.();
   };
   return {eye,update(state,scene){
    const age=state.solarAge??4;
    const {lift,open,sleeve,low}=state.actions??{};
    const side=u.replySide?.value||0,reply=state.response??0;
    u.gesture.value.set((lift?.weight??0)+reply,open?.progress??(reply?Math.min(1,state.age/.9):-1),
     (sleeve?.weight??reply)*(side||(sleeve?.side==='left'?-1:1)),low?.weight??0);
    u.solarAge.value=age;
    u.airMotion.value=scene.intro?.reducedMotion?.18:1;
    u.airLight.value=u.airMotion.value*(state.light??1);
    u.gain.value/=Math.max(.001,state.daylight??1);
    u.lightLevel.value=state.daylight??1;
    const altitude=style.light(u,state,scene);
    if(u.ridgeSun)updateRidgeSun(u.ridgeSun.value,key,!!u.ridgeMap.value);
    if(style.skyLUT&&!style.fixedAltitude)u.skyLayer.value.fromArray(skySlice(altitude));
    if(sky)sky.visible=(state.zones?.far??state.reveal)>.001;
    updateAir(u,scene);
    update(state,scene);
   }};
  }
 });
 for(const bind of bindFields)bind();
 venue.animationTime=style.animationTime??(clock=>clock.stageTime??clock.time);
 if(style.incident&&style.profile){
  venue.stageShadowSource={
   getOcclusion:()=>Math.max(0.24,Math.min(1,style.incident(u,style.profile)))
  };
 }
 return venue;
}
