import * as T from '../../../vendor/three/build/three.module.min.js';
import {createGrounding} from './grounding.js';
import {reconstruction,applyWaves,zoneState} from './reconstruction.js';
import {additive} from './lens.js';
import {arenaLights} from './arena-lights.js';
import {surfaceVertex,deckFragment,wallFragment,haloFragment} from './arena-surfaces.js';

function terraces({radii,rise}){
 const profile=[new T.Vector2(0,0)];
 for(const [index,r] of radii.entries()){
  const y=-index*rise;
  profile.push(new T.Vector2(r-.025,y),new T.Vector2(r,y-.024),
   new T.Vector2(r,y-rise+.011),new T.Vector2(r-.012,y-rise));
 }
 profile.push(new T.Vector2(3.11,-radii.length*rise),new T.Vector2(3.14,-radii.length*rise-.061),
  new T.Vector2(5.75,-radii.length*rise-.061),new T.Vector2(5.75,-.92),new T.Vector2(0,-.92));
 return new T.LatheGeometry(profile,144);
}

export function buildArena({back,uniforms:u,premiere},assets){
 const {deck,wall,halo,rig}=assets.descriptor;
 const grounding=createGrounding({id:'neon-arena',left:[1,.49,.58],right:[.34,.57,1],key:[-.26,.72,.65],strength:.92});
 Object.assign(u,grounding.uniforms,{
  stageInverse:{value:new T.Matrix4()},seconds:{value:0},punch:{value:0},chorus:{value:0},signal:{value:0},hold:{value:0},
  panels:{value:wall.panels},steps:{value:new T.Vector4(...deck.radii,deck.rise)},ringSpec:{value:new T.Vector4(...halo.position,halo.radius)}
 });
 function add(name,geometry,fragmentShader,options={}){
  const material=new T.ShaderMaterial({uniforms:{...u},vertexShader:surfaceVertex,fragmentShader,
   side:T.DoubleSide,defines:premiere?{PREMIERE:1}:{},...options});
  material.forceSinglePass=true;
  const mesh=new T.Mesh(geometry,material);mesh.name=name;back.add(mesh);return mesh;
 }
 const floor=add('Black mirror terraces',terraces(deck),deckFragment);
 const cyl=new T.CylinderGeometry(wall.radius,wall.radius,wall.height,wall.panels*4,1,true,.87,2*Math.PI-1.74);
 cyl.translate(0,wall.height/2-.81,0);
 const screen=add('Curved laser matrix',cyl,wallFragment);
 const radius=halo.radius+.62;
 const ring=add('Arena heart',new T.PlaneGeometry(radius*2,radius*2),haloFragment,additive);
 ring.material.uniforms.gain={value:0};
 ring.position.fromArray(halo.position);ring.renderOrder=16;
 const lights=arenaLights(back,u,rig);
 const waves=[
  {zone:0,start:0,length:.46,apply:reconstruction(floor,u.stageInverse,[.32,0,0],0,0xff497f)},
  {zone:5,start:.26,length:.69,apply:reconstruction(screen,u.stageInverse,[0,.18,0],.14,0x9745ff)}
 ];
 return {grounding,update(state,scene){
  grounding.reset();
  const {clock,stageRoot}=scene;
  const t=clock.scoreTimeMain??clock.time;
  const still=scene.intro?.reducedMotion;
  u.stageInverse.value.fromArray(stageRoot.matrix).invert();
  u.seconds.value=still?0:t;
  const beat=(clock.time-(scene.line?.awakenAtSec??0))*(scene.line?.bpm??120)/60;
  const pulse=beat<0?0:Math.exp(-6.6*(beat-Math.floor(beat)));
  u.punch.value=(still?.16:1)*Math.max(pulse,clock.pulse??0,clock.onset??0);
  u.chorus.value=state.climax??0;u.hold.value=state.hold??0;u.signal.value=state.response??0;
  back.visible=state.reveal>.001;
  applyWaves(waves,state);
  const far=zoneState(state,'far').reveal,wings=zoneState(state,'wings').reveal;
  ring.visible=far>.015;
  ring.material.uniforms.gain.value=u.gain.value*far;
  lights(wings,state.effects?.beams!==false);
 }};
}
