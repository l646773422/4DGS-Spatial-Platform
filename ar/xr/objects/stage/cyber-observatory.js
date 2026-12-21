import {zoneState} from './reconstruction.js';
import {assembleVenue} from './venue.js';
import {createObservatorySky} from './observatory-sky.js';
import {createObservatoryLift} from './observatory-lift.js';
import {createInstruments} from './wing-accents.js';
import {createObservatoryRings} from './observatory-rings.js';

// The chapter ring is engraved in degrees. Small numerals are made from
// seven rounded, joined strokes in the same space as the brass graduation.
const deck=`
 uniform vec4 uRitual;
 float number(vec2 q,int digit){
  const int masks[10]=int[10](63,6,91,79,102,109,125,7,127,111);
  int bits=masks[clamp(digit,0,9)];
  float x=abs(q.x);
  float horiz=max(0.,x-.27);
  float x0=length(vec2(horiz,q.y-.58));
  float x1=length(vec2(horiz,q.y));
  float x2=length(vec2(horiz,q.y+.58));
  float d=2.;
  if((bits&1)!=0)d=min(d,x0);
  if((bits&64)!=0)d=min(d,x1);
  if((bits&8)!=0)d=min(d,x2);
  float y=max(0.,abs(abs(q.y)-.29)-.24);
  if((bits&(q.y<0.?4:2))!=0)d=min(d,length(vec2(q.x-.31,y)));
  if((bits&(q.y<0.?16:32))!=0)d=min(d,length(vec2(q.x+.31,y)));
  return d;
 }
 float label24(vec2 q,int index){
  int place=clamp(int(floor(q.x+.5)),-1,1);
  int n=15*index/(place==0?10:place==1?1:100);
  return number(vec2(q.x-float(place),q.y),n%10);
 }
 vec2 turn(vec2 x,float a){
  float s=sin(a),c=cos(a);
  return mat2(c,s,-s,c)*x;
 }
 // Perspective through a shallow crystal onto a fixed celestial map. The
 // refracted path is bounded, even when the two eyes graze the edge.
 vec3 surface(){
  vec2 x=p.xz;
  float r=length(x),a=atan(x.x,-x.y)/tau;
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 ray=normalize(p-eye);
  vec2 q=x+ray.xz*.045;
  float fres=pow(1.-abs(ray.y),3.);
  float dist=length(q);
  vec2 chart=turn(q,clock*.013);
  vec2 uv=chart*7.94;
  vec2 cell=floor(uv);
  float spark=grain(cell);
  vec2 origin=vec2(grain(cell+5.5),grain(cell-4.3))*.63+.185;
  float core=length(fract(uv)-origin)/7.94;
  float stars=line(core,.0027+.006*pow(spark,16.));
  float haze=stone(q*vec2(2.74,5.93));
  float milky=bell(q.y+.54*q.x-.32+haze*.42,.44);
  vec3 bronze=vec3(.96,.436,.139);
  vec3 chalk=vec3(.525,.818,1.);
  vec3 blue=vec3(.049,.374,.684);
  vec3 base=vec3(.009,.017,.029)+vec3(.006,.021,.044)*milky*(.41+.59*haze);
  base+=stars*mix(chalk,bronze,step(.943,spark))*(.05+.45*pow(spark,3.));
  base+=.09*bell(core,.022)*step(.943,spark)*blue;
  vec2 globe=chart+vec2(-.127,.381);
  float grid=length(globe);
  float axis=atan(globe.x,globe.y)/tau;
  float meridian=line(hatch(axis*18.)*grid,.004);
  float latitude=line(hatch(atan(grid*.9)*7.7),.006);
  base+=vec3(.021,.065,.098)*max(meridian,latitude);
  #ifdef CLASSIC_OPT
  vec2 axes[3];
  vec3 offsets,strokes;
  #endif
  for(int j=0;j<3;j++){
   float i=float(j);
   vec2 ellipse=turn(chart,.89*i+.35)+vec2(.177*i,-.134);
   ellipse.x*=1.35+.29*i;
   float orbit=length(ellipse)-1.13-.375*i;
   // Evaluate all three widths on complete quads before the enamel
   // test. A per-iteration branch also perturbs tiny highlights on ANGLE.
   float stroke=line(orbit,.0025);
   #ifdef CLASSIC_OPT
   axes[j]=ellipse;offsets[j]=orbit;strokes[j]=stroke;
  }
  if(r<1.878)for(int j=0;j<3;j++){
   float i=float(j);
   vec2 ellipse=axes[j];
   float orbit=offsets[j],stroke=strokes[j];
   #endif
   float path=atan(ellipse.x,-ellipse.y)/tau;
   float tail=fract(.15*i+(clock+uRitual.x)*(.031-.005*i)-path);
   float head=min(tail,1.-tail);
   vec3 tint=mix(blue,bronze,.237*i*i);
   base+=stroke*tint*(.115+.45*exp(-tail*29.));
   base+=tint*bell(orbit,.017)*bell(head,.0022)*(.86+.21*music.y);
  }
  // The static scale sits above the moving orrery, independent of the eye.
  float d=fract(a*24.+.5)-.5;
  int idx=int(mod(floor(a*24.+.5),24.));
  vec2 local=vec2(-r*d*tau/24.,2.079-r);
  float numeral=label24(local/.062,idx);
  float label=line(numeral,.044)*step(abs(local.x),.098);
  float major=line(hatch(a*24.),.012)*smoothstep(2.171,2.18,r);
  float minor=line(hatch(a*120.),.033)*smoothstep(2.205,2.213,r);
  float fine=fineTicks(a*720.,.113)*smoothstep(2.25,2.252,r);
  float dial=max(major,max(minor*.63,fine*.71))*step(r,2.29);
  vec3 enamel=vec3(.016,.028,.045)*(.86+.14*(stageDetail>0.?bandSin(r*653.):0.));
  vec3 c=mix(base,enamel,smoothstep(1.862,1.878,r));
  c+=chalk*(.5*label+.094*line(r-2.17,.002));
  c+=bronze*(dial+.67*line(r-2.29,.004)+.5*line(r-1.983,.005));
  c+=.76*chalk*line(r-1.88,.003);
  c+=.43*blue*fineTicks(a*240.,.09)*step(1.91,r)*step(r,1.944);
  float clockHand=hatch(a+clock/60.);
  float head=bell(clockHand,.003);
  float sweep=exp(-fract(a+clock/60.)*52.);
  c+=bronze*((.52+beat+impact)*line(r-2.314,.009)+.23*bell(r-2.314,.04))*(.48+.72*music.x+2.*sweep);
  c+=vec3(1.,.274,.045)*head*smoothstep(1.665,1.94,r);
  c+=vec3(.071,.111,.152)*fres*(.48+.18*stone(x*6.)+.27*bell(ray.x+.36,.22));
  c*=.944+.114*(stageDetail>=1.?mix(.5,grain(floor(x*528.)),cellContrast(x*528.)):.5);
  #ifdef PREMIERE
  float sector=hatch(a*12.-clock*.5);
  c+=shortForm.z*vec3(.42,.176,.047)*bell(sector,.073)*smoothstep(.92,1.85,r);
  if(responseAge>=0.&&responseAge<1.65){
   float sweep=hatch(a-responseAge*.55);
   c+=shortForm.w*vec3(.76,.35,.118)*bell(sweep,.016)*smoothstep(.14,1.1,r)*(1.-responseAge*.6);
  }
  #endif
  return groundDancer(c,x);
 }`;
