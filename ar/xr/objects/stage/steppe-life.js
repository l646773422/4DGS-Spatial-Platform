import * as T from '../../../vendor/three/build/three.module.min.js';
import {airBeam,airParticles} from './air-split.js';

export function steppeLife(layers){
 const fluff=airParticles(layers,'Thistledown',24,`
  float x=mod(seed.x*16.+t*(.34+.23*seed.w),16.)-8.;
  float y=.37+seed.y*1.76+.29*sin(t*1.14+seed.x*62.);
  float z=seed.z*9.-5.;
  p=vec3(x,y+abs(gesture.z)*.76*seed.w,z);
  p.z+=.28*wave(p.xz,t);
  size=vec2(.007+.016*seed.w);
  dust=vec4(.92,.849,.607,.69*smoothstep(.45,1.46,abs(x)));
 `,`
  a*=exp2(-3.5*r);
 `);
 const wake=airParticles(layers,'Loess',24,`
  float phase=seed.x*6.283185;
  float age=clamp((uFootWake.z-seed.z*.15)*1.54,0.,1.);
  vec2 dir=vec2(cos(phase),sin(phase));
  p.xz=uFootWake.xy+dir*age*seed.y*.24+vec2(age*.16,0.);
  p.y=.017+seed.y*age*(1.-age)*.62;
  size=vec2(.054,.031)*(1.+age);
  dust=vec4(.64,.386,.145,(uFootWake.w+.4*gesture.w)*age*(1.-age)*.51);
 `,`a*=exp2(-3.67*r);`);
 // Grounding resets the shared float array before update and writes the
 // current strike after actor sampling. Refresh visibility before drawing.
 const {uFootWake,gesture}=layers.uniforms;
 let current;
 layers.wakeEye=()=>{
  const foot=uFootWake?.value;
  const active=(foot?.w??foot?.[3]??0)>.005||(gesture?.value.w??0)>.005;
  wake(current,active&&(current.zones?.deck??current.reveal)>.005);
 };
 const from=[-8.59,8.09,-12.27],tint=new T.Vector3(1,1,1);
 const window=airBeam(layers,{from,to:[1.06,-.85,1.51],
  phase:.59,density:0,radius:1.54,color:[1,.781,.427],tint});
 // Steppe opens by sweeping warm sunlight across the pasture and horizon
 // without a volumetric overhead spotlight shaft. Skip per-eye hull clipping.
 layers.beamEye=null;
 return state=>{
  const live=(state.zones?.far??state.reveal)>.001;
  fluff(state,live);
  current=state;
  layers.wakeEye();
  const {beamShape,beamOpacity,beamStart}=layers.uniforms;
  beamStart.value.x=from[0];
  beamOpacity.value=0;
  tint.setScalar(1);
  beamShape.value.w=0;
  window(state,false);
 };
}
