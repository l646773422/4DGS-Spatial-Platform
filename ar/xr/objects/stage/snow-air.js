import {airParticles} from './air-split.js';

export function snowAir(layers){
 const spindrift=airParticles(layers,'Spindrift',64,`
  float x=mod(seed.x*14.+t*(1.42+seed.y*.88),14.)-7.;
  float z=seed.z*9.-5.;
  float h=.08+.28*seed.y*gust(t);
  p=vec3(x,h+.09*sin(seed.w*42.+t*1.37),z);
  float avoid=smoothstep(.35,1.30,length(p.xz-base));
  p.z-=.55*(1.-avoid);
  size=vec2(.10+.14*seed.w,.014+.024*seed.y);
  dust=vec4(.54,.68,.88,(.040+.042*abs(gesture.z))*gust(t)*avoid);
 `,`
  a*=exp2(-4.5*r)*(1.-smoothstep(.54,1.,r));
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
 layers.beamEye=null;
 return state=>{
  const live=(state.zones?.wings??1)>0;
  const u=layers.uniforms;
  spindrift(state,live);
  powder(state,live&&(u.uFootWake?.value?.w??0)>.005);
 };
}
