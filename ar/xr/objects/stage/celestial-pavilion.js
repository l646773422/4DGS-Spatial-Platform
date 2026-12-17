import {zoneState} from './reconstruction.js';
import {assembleVenue} from './venue.js';
import {createPavilionSky} from './pavilion-sky.js';
import {createPavilionWater} from './pavilion-water.js';
import {createPavilionLamps} from './pavilion-lamps.js';
import {createPavilionLife} from './pavilion-life.js';

// Ink in the stone runs under the mother-of-pearl, with hairline gold on
// the lobes of the outer flower. No scrolling texture under the feet.
const deck=`
 vec3 surface(){
  vec2 x=p.xz;
  float r=length(x),a=atan(x.x,-x.y);
  vec2 q=mat2(.71,.70,-.70,.71)*x*vec2(2.2,.47);
  float wash=stone(q)*.64+stone(q*3.75)*.27+stone(q*14.)*.09;
  float vein=sin(q.x*.8+wash*7.)*.16+wash;
  vec3 c=mix(vec3(.009,.041,.048),vec3(.064,.151,.154),wash);
  c+=bell(vein-.65,.032)*vec3(.018,.032,.028);
  c+=vec3(.018,.028,.031)*stone(x*13.);
  c*=.78+.12*stone(x*83.);
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 ray=reflect(normalize(p-eye),vec3(0.,1.,0.));
  float sheen=pow(1.-abs(ray.y),3.);
  c+=vec3(.17,.255,.277)*sheen;
  c+=vec3(.037,.049,.051)*exp2(-1.45*r*r);
  c+=vec3(.15,.13,.094)*bell(length(ray-vec3(-.205,.133,-.969)),.33);
  vec3 gilt=vec3(.61,.374,.126)*(.77+.28*sin(3.*a-.6)+.18*music.y);
  c*=.33+.19*bell(r,1.24);
  c+=vec3(.004,.022,.017)*bell(r-2.08,.5);
  float outer=hatch(16.*a/tau)*2.;
  float blossom=1.88+.205*cos(outer*3.14159)+.033*cos(outer*6.28318);
  float curl=cos(outer*6.2831853);
  float mask=smoothstep(1.38,1.65,r);
  float inlay=line(r-2.32,.011)+line(r-2.274,.003)+line(r-2.366,.004);
  inlay+=mask*(line(r-blossom,.004)+line(r-blossom+.047,.002));
  inlay+=line(r-1.53,.004)+line(r-1.56,.002);
  inlay+=line(abs(r-2.18)-.059+outer*.32,.004)*step(outer,.185);
  inlay+=line(length(vec2(outer*.48,r-1.83))-.078,.005);
  float pad=length(vec2(outer*.52,r-1.83));
  inlay+=line(pad-.055,.002)+line(pad-.025,.006);
  inlay+=mask*.45*line(r-1.96-.16*curl,.002);
  float petal=1.03+.197*cos(8.*a)+.038*cos(16.*a);
  c+=vec3(.022,.041,.034)*line(r-petal,.007);
  c+=vec3(.009,.018,.014)*line(r-petal*.89,.003);
  c+=inlay*gilt*.61;
  c+=vec3(.045,.072,.072)*line(r-1.33,.004)*step(.12,hatch(32.*a/tau));
  c*=1.-.34*line(r-2.352,.007);
  float arc=bell(hatch(2.*a/tau-.016*clock),.066);
  c+=vec3(.98,.52,.14)*(.17+.54*arc+impact)*line(r-2.303,.006);
  #ifdef PREMIERE
  if(uFootWake.w>0.){
   float crest=length(x-uFootWake.xy)-uFootWake.z*3.12;
   c+=gilt*uFootWake.w*(.37*bell(crest,.021)+.14*bell(crest+.12,.016))*exp(-uFootWake.z);
  }
  float pulseWave=length(x-vec2(1.8*replySide,-.82))-2.33*responseAge;
  float revealRing=r-2.9*max(0.,clock-downbeat);
  float beam=exp(-3.2*dot(x-uContactBody.xy,x-uContactBody.xy));
  c+=vec3(.24,.52,.63)*beam*(.32+.34*shortForm.y+.91*floorLight);
  c+=vec3(.036,.019,.007)*shortForm.z;
  if(responseAge>=0.)c+=shortForm.w*gilt*(.96*bell(pulseWave,.022)+.25*bell(pulseWave+.14,.037));
  if(clock>=downbeat)c+=shortForm.w*gilt*1.16*bell(revealRing,.05);
  #endif
  return groundDancer(c,x);
 }`;
const glow=`
 vec3 surface(){
  float angle=atan(p.x,p.z);
  float e=.39+.18*cos(4.*angle+.27*clock)+.13*music.y+.24*music.w;
  return paint*e*(p.y>.7?.81:1.15)*(1.+impact*.48);
 }`;

export function buildPavilion(layers,assets){
 return assembleVenue(layers,assets,{
  id:'celestial-pavilion',deck,glow,environment:.83,edge:0xffdb84,
  left:[.42,.8,1.],right:[1.,.62,.25],key:[-.34,.69,-.67],strength:.79,
  coat:`
   float range=length(sitePos.xz);
   float fog=smoothstep(6.,17.,range);
   float sun=smoothstep(.2,1.4,sitePos.y);
   outgoingLight*=.51+.22*grazing*grazing;
   ${layers.premiere?`
   // A concealed amber strip under the jade lip catches the chased relief.
   float apron=(1.-smoothstep(.01,.21,sitePos.y))*(1.-smoothstep(2.78,3.1,range));
   vec3 face=inverseTransformDirection(normal,viewMatrix);
   float glint=pow(clamp(dot(face,normalize(vec3(.46,.28,.84))),0.,1.),15.);
   outgoingLight+=apron*(diffuseColor.rgb*vec3(.29,.237,.16)*(.57+.65*glint)
                         +vec3(.31,.149,.046)*glint*metalnessFactor);
   `:''}
   outgoingLight+=vec3(.002,.004,.006);
   outgoingLight+=vec3(.038,.061,.078)*pow(grazing,4.)*(1.-sun*.72);
   outgoingLight=mix(outgoingLight,vec3(.018,.032,.05),fog*.73);
  `,
  windows:[
   [0,.35,[.39,0,0],0],[.12,.28,[.32,.25,0],.12],[.22,.28,[.147,.09,0],-.23],
   [.27,.47,[0,.276,0],-.031],[.55,.4,[0,.41,0],-1.17],[.52,.48,[.19,.18,0],-1.89]
  ],
  lights:[[0xb9e6ff,1.1,[-3.5,4,-6]],[0xffcc88,.68,[1,2,3]]],
  dress(back,u,meshes,lights){
   const sky=createPavilionSky(back,u);
   const water=createPavilionWater(back,u);
   const lamps=createPavilionLamps(back,u);
   const life=createPavilionLife(back,u);
   return {update(state,scene,blend){
    lights[0].intensity=1.13+.16*scene.clock.mid;
    lights[1].intensity=.58+.18*scene.clock.bass;
    sky.update(zoneState(state,'far'),scene,blend);
    water.update(zoneState(state,'edge'),scene,blend);
    lamps.update(zoneState(state,'wings'),scene,blend);
    life.update(zoneState(state,'edge'),scene,blend);
   }};
  }
 });
}
