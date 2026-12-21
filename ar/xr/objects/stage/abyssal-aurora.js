import {createTide} from './wing-accents.js';
import {zoneState} from './reconstruction.js';
import {assembleVenue} from './venue.js';
import {createAbyssSky} from './abyss-sky.js';
import {createAbyssLight} from './abyss-light.js';
import {createAbyssStones} from './abyss-stones.js';

// The under-surface is a brass star chart set into fractured volcanic glass.
// A cone reflection is evaluated from the actual eye for stereo parallax.
const deck=`
 float segment(vec2 p,vec2 a,vec2 b){
  vec2 v=b-a;
  vec2 q=p-a-v*clamp(dot(p-a,v)/dot(v,v),0.,1.);
  return length(q);
 }
 vec3 surface(){
  vec2 x=p.xz;
  float a=atan(x.x,-x.y),r=length(x);
  float cell=(hatch(a/tau*12.)-.5)*tau/12.;
  float rim=r*cos(cell);
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 ray=reflect(normalize(p-eye),vec3(0.,1.,0.));
  vec2 tex=x*vec2(1.26,5.);
  float noise=stone(tex*3.22)+.24*stone(tex*28.);
  float fres=pow(1.-abs(ray.y),3.);
  vec3 c=mix(vec3(.003,.006,.016),vec3(.012,.019,.031),.32+noise*.57);
  c+=vec3(.005,.009,.013)*bell(r,.96);
  vec3 mint=vec3(.095,.83,.61);
  vec3 arctic=vec3(.145,.44,.82);
  vec3 gilt=vec3(.61,.295,.098);
  vec2 q=x*4.14;
  vec2 shatter=vec2(stone(q*1.27),stone(q*2.-9.))-.5;
  float vein=stone(q*.6+shatter*.24);
  c+=vec3(.013,.026,.03)*bell(vein-.49,.015);
  float hit=(-7.15-p.z)/min(ray.z,-.04);
  float beam=p.x+ray.x*hit+(noise-.62)*.42;
  float curved=abs(beam)+.14*noise;
  vec3 veil=mix(mint,arctic,.38+.29*noise);
  float shaft=bell(curved,.79)*.094+bell(curved,2.74)*.031;
  c+=veil*(.051+.77*fres)*shaft*step(ray.z,-.07);
  c+=vec3(.014,.046,.061)*fres*(.72+.28*noise);
  c*=.91+.15*(stageDetail>=1.?mix(.5,grain(floor(x*550.)),cellContrast(x*550.)):.5);
  // Each of twelve sectors connects three different principal stars.
  float sector=floor(a*12./tau);
  float v=(fract(a*12./tau)-.5)*tau/12.;
  vec2 m=r*vec2(sin(v),cos(v));
  vec2 b=vec2(.213*sin(2.169*sector),1.75+.104*cos(sector*9.));
  vec2 s=vec2(-.26,1.51+.055*cos(3.*sector));
  vec2 e=vec2(.346,1.96+.064*sin(4.*sector));
  float major=length(m-b);
  float minor=min(length(m-s),length(m-e));
  float thread=min(segment(m,b,s),segment(m,b,e));
  vec3 engraving=(line(thread,.002)*.27+line(major-.036,.0025)*.76)*gilt;
  float sparkle=.46+.27*cos(clock*.8+sector)+music.z*.24;
  engraving+=vec3(.49,.78,.92)*(line(major,.013)+line(minor,.009)*.77+bell(major,.065)*.14)*sparkle;
  vec2 lattice=x*14.;
  float grit=grain(floor(lattice));
  engraving+=vec3(.13,.23,.29)*line(length(fract(lattice)-.5),.047)*step(.755,grit);
  c+=engraving*smoothstep(.82,1.5,r);
  float seam=line(hatch(a*12./tau),.0019)*step(1.13,r);
  c*=1.-.75*seam;
  c+=line(r-1.33,.003)*vec3(.054,.12,.146);
  c+=gilt*(line(rim-2.121,.003)+line(rim-2.073,.004)+line(rim-2.306,.005))*.7;
  c+=.38*fineTicks(a*288./tau,.043)*step(2.145,rim)*step(rim,2.181)*vec3(.37,.69,.8);
  float run=bell(hatch(a*3./tau-clock*.037),.094);
  c+=mix(arctic,mint,.74)*(line(rim-2.276,.007)+bell(rim-2.276,.052)*.052)*(.67+run+impact+.22*music.z);
  c+=vec3(.08,.16,.28)*bell(rim-2.34,.022);
  #ifdef PREMIERE
  float song=sin(3.*a+clock*.57+sin(7.*a-clock*.43));
  float voice=r-.86-.12*song;
  c+=shortForm.z*mint*bell(voice,.35)*.076;
  if(responseAge>=0.){
   float wake=voice+.86-responseAge*2.23;
   c+=shortForm.w*(mint*.96*bell(wake,.034)+arctic*.39*bell(wake+.19,.062));
  }
  #endif
  return groundDancer(c,x);
 }`;
