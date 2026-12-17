import * as T from '../../../vendor/three/build/three.module.min.js';

// Real horizontal apertures at two different elevations. A curved fan of
// meridians connects the far wall of the vault to the overhead light.
function arches(){
 const p=[],indices=[];
 for(let arc=0;arc<14;arc++){
  for(let j=0;j<=32;j++){
   const k=p.length/3;
   for(let side=0;side<2;side++)p.push(side,j/32,arc);
   if(j<32)indices.push(k,k+1,k+2,k+2,k+1,k+3);
  }
 }
 const mesh=new T.BufferGeometry();
 mesh.setAttribute('position',new T.Float32BufferAttribute(p,3));
 mesh.setIndex(indices);
 return mesh;
}

const archVertex=`
 varying vec3 panel;
 void main(){
  float side=position.x,a=position.z-6.5;
  float u=position.y;
  float theta=a*.31+.15*sin(2.8*u)+.023*sin(clock*.28+u*2.);
  float r=.66+3.23*sin(u*1.59);
  float y=2.38-2.82*pow(u,1.37);
  theta+=(side-.5)*.217;
  vec3 p=vec3(r*sin(theta),y,-r*cos(theta)-.17);
  panel=vec3(side,u,theta);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
 }`;
const archFragment=`
 varying vec3 panel;
 void main(){
  float x=panel.x-.5,h=panel.y,a=panel.z;
  float edge=peak(x,22.)+.27*peak(x-.105,48.);
  float ink=peak(x,4.)+.58*peak(x+.1,9.);
  float flute=.66+.34*cos(a*3.+h*6.-.32*clock);
  float grain=texture2D(mist,vec2(x*1.27,h*.48+.014*clock)).g;
  vec3 c=mix(iris,ice,.55)*(.023*ink+.113*edge)*(.14+.86*grain);
  c+=gold*edge*.096*peak(fract(h*2.25+clock*.033)-.5,8.);
  float fade=smoothstep(.11,1.09,abs(a))*(1.-smoothstep(.51,.97,h));
  gl_FragColor=light(c,vaultAlpha*fade*flute);
 }`;

