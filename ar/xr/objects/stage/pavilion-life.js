import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';
import {filterGLSL} from './display.js';

// The same gust reaches the lanterns, reeds and surface at slightly different times.
export function pavilionBreeze(t){
 return .61*Math.sin(.93*t)+.28*Math.sin(1.71*t-.6)+.19*Math.sin(.41*t+2.3);
}

const banks=[
 [-2.93,-2.91,.83],[3.31,-2.63,.98],[2.77,-2.21,.62],[-3.72,-3.37,1.16],
 [-4.18,-.54,.79],[4.32,.94,.84],[-3.12,1.63,.69],[2.67,1.98,.62],
 [-5.71,-5.34,1.25],[4.96,-4.76,1.14],[2.21,-5.36,.72],[-2.44,-7.91,.54],
 [5.56,3.91,1.17],[-5.98,2.87,.88],[-2.32,5.16,.93],[3.98,5.83,.86]
];
const tau=2*Math.PI;
function shore(){
 let seed=6031;
 const roll=()=>(seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296;
 const reeds=[],pads=[],lights=[];
 // Each round visits every bank, keeping the silhouette intact at lower density.
 for(let j=0;j<18;j++)for(const [x,z,size] of banks){
  const angle=roll()*tau,d=roll()*.34*size,a=x+Math.cos(angle)*d,b=z+Math.sin(angle)*d;
  const plume=j===0||j%7===0&&roll()<.64;
  const height=size*(plume?.53+.54*roll():.16+.52*roll());
  const blade=[a,b,height,angle,plume?.022:.014+.021*roll(),plume?.11+.27*roll():.22+.69*roll(),roll(),+plume];
  reeds.push(blade);
  if(j%4===0)reeds.push([a,b,-height,...blade.slice(3)]);
  if(j<3){
   const travel=.21+.19*j;
   const px=x+Math.sign(x)*travel*Math.cos(angle),pz=z+Math.sin(angle)*travel;
   pads.push([px,pz,.082+.139*roll(),roll()*tau,roll(),roll(),roll(),0]);
  }
  if(j<4)lights.push([a,roll()*.64+.05,b,roll()*tau,roll(),roll(),roll(),0]);
 }
 return {reeds,pads,lights};
}

const field=`
 attribute vec4 site,variation;
 uniform float clock,breeze,show;
 const float lake=-.38;
`;
const grassVertex=field+`
 uniform mat4 stageInverse;
 varying vec4 blade;
 varying float tint,edge,mirror;
 void main(){
  float s=uv.y,r=position.x,tuft=variation.w;
  vec2 root=site.xy;
  float phase=dot(root,vec2(1.34,.88))+2.*variation.z;
  float wind=breeze+.38*sin(1.44*clock+phase)+.15*cos(2.13*clock-.73*phase);
  float face=site.w+.22*sin(phase+clock*1.29)*s;
  vec2 axis=vec2(cos(face),sin(face)),wide=vec2(-axis.y,axis.x);
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec2 crossView=normalize(vec2(eye.z-root.y,root.x-eye.x)+.00001);
  wide=mix(wide,crossView,tuft);
  float height=abs(site.z)*show;
  float bend=variation.y*s*s;
  float width=mix((.39+.78*sin(2.72*s))*(1.-s*s*s),.32+.73*smoothstep(.63,.83,s),tuft);
  width*=1.-step(.99,s);
  vec2 p=root+height*(bend*axis+s*s*vec2(.147*wind,.074*sin(clock*.81+phase)));
  p+=r*wide*width*variation.x;
  float y=lake-.025+height*s*(1.-.51*bend);
  vec3 world=vec3(p.x,y,p.y);
  mirror=step(site.z,0.);
  if(mirror>.5){
   // Project a sparse, inverted silhouette onto the water independently for each eye.
   world.y=2.*lake-max(lake,y);
   world=mix(eye,world,max(0.,eye.y-lake)/max(.001,eye.y-world.y));
   world.x+=s*.036*sin(39.*world.z+1.72*clock+phase);
   world.y=lake+.001;
  }
  edge=.5+.5*dot(axis,vec2(-.8,-.6));
  tint=variation.z;
  blade=vec4(r,s,tuft,y-lake);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(world,1.);
 }`;
const grassFragment=filterGLSL+`
 uniform float gain;
 varying vec4 blade;
 varying float tint,edge,mirror;
 void main(){
  float x=abs(blade.x),s=blade.y;
  float rim=smoothstep(.64,1.,x);
  float fold=(1.-x)*.6+.4*max(0.,blade.x);
  float plume=smoothstep(.675,.813,s)*blade.z;
  float fibre=.69+.19*bandSin(167.*s-6.*x+6.*tint)+.12*bandSin(31.*blade.x+14.*s);
  vec3 leaf=mix(vec3(.009,.042,.037),vec3(.064,.131,.064),tint);
  leaf*=.42+.71*fold+.22*edge;
  leaf+=vec3(.089,.139,.137)*rim*(.35+.6*edge);
  vec3 silk=mix(vec3(.31,.151,.043),vec3(.81,.57,.26),tint);
  vec3 c=mix(leaf,silk*(.33+.49*fibre+.32*rim),plume);
  c*=smoothstep(-.04,.18,blade.w)*(.45+.55*s);
  c+=vec3(.014,.024,.033)*smoothstep(-.024,.02,blade.w);
  float alpha=1.;
  if(mirror>.5){
   c*=vec3(.39,.55,.72);
   alpha=(.56-.41*s)*smoothstep(-.01,.01,blade.w);
  }
  gl_FragColor=linearToOutputTexel(vec4(gain*c,alpha));
 }`;

const padVertex=field+`
 varying vec2 disk;
 varying vec2 wash;
 void main(){
  disk=position.xy;
  float a=site.w+.072*sin(.47*clock+site.w);
  mat2 rot=mat2(cos(a),-sin(a),sin(a),cos(a));
  float phase=clock*.73+variation.z*9.;
  float lip=length(disk)*(.093+.053*sin(11.*disk.y+site.w)+.043*sin(phase+disk.x*3.));
  vec2 q=rot*(disk*vec2(.87,1.)*site.z);
  vec2 drift=.024*vec2(sin(phase),cos(.72*phase))+.019*vec2(breeze,.35*breeze);
  float y=lake+.004+.003*variation.x+lip*site.z-.08*(1.-show);
  wash=vec2(variation.y,.54+.46*sin(a+.8*disk.y));
  gl_Position=projectionMatrix*modelViewMatrix*vec4(site.x+q.x+drift.x,y,site.y+q.y+drift.y,1.);
 }`;
const padFragment=`
 uniform float gain;
 varying vec2 disk,wash;
 void main(){
  float r=length(disk),a=atan(disk.y,disk.x+.0001);
  float groove=abs(sin(7.*a+.43*sin(3.*a+r)));
  float vein=(1.-smoothstep(.015,.17+fwidth(groove),groove))*smoothstep(.02,.27,r);
  vec3 base=mix(vec3(.004,.045,.043),vec3(.024,.125,.102),wash.x);
  vec3 c=base*(.56+.41*wash.y+.29*r)+vec3(.033,.062,.046)*vein;
  c+=vec3(.105,.154,.108)*smoothstep(.9,.99,r)*(.25+.7*wash.y);
  c+=vec3(.026,.076,.054)*(1.-smoothstep(.025,.092,r));
  gl_FragColor=linearToOutputTexel(vec4(gain*c,1.));
 }`;

const flyVertex=field+`
 varying vec2 wing;
 varying float light;
 void main(){
  float t=clock*(.56+.42*variation.y),phase=t+site.w;
  vec3 p=site.xyz;
  p.y+=lake+.09+.103*sin(phase*1.71)+.064*sin(.73*phase);
  p.xz+=vec2(.28*sin(phase)+.09*breeze,.21*cos(phase*.86));
  vec4 v=modelViewMatrix*vec4(p,1.);
  float blink=.5+.5*sin(2.41*t+site.w+.73*sin(.76*phase));
  light=show*(.11+.94*blink*blink)*smoothstep(1.1,2.4,length(v.xyz));
  v.xy+=position.xy*(.089+.099*variation.z);
  wing=uv*2.-1.;
  gl_Position=projectionMatrix*v;
 }`;
const flyFragment=`
 uniform float gain;
 varying vec2 wing;
 varying float light;
 void main(){
  float d=dot(wing,wing);
  float core=exp2(-185.*d);
  float glow=.28*exp2(-9.*d)+.12*exp2(-31.*d);
  vec3 c=vec3(1.32,.61,.09)+vec3(1.,.91,.39)*core;
  gl_FragColor=vec4(c*gain,light*(core+glow));
  #include <colorspace_fragment>
 }`;

export function createPavilionLife(back,uniforms){
 const {reeds,pads,lights}=shore();
 const lifeGain={value:1};
 const shared={clock:uniforms.clock,gain:lifeGain,stageInverse:uniforms.stageInverse,show:{value:0},breeze:{value:0}};
 const root=new T.Group();
 root.name='Moonlit banks';root.visible=false;back.add(root);
 function batch(name,shape,items,vertexShader,fragmentShader,options={}){
  const g=new T.InstancedBufferGeometry();
  g.index=shape.index;g.setAttribute('position',shape.attributes.position);g.setAttribute('uv',shape.attributes.uv);
  g.setAttribute('site',new T.InstancedBufferAttribute(new Float32Array(items.flatMap(p=>p.slice(0,4))),4));
  g.setAttribute('variation',new T.InstancedBufferAttribute(new Float32Array(items.flatMap(p=>p.slice(4))),4));
  g.instanceCount=items.length;
  const mat=new T.ShaderMaterial({uniforms:shared,vertexShader,fragmentShader,side:T.DoubleSide,...options});
  mat.forceSinglePass=true;
  const mesh=new T.Mesh(g,mat);
  mesh.name=name;mesh.frustumCulled=false;root.add(mesh);
  return mesh;
 }
 const grass=batch('Water reeds',new T.PlaneGeometry(2,1,1,6),reeds,grassVertex,grassFragment,{transparent:true});
 grass.renderOrder=3;
 const leaves=batch('Floating lotus leaves',new T.CircleGeometry(1,18,.13,tau-.26),pads,padVertex,padFragment);
 const flies=batch('Fireflies',new T.PlaneGeometry(1,1),lights,flyVertex,flyFragment,additive);
 flies.renderOrder=16;
 return {update(state){
  shared.show.value=T.MathUtils.smoothstep(state.reveal,.28,.91);
  lifeGain.value=uniforms.gain.value*(state.theatreCues?.[2]??1);
  root.visible=shared.show.value>.001&&lifeGain.value>.0005;
  if(!root.visible)return;
  shared.breeze.value=pavilionBreeze(uniforms.clock.value);
  const lite=state.quality==='lite'||state.effects?.beams===false;
  grass.geometry.instanceCount=lite?banks.length*12:reeds.length;
  leaves.geometry.instanceCount=lite?banks.length*2:pads.length;
  flies.geometry.instanceCount=lite?banks.length:lights.length;
  flies.visible=state.effects?.particles!==false;
 }};
}
