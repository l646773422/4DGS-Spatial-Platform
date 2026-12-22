import {zoneState} from './reconstruction.js';
import {assembleVenue} from './venue.js';
import {bakePavilionSky,createPavilionSky} from './pavilion-sky.js';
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
  float grainy=stone(q*3.1);
  float cloud=stone(q*.81)*.62+grainy*.32+.03;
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

export async function buildPavilion(layers,assets,signal){
 const skyMap=layers.experiments?.classicOpt?await bakePavilionSky(layers,signal):null;
 return assembleVenue(layers,assets,{
  id:'celestial-pavilion',deck,glow,environment:.76,edge:0xffdb84,
  left:[.5,.74,1.],right:[1.,.69,.39],key:[-.34,.69,.67],strength:.87,
  coat:`
   float range=length(sitePos.xz);
   float fog=smoothstep(7.,20.,range);
   float eave=smoothstep(2.04,3.1,sitePos.y);
   float up=max(dot(normal,viewMatrix[1].xyz),0.);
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
   float farWalk=smoothstep(3.,17.,range);
   float warm=pool+porch*smoothstep(.0,.72,theatreCues.y-.47*farWalk);
   float reveal=theatreCues.z,lit=theatreCues.y;
   float rim=grazing*grazing*grazing;
   vec3 cool=vec3(.45,.675,1.)*(.009+.039*rim)*(.55+.45*eave);
   // Use the authored area-light atlas and a broad highlight from the
   // two gallery lights in place of the full environment BRDF.
   vec3 fill=vec3(.13,.16,.21)*(.73+.54*up);
   #ifdef USE_AOMAP
    fill+=vec3(area.y,mix(area.y,area.x,.54),area.x)*.34;
    fill*=shade;
   #endif
   vec3 direct=vec3(0.);
   vec3 shine=vec3(0.);
   #if NUM_DIR_LIGHTS > 0
   vec3 viewDir=normalize(vViewPosition);
   for(int i=0;i<NUM_DIR_LIGHTS;i++){
    vec3 l=directionalLights[i].direction;
    float nl=max(dot(normal,l),0.);
    float h=max(dot(normal,normalize(viewDir+l)),0.);
    float h4=h*h*h*h;
    float h16=h4*h4*h4*h4;
    direct+=directionalLights[i].color*nl;
    shine+=directionalLights[i].color*nl*h16*h16;
   }
   #endif
   vec3 spec=mix(vec3(.04),diffuseColor.rgb,metalnessFactor);
   vec3 lighting=diffuseColor.rgb*(fill+direct*.318)*(1.-.67*metalnessFactor)
     +spec*(shine*1.35+fill*(.34+.48*rim));
   vec3 night=lighting*vec3(.39,.45,.55)*(.78+.42*grazing*grazing);
   // Shadow along the wall and under the deep roof overhang.
   float walkway=smoothstep(3.5,4.45,bank.x)*(1.-smoothstep(.19,1.35,bank.y));
   night*=1.-walkway*(.58+.22*smoothstep(4.48,5.35,bank.x));
   night+=cool+vec3(.007,.019,.032)*eave*up;
   night=mix(night,vec3(.023,.043,.074),fog*.83);
   outgoingLight=night*reveal;
   outgoingLight+=vec3(1.,.38,.101)*lit*warm*(.035+diffuseColor.rgb*.74+metalnessFactor*rim*.1)
    *(.71+.29*up)*(1.-.65*eave);
   // 13 cm steps with a light cove recessed below each marble nosing.
   if(range<3.12&&sitePos.y<.04){
    float stepY=mod(-sitePos.y+.014,.13);
    float apron=1.-smoothstep(2.93,3.08,range);
    float strip=exp2(-abs(stepY-.084)*26.)*apron*(1.-smoothstep(.0,.03,sitePos.y));
    outgoingLight+=vec3(.71,.254,.056)*lit*strip*(.12+.49*diffuseColor.rgb);
   }
  `,
  windows:[
   [0,.35,[.39,0,0],0],[.12,.28,[.32,.25,0],.12],[.22,.28,[.147,.09,0],-.23],
   [.27,.47,[0,.276,0],-.031],[.55,.4,[0,.41,0],-1.17],[.52,.48,[.19,.18,0],-1.89]
  ],
  lights:[[0xc4dcff,1.5,[-3.5,4,-6]],[0xffc990,.54,[1,2,3]]],
  dress(back,u,meshes,lights){
   const sky=createPavilionSky(back,u,layers.experiments?.classicOpt,skyMap);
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
