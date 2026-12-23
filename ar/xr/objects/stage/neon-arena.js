import * as T from '../../../vendor/three/build/three.module.min.js';
import {createGrounding} from './grounding.js';
import {reconstruction,applyWaves,zoneState} from './reconstruction.js';
import {additive} from './lens.js';
import {arenaLights} from './arena-lights.js';
import {arenaGrain} from './arena-grain.js';
import {velvet,arcade,solarFrame} from './arena-decor.js';
import {arenaAtmosphere} from './arena-atmosphere.js';
import {surfaceVertex,deckFragment,wallFragment,metalFragment,haloFragment} from './arena-surfaces.js';

const enclosureVertex=`
 void main(){
  gl_Position=(projectionMatrix*vec4(mat3(modelViewMatrix)*position,1.)).xyww;
 }`;
const enclosureFragment=`
 uniform float enclosureAlpha;
 void main(){
  gl_FragColor=vec4(0.,0.,0.,enclosureAlpha);
 }`;

function terraces({radii,rise}){
 const profile=[new T.Vector2(0,0)];
 for(const [index,r] of radii.entries()){
  const y=-index*rise;
  profile.push(new T.Vector2(r-.041,y),new T.Vector2(r-.008,y-.005),new T.Vector2(r,y-.014),
   new T.Vector2(r,y-.031),new T.Vector2(r-.018,y-.043),new T.Vector2(r-.018,y-rise+.025),
   new T.Vector2(r-.005,y-rise+.015),new T.Vector2(r-.005,y-rise));
 }
 profile.push(new T.Vector2(3.11,-radii.length*rise),new T.Vector2(3.14,-radii.length*rise-.061),
  new T.Vector2(5.75,-radii.length*rise-.061),new T.Vector2(5.75,-.92),new T.Vector2(0,-.92));
 // LatheGeometry winds outward when the profile starts at the bottom.
 return new T.LatheGeometry(profile.reverse(),112);
}

export function buildArena({back,uniforms:u,premiere,experiments},assets){
 const {deck,wall,halo,rig}=assets.descriptor;
 const grounding=createGrounding({id:'neon-arena',left:[1,.53,.26],right:[.46,.64,1],key:[-.31,.63,.71],strength:1.06});
 Object.assign(u,grounding.uniforms,{
  stageInverse:{value:new T.Matrix4()},seconds:{value:0},punch:{value:0},chorus:{value:0},signal:{value:0},hold:{value:0},
  grainMap:{value:arenaGrain()},steps:{value:new T.Vector4(...deck.radii,deck.rise)},
  ringSpec:{value:new T.Vector4(...halo.position,halo.radius)}
 });
 function add(name,geometry,fragmentShader,options={}){
  const material=new T.ShaderMaterial({uniforms:{...u},vertexShader:surfaceVertex,fragmentShader,
   side:T.DoubleSide,defines:premiere?{PREMIERE:1}:{},...options});
  material.forceSinglePass=true;
  const mesh=new T.Mesh(geometry,material);mesh.name=name;back.add(mesh);return mesh;
 }
 const classic=experiments?.classicOpt;
 const enclosureAlpha={value:1};
 const enclosureMat=new T.ShaderMaterial({
  uniforms:{enclosureAlpha},vertexShader:enclosureVertex,fragmentShader:enclosureFragment,
  depthWrite:false,depthFunc:T.LessEqualDepth,side:T.BackSide,
  blending:T.NoBlending,blendSrcAlpha:T.OneFactor
 });
 enclosureMat.forceSinglePass=true;
 const enclosure=new T.Mesh(new T.BoxGeometry(2,2,2),enclosureMat);
 enclosure.name='Arena enclosure';enclosure.renderOrder=4;enclosure.frustumCulled=false;
 back.add(enclosure);
 const floor=add('Walnut dance floor',terraces(deck),deckFragment);
 if(classic)floor.material.defines.CLASSIC_OPT=1;
 const screen=add('Velvet folds',velvet(wall),wallFragment);
 const {geometry,anchors,pins}=arcade(wall,rig);
 // The arcade has open seat backs and the solar rays are folded sheets.
 const theatre=add('Bronze arcade',geometry,metalFragment);
 const bezel=add('Solar frame',solarFrame(halo),metalFragment);
 // The halo falls to zero at 0.76 m. Allow for the outer chord sag.
 const annulus=new T.RingGeometry(halo.radius-.78,halo.radius+.78,64);
 const ring=add('Arena heart',annulus,haloFragment,additive);
 ring.material.uniforms.gain={value:0};
 ring.position.fromArray(halo.position);ring.position.z+=.084;ring.renderOrder=16;
 const lights=arenaLights(back,u,pins,classic);
 const air=arenaAtmosphere(back,u,anchors,classic);
 const waves=[
  {zone:0,start:0,length:.46,apply:reconstruction(floor,u.stageInverse,[.32,0,0],0,0xffba64,classic)},
  {zone:5,start:.26,length:.69,apply:reconstruction(screen,u.stageInverse,[0,.18,0],.14,0xc44631)},
  {zone:5,start:.32,length:.65,apply:reconstruction(theatre,u.stageInverse,[0,.18,0],.1,0xdb8241)},
  {zone:5,start:.46,length:.53,apply:reconstruction(bezel,u.stageInverse,[0,.23,0],.12,0xffc471)}
 ];
 return {grounding,update(state,scene){
  grounding.reset();
  const {clock,stageRoot}=scene;
  const t=clock.scoreTimeMain??clock.time;
  const still=scene.intro?.reducedMotion;
  u.stageInverse.value.fromArray(stageRoot.matrix).invert();
  u.seconds.value=still?0:t;
  const beat=(clock.time-(scene.line?.awakenAtSec??0))*(scene.line?.bpm??120)/60;
  const pulse=beat<0?0:.5+.5*Math.cos(2*Math.PI*beat);
  u.punch.value=(still?.16:1)*Math.max(pulse,clock.pulse??0,clock.onset??0);
  u.chorus.value=state.climax??0;u.hold.value=state.hold??0;u.signal.value=state.response??0;
  back.visible=state.reveal>.001;
  enclosureAlpha.value=T.MathUtils.smoothstep(state.reveal,.02,.35);
  enclosure.visible=enclosureAlpha.value>.001;
  // The far plane follows the opaque set. Blend only during the reveal,
  // keeping one compiled program and the same depth test throughout.
  enclosureMat.blending=enclosureAlpha.value<.99?T.CustomBlending:T.NoBlending;
  applyWaves(waves,state);
  const far=zoneState(state,'far').reveal,wings=zoneState(state,'wings').reveal;
  const lite=state.quality==='lite';
  for(const {geometry:g} of [theatre,bezel])g.setDrawRange(0,lite?g.userData.liteCount:g.index.count);
  ring.visible=far>.015;
  ring.material.uniforms.gain.value=u.gain.value*far;
  lights(wings,state.effects?.beams!==false);
  air(Math.min(wings,far),zoneState(state,'edge').reveal,state,still);
 }};
}