const glow=`
 vec3 surface(){
  float r=length(p.xz);
  float nearField=1.-smoothstep(2.5,4.5,r);
  float farField=smoothstep(7.6,10.,r);
  float rise=.64+.18*music.y+.09*sin(clock*.75+1.4*p.y);
  float phrase=.5+.5*cos(1.07*p.y-.91*clock+p.x*.125);
  float v=mix(.26+.38*phrase,rise,farField);
  return paint*(v+.32*nearField+.32*impact+music.w*.18);
 }`;

export function buildAbyss(layers,assets){
 return assembleVenue(layers,assets,{
  id:'abyssal-aurora',deck,glow,environment:.57,edge:0x83ffe2,
  left:[.21,1.,.84],right:[.29,.45,1.],key:[-.29,.58,.76],strength:.96,
  coat:`
   float h=sitePos.y;
   float dist=length(sitePos.xz);
   float rad=length(sitePos.xz-vec2(0.,-7.15));
   float fog=1.-exp(-max(0.,dist-6.)*.042-max(0.,-h-1.8)*.115);
   float edge=grazing*grazing;
   vec3 glint=vec3(.018,.155,.133)*exp2(-rad*.27);
   outgoingLight*=.47+edge*.36;
   outgoingLight+=vec3(.0012,.002,.0045);
   outgoingLight+=glint*(.12+.84*edge)*(.98+.096*music.y);
   outgoingLight+=vec3(.012,.036,.052)*edge*edge;
   outgoingLight=mix(outgoingLight,vec3(.012,.037,.063),fog*.55);
  `,
  windows:[
   [0,.32,[.38,0,0],0],[.093,.33,[.09,-.32,0],-.15],
   [.22,.41,[.075,-.044,0],-.17],[.34,.44,[0,.119,0],.414],
   [.42,.51,[.022,.062,.007],.154],[.51,.49,[.032,.057,-.007],.012]
  ],
  lights:[[0x80ffe3,2.02,[.3,3.7,-6.8]],[0xa997ff,.68,[-3,2,3]]],
  dress(back,u,meshes,lights){
   const sky=createAbyssSky(back,u),light=createAbyssLight(back,u,layers.experiments?.classicOpt);
   const tide=u.shortForm?createTide(back,u):null;
   const monoliths=createAbyssStones(back,u,meshes);
   return {eye:light.eye,update(state,scene,blend){
    lights[0].intensity=1.96+.46*scene.clock.mid+.14*scene.clock.pulse;
    monoliths.update(state,scene,blend);
    sky.update(zoneState(state,'far'),scene,blend);
    const wings=zoneState(state,'wings');
    light.update(wings,scene,blend);
    tide?.(wings,scene);
   }};
  }
 });
}
