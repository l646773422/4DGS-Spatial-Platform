import {airParticles,airBeam} from './air-split.js';

export function snowAir(layers){
 const spindrift=airParticles(layers,'Spindrift',240,`
  float x=mod(seed.x*14.+t*(1.58+seed.y*1.06),14.)-7.;
  float z=seed.z*9.-5.;
  float h=.07+.31*seed.y*gust(t);
  p=vec3(x,h+.11*sin(seed.w*42.+t*1.37),z);
  float avoid=smoothstep(.31,1.27,length(p.xz-base));
  p.z-=.55*(1.-avoid);
  size=vec2(.36+.78*seed.w,.041+.126*seed.y);
  dust=vec4(.38,.55,.78,(.034+.04*abs(gesture.z))*gust(t)*avoid);
 `,`
  a*=exp2(-4.*r)*(1.-smoothstep(.56,1.,r));
 `);
 const diamonds=airParticles(layers,'Diamond dust',320,`
  float z=seed.z*9.-5.65;
  float phase=seed.y*123.+seed.w*19.;
  float x=mod(8.*seed.x+.166*t,8.)-4.;
  p=vec3(x,.32+2.17*seed.y,z);
  p.xz+=.066*vec2(sin(t+phase),cos(phase-t*.64));
  p.y+=.094*sin(phase+.64*t)+.68*gesture.x*seed.w;
  size=vec2(.002+.003*seed.w);
  float light=1.-smoothstep(.85,1.65+theatreCues.z*2.,abs(x-.176*z));
  float flash=pow(max(0.,sin(phase+t*(1.7+seed.x))),27.);
  float safe=smoothstep(.31,.78,abs(p.x-base.x))+.14;
  dust=vec4(1.,.87,.64,light*safe*(.21+flash*1.41+gesture.x)*theatreCues.x);
 `,`
  a*=exp2(-3.2*r);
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
 const shaft=airBeam(layers,{from:[-2.78,1.76,-15.75],to:[.87,.29,4.93],radius:1.34,
  color:[1,.54,.21],phase:.7,density:.0024});
 return state=>{
  const enabled=state.effects?.particles!==false&&(state.zones?.wings??1)>0;
  spindrift(enabled);diamonds(enabled);powder(enabled);
  shaft(state.effects?.beams!==false&&(state.zones?.far??1)>0&&layers.uniforms.theatreCues.value.x>0);
 };
}
