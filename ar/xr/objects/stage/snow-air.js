import * as T from '../../../vendor/three/build/three.module.min.js';
import {airParticles,airBeam} from './air-split.js';

export function snowAir(layers){
 const spindrift=airParticles(layers,'Spindrift',240,`
  float x=mod(seed.x*14.+t*(1.58+seed.y*1.06),14.)-7.;
  float z=seed.z*9.-5.;
  float h=.07+.31*seed.y*gust(t);
  p=vec3(x,h+.11*sin(seed.w*42.+t*1.37),z);
  float avoid=smoothstep(.31,1.27,length(p.xz-base));
  p.z-=.55*(1.-avoid);
  size=vec2(.20+.38*seed.w,.028+.068*seed.y);
  dust=vec4(.38,.55,.78,(.034+.04*abs(gesture.z))*gust(t)*avoid);
 `,`
  a*=exp2(-4.*r)*(1.-smoothstep(.56,1.,r));
 `);
 const powder=airParticles(layers,'Ice dust',24,`
  float age=uFootWake.z-seed.y*.086;
  float k=clamp(age*2.,0.,1.);
  vec2 dir=vec2(cos(seed.x*6.283),sin(seed.x*6.283));
  vec2 at=uFootWake.xy+dir*seed.w*.22*k+vec2(.056*k,0.);
  p=vec3(at.x,.012+seed.z*k*(1.-k)*.31,at.y);
  size=vec2(.004+.011*seed.w);
  dust=vec4(.58,.78,1.,uFootWake.w*step(0.,age)*(1.-k)*.53);
 `,`a*=exp2(-4.*r);`);
 const density=.0024;
 const shaft=airBeam(layers,{from:[-2.78,1.76,-15.75],to:[.87,.29,4.93],radius:1.34,
  color:[1,.54,.21],phase:.7,density});
 return state=>{
  const live=(state.zones?.wings??1)>0;
  const u=layers.uniforms;
  spindrift(state,live);
  powder(state,live&&(u.uFootWake?.value?.w??0)>.005);
  // Untimed previews keep the beam. A seek back into dawn restores it.
  const tail=1-T.MathUtils.smoothstep(state.solarAge??0,5,7.2);
  u.beamShape.value.w=density*tail;
  shaft(state,tail>0&&(state.zones?.far??1)>0&&u.theatreCues.value.x>0);
 };
}
