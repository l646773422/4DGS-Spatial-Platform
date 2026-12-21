import {zoneState} from './reconstruction.js';
import {assembleVenue} from './venue.js';
import {createPavilionSky} from './pavilion-sky.js';
import {createPavilionWater} from './pavilion-water.js';
import {createPavilionLamps,lampField} from './pavilion-lamps.js';
import {createPavilionLife} from './pavilion-life.js';

// Honed blue-grey flagstones. Joints, veins and lamp throw are measured in
// stage metres, so a moving eye only changes the specular part of the stone.
const deck=`
 vec3 surface(){
  vec2 x=p.xz;
  float r=length(x);
  float row=floor((x.y+.31)/.62);
  vec2 tile=vec2(x.x/1.24+.5*mod(row,2.)+.25,(x.y+.31)/.62);
  vec2 joint=abs(fract(tile+.5)-.5)*vec2(1.24,.62);
  float edge=min(joint.x,joint.y);
  float variation=grain(floor(tile));
  vec2 q=mat2(.79,.61,-.61,.79)*(x+variation*5.)*vec2(2.,.72);
  float cloud=stone(q*.81)*.52+stone(q*3.1)*.27+stone(q*8.6)*.14+stone(q*26.)*.07;
  float grainy=mix(.5,stone(x*87.),cellContrast(x*87.));
  float vein=cloud+.13*sin(q.y*2.1+cloud*7.)+.012*grainy;
  float ivory=bell(vein-.585,.014)+.28*bell(vein-.528,.028);
  vec3 mineral=mix(vec3(.016,.024,.033),vec3(.061,.09,.106),cloud);
  mineral*=.72+.205*grainy+.135*variation;
  mineral+=vec3(.012,.014,.015)*ivory;
  mineral*=1.-.41*line(edge,.0029)+.1*line(edge-.005,.002);
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 normal=normalize(vec3((cloud-.5)*.064,1.,(grainy-.5)*.018));
  vec3 ray=reflect(normalize(p-eye),normal);
  float sheen=pow(1.-abs(ray.y),3.);
  float sky=bell(ray.x+.103,.165)*bell(ray.y-.166,.219);
  vec3 c=mineral*vec3(.49,.59,.71)+vec3(.067,.125,.171)*sheen;
  c+=vec3(.097,.144,.181)*sky*theatreCues.w*(.51+.39*cloud);
  c*=theatreCues.z;
  // Soft reflections of the nearest pair of silk lights.
  vec2 mirrored=vec2(abs(x.x),x.y);
  vec3 toward=normalize(vec3(2.17,.94,-1.58)-vec3(mirrored.x,0.,mirrored.y));
  float lamp=bell(length(toward-vec3(abs(ray.x),ray.y,ray.z)),.154);
  float spill=bell(length(mirrored-vec2(2.17,-1.58)),.81);
  c+=vec3(.95,.428,.129)*theatreCues.y*(spill*.102+lamp*(.076+.067*grainy));
  c+=vec3(.093,.045,.013)*bell(r-2.36,.083)*theatreCues.y;
  vec2 delta=x-uContactBody.xy;
  float pool=exp(-dot(delta,delta)*2.09);
  c+=pool*(mineral*1.24+vec3(.139,.17,.194))*(1.-.28*theatreCues.z);
  c*=1.-.27*line(edge,.002);
  return groundDancer(c,x);
 }`;
const glow=`
 vec3 surface(){
  return vec3(1.,.435,.124)*theatreCues.y*(.75+.07*music.y);
 }`;

export function buildPavilion(layers,assets){
 return assembleVenue(layers,assets,{
  id:'celestial-pavilion',deck,glow,environment:.76,edge:0xffdb84,
  left:[.5,.74,1.],right:[1.,.69,.39],key:[-.34,.69,.67],strength:.87,
  coat:`
   float range=length(sitePos.xz);
   float fog=smoothstep(7.,20.,range);
   float eave=smoothstep(2.04,3.1,sitePos.y);
   vec3 face=inverseTransformDirection(normal,viewMatrix);
   vec3 bank=vec3(abs(sitePos.x),sitePos.y,sitePos.z);
   // A warm return from the two near lanterns and a repeating pool
   // underneath each corridor hook. The roof remains cool in silhouette.
   vec3 toLamp=bank-vec3(2.17,.94,-1.58);
   float pool=.29/(.27+dot(toLamp,toLamp));
   float bay=mod(sitePos.z+1.2,2.4)-1.2;
   vec3 toBay=vec3(bank.xy-vec2(4.68,1.74),bay);
   float porch=.27/(.21+dot(toBay,toBay));
   vec3 toTower=bank-vec3(4.,2.06,-7.8);
   porch+=.3/(.26+dot(toTower,toTower));
   float nearWalk=1.-smoothstep(3.,17.,range);
   float warm=pool+porch*smoothstep(.0,.72,theatreCues.y-.47*(1.-nearWalk));
   float reveal=theatreCues.z,lit=theatreCues.y;
   float rim=pow(grazing,3.);
   vec3 cool=vec3(.45,.675,1.)*(.009+.039*rim)*(.55+.45*eave);
   vec3 night=outgoingLight*vec3(.39,.45,.55)*(.78+.42*grazing*grazing);
   // Shadow along the wall and under the deep roof overhang.
   float walkway=smoothstep(3.5,4.45,bank.x)*(1.-smoothstep(.19,1.35,bank.y));
   night*=1.-walkway*(.58+.22*smoothstep(4.48,5.35,bank.x));
   night+=cool+vec3(.007,.019,.032)*eave*max(face.y,0.);
   night=mix(night,vec3(.023,.043,.074),fog*.83);
   outgoingLight=night*reveal;
   outgoingLight+=vec3(1.,.38,.101)*lit*warm*(.035+diffuseColor.rgb*.74+metalnessFactor*rim*.1)
    *(.71+.29*max(face.y,0.))*(1.-.65*eave);
   // 13 cm steps with a light cove recessed below each marble nosing.
   float stepY=mod(-sitePos.y+.014,.13);
   float apron=1.-smoothstep(2.93,3.08,range);
   float strip=exp2(-abs(stepY-.084)*26.)*apron*(1.-smoothstep(.0,.03,sitePos.y));
   outgoingLight+=vec3(.71,.254,.056)*lit*strip*(.12+.49*diffuseColor.rgb);
  `,
  windows:[
   [0,.35,[.39,0,0],0],[.12,.28,[.32,.25,0],.12],[.22,.28,[.147,.09,0],-.23],
   [.27,.47,[0,.276,0],-.031],[.55,.4,[0,.41,0],-1.17],[.52,.48,[.19,.18,0],-1.89]
  ],
  lights:[[0xc4dcff,1.5,[-3.5,4,-6]],[0xffc990,.54,[1,2,3]]],
  dress(back,u,meshes,lights){
   const sky=createPavilionSky(back,u,layers.experiments?.classicOpt);
   const field=lampField(u);
   const water=createPavilionWater(back,u,field);
   const lamps=createPavilionLamps(back,u,field);
   const life=createPavilionLife(back,u);
   return {update(state,scene,blend){
    lights[0].intensity=1.56+.06*scene.clock.mid;
    lights[1].intensity=.48+.04*scene.clock.bass;
    sky.update(zoneState(state,'far'),scene,blend);
    water.update(zoneState(state,'edge'),scene,blend);
    lamps.update(zoneState(state,'wings'),scene,blend);
    life.update(zoneState(state,'edge'),scene,blend);
   }};
  }
 });
}
