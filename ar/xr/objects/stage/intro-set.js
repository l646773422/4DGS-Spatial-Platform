import * as T from '../../../vendor/three/build/three.module.min.js';
import {prepareFont,createTitle} from './intro-title.js';
import {createBook,bookHit} from './intro-book.js';
import {createVault} from './intro-vault.js';
import {consultCard} from './intro-input.js';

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
 const vault=layer(createVault),book=layer(createBook),title=layer(createTitle);
 const geometry=new T.BufferGeometry();
 geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
 function curtain(scene,order){
  const mesh=new T.Mesh(geometry,new T.ShaderMaterial({
   transparent:true,depthTest:scene===A,depthWrite:false,
   uniforms:{opacity:{value:1}},
   vertexShader:'void main(){gl_Position=vec4(position.xy,1.,1.);}',
   fragmentShader:'uniform float opacity;void main(){gl_FragColor=vec4(.001,.002,.006,opacity);}'
  }));
  mesh.renderOrder=order;mesh.frustumCulled=false;scene.add(mesh);
  return a=>{
   mesh.visible=a>.001;
   mesh.material.uniforms.opacity.value=a;
  };
 }
 const background=curtain(A,-1000),fade=curtain(C,-1000);
 return {
  cardInput:(op,frame,pose)=>consultCard(op,frame,pose,bookHit),
  update(pose,scene,blend,gain){
   const state=scene.opening;
   root.visible=!!state;
   const instant=state?.preset==='instant';
   const dark=blend==='additive'?0:state?.dark??0;
   // Only materialisation is meant to begin in the room. A half-built
   // arena must not expose the passthrough camera behind the dancer.
   const enclosed=state&&scene.stageState.target===1&&state.preset!=='stage-materialize'&&blend!=='additive';
   background(instant?0:enclosed?1:dark);
   fade(instant?dark:0);
   if(!state)return;
   root.position.fromArray(pose.center);root.rotation.y=pose.yaw;
   const params={...state,gain};
   // Cull the last dim shock front before the full arena becomes visible.
   vault(state.tunnelAlpha+state.vaultAlpha>.005||state.burst>.052,params);
   book(state.bookAlpha>.001,params);
   title(state.titleAlpha>.001,params);
  }
 };
}
