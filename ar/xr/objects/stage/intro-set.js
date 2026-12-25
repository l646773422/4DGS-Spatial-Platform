import * as T from '../../../vendor/three/build/three.module.min.js';
import {isNaturalReveal} from '../../show-timing.js';
import {prepareFont,createTitle} from './intro-title.js';
import {createBook,bookHit} from './intro-book.js';
import {createVault} from './intro-vault.js';
import {createPlaque} from './intro-plaque.js';
import {consultCard} from './intro-input.js';
import {createOpeningVariant as createAntigravityOpening} from './openings/antigravity/index.js';
import {createOpeningVariant as createCodexOpening} from './openings/codex/index.js';
import {createOpeningVariant as createCodebuddyOpening} from './openings/codebuddy/index.js';

const VARIANT_FACTORIES={
 antigravity:createAntigravityOpening,
 codex:createCodexOpening,
 codebuddy:createCodebuddyOpening
};

// The vault has its own transform. Hiding the stage during Act I must
// never hide the book, and head tracking must never move the whole set.
export async function createOpening({A,C},signal,config){
 await prepareFont(signal,config);
 signal.throwIfAborted();
 const root=new T.Group();
 A.add(root);
 const layer=make=>{
  const group=new T.Group();
  root.add(group);
  const part=make(group);
  return (shown,state)=>{
   group.visible=shown;
   if(shown)part.update(state);
  };
 };
 const plaque=layer(group=>createPlaque(group,config?.plaqueOnly,config));
 if(config?.plaqueOnly)return {update(pose,scene,blend,gain){
  const state=scene.opening;
  root.visible=!!state;
  if(!state)return;
  root.position.fromArray(pose.center);root.rotation.y=pose.yaw;
  plaque(state.plaqueAlpha>.001,{...state,gain});
 }};
 const vault=layer(createVault),book=layer(createBook),title=layer(createTitle);
 const variantLayers=new Map();
 const getVariant=key=>{
  let entry=variantLayers.get(key);
  if(!entry){
   const group=new T.Group();
   group.name='Opening variant · '+key;
   root.add(group);
   const part=VARIANT_FACTORIES[key](group,{THREE:T,createTitle,config});
   entry={group,part};
   variantLayers.set(key,entry);
  }
  return entry;
 };
 // Build the selected variant before the stage inventory is collected.
 // Its geometries, programs and textures must be released on every venue swap.
 if(VARIANT_FACTORIES[config?.variant])getVariant(config.variant);
 const geometry=new T.BufferGeometry();
 geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
 function curtain(scene,order){
  const mesh=new T.Mesh(geometry,new T.ShaderMaterial({
   transparent:true,depthTest:scene===A,depthWrite:false,
   uniforms:{opacity:{value:1},ambient:{value:1}},
   vertexShader:'void main(){gl_Position=vec4(position.xy,1.,1.);}',
   fragmentShader:'uniform float opacity,ambient;void main(){gl_FragColor=vec4(vec3(.001,.002,.006)*ambient,opacity);}'
  }));
  mesh.renderOrder=order;mesh.frustumCulled=false;scene.add(mesh);
  return (a,ambient=1)=>{
   mesh.visible=a>.001;
   mesh.material.uniforms.opacity.value=a;
   mesh.material.uniforms.ambient.value=ambient;
  };
 }
 const background=curtain(A,-1000),fade=curtain(C,-1000);
 return {
  cardInput:(op,frame,pose)=>consultCard(op,frame,pose,bookHit),
  dispose(){
   // Variants are built after the stage's resource inventory is captured.
   for(const {part} of variantLayers.values())part.dispose();
   variantLayers.clear();
  },
  update(pose,scene,blend,gain){
   const state=scene.opening;
   root.visible=!!state;
   const instant=state?.preset==='instant';
   const dark=blend==='additive'?0:state?.dark??0;
   // Only materialisation is meant to begin in the room. A half-built
   // arena must not expose the passthrough camera behind the dancer.
   const enclosed=state&&scene.stageState.target===1&&state.preset!=='stage-materialize'&&blend!=='additive';
   // Once a natural-reveal stage begins fading in (reveal > 0), its own opaque
   // horizon already covers depth=1 and ramps up from pure black via u.gain.
   // Leaving the transparent depth=1 curtain active paints black over the sky
   // while foreground geometry (depth<1) pokes through, causing a hard sky pop.
   const stageOwnsSky=enclosed&&isNaturalReveal(scene.line?.entryMode)&&(scene.stageState.reveal??0)>.001;
   // Let the unlit curtain go fully black between the plaque, prologue and
   // first spotlight. Retain the original blue backing under the lit scenes.
   const ambient=state&&isNaturalReveal(scene.line?.entryMode)?
    Math.max(state.tunnelAlpha??0,state.vaultAlpha??0,state.bookAlpha??0,state.titleAlpha??0):1;
   background(instant||stageOwnsSky?0:enclosed?1:dark,ambient);
   fade(instant?dark:0);
   if(!state)return;
   root.position.fromArray(pose.center);root.rotation.y=pose.yaw;
   const params={...state,gain};
   const variantKey=state.variant&&VARIANT_FACTORIES[state.variant]?state.variant:null;
   if(variantKey){
    vault(false,params);
    book(false,params);
    title(false,params);
    for(const [k,v] of variantLayers)if(k!==variantKey)v.group.visible=false;
    const active=getVariant(variantKey);
    const showVariant=state.standby||(state.tunnelAlpha??0)+(state.vaultAlpha??0)+(state.standbyAlpha??0)+(state.bookAlpha??0)+(state.titleAlpha??0)>.001;
    active.group.visible=showVariant;
    if(showVariant)active.part.update(params);
   }else{
    for(const v of variantLayers.values())v.group.visible=false;
    // Cull the last dim shock front before the full arena becomes visible.
    vault((state.tunnelAlpha??0)+(state.vaultAlpha??0)+(state.standbyAlpha??0)>.005||(state.burst??0)>.052,params);
    book((state.bookAlpha??0)>.001,params);
    title((state.titleAlpha??0)>.001,params);
   }
   plaque((state.plaqueAlpha??0)>.001,params);
  }
 };
}
