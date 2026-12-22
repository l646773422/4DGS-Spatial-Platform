import {upload} from './assets.js';
import {renderMap} from './sky-bake.js';
import {lampFalloff} from './grotto-light.js';
import {carving} from './grotto-surfaces.js';
import {desert} from './grotto-air.js';

// Encode half intensity to leave headroom at the low pair of lamps.
const pavement=`
 varying vec2 st;
 uniform vec4 wick[12];
 uniform vec3 sun;
 ${lampFalloff}
 ${carving}
 void main(){
  vec2 point=(st-.5)*14.;
  float r=length(point),pool=0.;
  for(int i=0;i<12;i++){
   vec3 d=wick[i].xyz-vec3(point.x,0.,point.y);
   pool+=lampFalloff(d,vec3(0.,1.,0.),dot(d,d));
  }
  float contact=contactShadow(point,r,step(r,2.177));
  gl_FragColor=vec4(.209*pool,contact,lotusDistance(point,r),windowLight(vec3(point.x,0.,point.y),sun));
 }
`;

// Invert the slope compression in desertSky. Concentrate texels near
// the horizon and the doorway, with a guard band at both horizontal edges.
const panorama=`
 varying vec2 st;
 ${desert}
 void main(){
  vec2 q=(st-.5)/.61;
  vec2 slope=q/(1.-abs(q));
  float elevation=normalize(vec3(slope,1.)).y;
  gl_FragColor=vec4(desert(vec3(0.,1.55,0.),slope,elevation,0.),1.);
 }
`;

export async function bakeGrotto(layers,signal,sun){
 const maps={};
 await upload(layers.renderer,signal,()=>{
  maps.floorMap=renderMap(layers,'Grotto pavement',256,256,pavement,{wick:layers.uniforms.wick,sun:{value:sun}});
 });
 globalThis.premiere?.trace?.step('grotto-pavement');
 await upload(layers.renderer,signal,()=>{
  maps.desertMap=renderMap(layers,'Grotto desert',1024,256,panorama,{});
 });
 globalThis.premiere?.trace?.step('grotto-desert');
 return maps;
}