const glow=`
 vec3 surface(){
  float a=atan(p.x,-p.z);
  float farZone=smoothstep(5.03,6.1,length(p-vec3(0.,1.12,0.)));
  float dial=.79+.21*cos(3.*a+clock*.87);
  float contact=pow(.5+.5*cos(a+clock*.84),21.);
  float spin=.57+.136*cos(1.7*p.y-.31*clock)+.29*contact;
  return paint*(mix(dial,spin,farZone)+.27*music.x+.19*music.z+.27*impact);
 }`;

export function buildObservatory(layers,assets){
 return assembleVenue(layers,assets,{
  id:'cyber-observatory',deck,glow,environment:.669,edge:0xffb161,
  deckDefines:layers.experiments?.classicOpt?{CLASSIC_OPT:1}:null,
  left:[1.,.51,.162],right:[.224,.684,1.],key:[-.58,.41,.7],strength:.96,
  coat:`
   float edge=grazing*grazing;
   float dist=length(sitePos-vec3(0.,1.12,0.));
   vec3 fill=mix(vec3(.019,.037,.079),vec3(.088,.027,.01),1.-smoothstep(-4.,1.,sitePos.x));
   outgoingLight*=.69+edge*.248;
   outgoingLight+=fill*(.029+.41*edge+.14*edge*music.y);
   outgoingLight=mix(outgoingLight,vec3(.01,.021,.042),.127*smoothstep(6.,11.,dist));
  `,
  windows:[
   [0,.32,[.394,0,0],0],[.104,.39,[.117,-.454,0],-.04],
   [.25,.4,[.242,.07,.039],-.081],[.28,.52,[.026,.064,-.016],.275],
   [.36,.54,[.027,.047,.018],.242],[.48,.52,[.017,.034,-.021],.36]
  ],
  lights:[[0xffcd99,2.46,[-4.2,4.1,-2.8]],[0x86ccff,1.68,[3,2,3]]],
  dress(back,u,meshes,lights){
   const sky=createObservatorySky(back,u),lift=createObservatoryLift(back,u);
   const dial=u.shortForm?createInstruments(back,u):null;
   const rings=createObservatoryRings(back,u,meshes);
   return {update(state,scene,blend){
    lights[0].intensity=2.36+.35*scene.clock.mid+.18*scene.clock.pulse;
    rings.update(state,scene,blend);
    dial?.(zoneState(state,'wings'),scene);
    sky.update(zoneState(state,'far'),scene,blend);
    lift.update(zoneState(state,'far'),scene,blend);
   }};
  }
 });
}