const discVertex=`
 varying vec2 planar;
 void main(){
  planar=position.xy;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;
const discFragment=`
 varying vec2 planar;
 float arc(float d,float w){
  float aa=max(.0005,fwidth(d));
  return (1.-smoothstep(w,w+aa,abs(d)))*min(1.,w*2./aa);
 }
 void main(){
  float r=length(planar),a=atan(planar.y,planar.x);
  float cloud=texture2D(mist,planar*.54+clock*.017).r;
  float seam=arc(r-.574,.0027)+.45*arc(r-.601,.0016);
  float filigree=arc(r-.821,.0015)+.73*arc(r-.786,.0023);
  float scallop=arc(r-.73-.073*cos(12.*a+.17*clock),.0019);
  float glint=peak(sin(3.*a-.14*clock),4.)+.08;
  float inlay=arc(r-.69,.019)*peak(sin(a*54.+.76*clock),7.);
  vec3 rim=(seam+inlay*.37)*ice*1.43+gold*(filigree*.84+scallop*.33);
  vec3 c=rim*(.4+glint)+iris*peak(r-.59,10.)*.16;
  #ifdef ZENITH
   c+=ice*peak(r,2.68)*(.82+1.33*cloud);
   c+=gold*peak(r,9.)*3.;
   c+=ice*peak(r-.57,31.)*.45;
  #else
   float ring=peak(r-.42+.083*cloud,9.);
   c+=ice*(.102*ring+.21*peak(r,3.2)*cloud)+iris*(.03*peak(r,.92));
   c*=.45+.55*cloud;
  #endif
  gl_FragColor=light(c*(1.+surge*2.4),vaultAlpha*(1.-smoothstep(.834,1.028,r)));
 }`;

const shaftVertex=`
 varying vec3 hit,eye;
 void main(){
  eye=-modelViewMatrix[3].xyz*mat3(modelViewMatrix);
  hit=position;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;

// A soft column sampled at the actual eye ray's closest approach to
// the optical axis. The taper is inside a closed, depth-tested proxy.
const shaftFragment=`
 varying vec3 hit,eye;
 void main(){
  vec3 ray=normalize(hit-eye);
  float nearest=clamp(-dot(eye.xz,ray.xz)/max(.0001,dot(ray.xz,ray.xz)),0.,length(hit-eye));
  vec3 p=eye+ray*nearest;
  float y=(p.y+1.11)/2.22;
  float r=length(p.xz);
  float radii=mix(1.08,.3,y);
  float aperture=peak(r/radii,2.);
  vec2 uv=p.xz/radii;
  float haze=texture2D(mist,uv*.29+vec2(.2,y*.04+clock*.01)).b;
  float blade=texture2D(mist,uv*.86+vec2(.25,.03*clock)).r;
  float lightwell=pow(max(0.,y),5.);
  float base=peak(y,9.);
  float cutoff=smoothstep(-.01,.03,y)*(1.-smoothstep(.968,1.005,y));
  float dust=.25+1.42*haze+.81*blade;
  vec3 c=mix(iris,ice,.69)*aperture*dust*(.028+.61*lightwell+.13*base);
  c+=ice*(.35+blade)*peak(r/radii,5.)*(.027+lightwell*.88);
  c+=gold*peak(r,4.)*lightwell*.043;
  c+=ice*peak(abs(uv.x)-.35,11.)*lightwell*blade*.09*aperture;
  c*=1.-smoothstep(.75,1.19,r/radii);
  gl_FragColor=light(c,vaultAlpha*cutoff*(.52+.48*smoothstep(.54,.86,y)));
 }`;

function field(random){
 const geometry=new T.BufferGeometry(),xyz=[],seed=[];
 for(let i=0;i<2500;i++){
  const a=random()*Math.PI*2;
  const far=i%3!==0;
  const y=far?random()*17-7:random()*3.6-.28;
  const radius=far?10+random()*27:1.14+random()*3.1;
  xyz.push(radius*Math.sin(a),y,radius*Math.cos(a));
  seed.push(random(),random(),random(),far?1:0);
 }
 geometry.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
 geometry.setAttribute('seed',new T.Float32BufferAttribute(seed,4));
 return geometry;
}

const moteVertex=`
 attribute vec4 seed;
 varying vec4 glow;
 varying float bright;
 void main(){
  vec3 p=position;
  float phase=seed.x*tau,far=seed.w;
  float flutter=.5+.5*cos(.53*clock+phase);
  p.x+=.16*sin(phase+clock*.23);
  p.y+=.28*flutter;
  p.z+=.18*cos(phase+clock*.4);
  vec4 v=modelViewMatrix*vec4(p,1.);
  gl_Position=projectionMatrix*v;
  float range=length(v.xyz);
  bright=pow(seed.y,8.);
  float diameter=mix((.011+.044*bright)/max(.2,range),.002+.008*bright,far);
  gl_PointSize=clamp(.5*viewport.w*projectionMatrix[1][1]*diameter,2.4,18.);
  vec3 tint=mix(iris,ice,seed.z);
  if(seed.z>.83)tint=gold;
  float weight=mix(vaultAlpha*mix(.72,.28,minimal)+standbyAlpha*.12,min(1.,vaultAlpha*mix(1.,.55,minimal)+tunnelAlpha*mix(.78,.28,minimal)+standbyAlpha*.42),far);
  float clear=smoothstep(.12,.51,length(v.xy)/max(.1,-v.z));
  weight*=mix(.13,1.,clear)*smoothstep(.83,2.12,range)*(.41+.59*flutter);
  glow=vec4(tint*(.39+2.75*bright),weight*(.65+bright));
 }`;
const moteFragment=`
 varying vec4 glow;
 varying float bright;
 void main(){
  vec2 p=abs(2.*gl_PointCoord-1.);
  float r2=dot(p,p);
  float core=exp2(-r2*(4.+bright*46.));
  float glint=bright*(.19*exp2(-min(p.x,p.y)*29.)+.14);
  gl_FragColor=light(glow.rgb,(core+glint)*max(0.,1.-r2)*glow.a);
 }`;

const burstVertex=`
 varying vec3 view,axis;
 void main(){
  float r=mix(.31+3.7*sq(1.-surge),.82,still);
  view=(modelViewMatrix*vec4(position*r,1.)).xyz;
  axis=normalMatrix*position;
  gl_Position=projectionMatrix*vec4(view,1.);
 }`;
const burstFragment=`
 varying vec3 view,axis;
 void main(){
  float limb=abs(dot(normalize(view),normalize(axis)));
  vec2 uv=normalize(axis).xy;
  vec3 waves=texture2D(mist,uv*.61+surge*.12).rgb;
  float wave=limb+.062*(waves.b-.5);
  float crest=peak(wave-.47,27.);
  float foam=peak(wave-.58,14.)*(.3+waves.g);
  float echo=peak(wave-.73,34.)*waves.b;
  vec3 c=mix(iris,ice,waves.r)*(crest*1.74+foam*.66);
  c+=gold*(.42*echo+.93*crest*waves.g);
  c+=ice*peak(wave-.52,4.3)*.18*waves.r;
  gl_FragColor=light(c,surge*smoothstep(.04,.29,limb));
 }`;

export function buildOculus(make,random){
 const crown=make('Crown',new T.CircleGeometry(1.04,96),discVertex,discFragment,-861,{defines:{ZENITH:1}});
 const lake=make('Echo',new T.CircleGeometry(1.04,96),discVertex,discFragment,-862);
 crown.rotation.x=lake.rotation.x=-Math.PI/2;
 crown.position.set(0,2.36,-.17);
 crown.scale.setScalar(.84);
 lake.position.set(0,.14,0);
 lake.scale.setScalar(1.23);
 const ribs=make('Meridians',arches(),archVertex,archFragment,-870);
 const light=make('Sanctuary',new T.CylinderGeometry(.59,1.46,2.22,40),shaftVertex,shaftFragment,-860,{side:T.BackSide});
 light.position.set(0,1.25,-.18);
 const motes=make('Stardust',field(random),moteVertex,moteFragment,-850,{points:true});
 const wave=make('Chime',new T.SphereGeometry(1,64,36),burstVertex,burstFragment,-840,{side:T.BackSide});
 return (alpha,surge,particles,lite,atFeet,standby=0,minimal=false)=>{
  // In PICO-inspired cinema premiere mode, remove busy dome ribs and floor target ring:
  // keep pure dark negative space + ONE soft slightly tilted overhead spotlight cone + sparse stars.
  ribs.visible=lake.visible=!minimal&&alpha>.001;
  crown.visible=light.visible=alpha>.001;
  if(minimal){
   crown.position.set(-.18,2.42,-.24);
   crown.scale.setScalar(.54);
   light.position.set(-.12,1.28,-.22);
   light.rotation.z=-.12;
  }else{
   crown.position.set(0,2.36,-.17);
   crown.scale.setScalar(.84);
   light.position.set(0,1.25,-.18);
   light.rotation.z=0;
  }
  wave.visible=surge>.001;
  wave.position.set(0,atFeet?.06:1.25,atFeet?0:-.34);
  wave.scale.y=atFeet?.15:1;
  motes.visible=particles>0;
  const density=minimal?(standby>.01&&alpha<.01?.14:.26):(standby>.01&&alpha<.01?.32:1);
  motes.geometry.setDrawRange(0,Math.round(particles*density*(lite?1050:2500)));
 };
}
