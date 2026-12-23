import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive,pointCaps} from './lens.js';

// Pass A only. The host punches the lens once after A, before the Gaussian pass.
const color=`
 uniform float gain,fade,clock;
 uniform vec4 response,viewport;
 float grain(){
  vec2 p=gl_FragCoord.xy-viewport.xy;
  return fract(52.982*fract(dot(p,vec2(.06711056,.00583715))))-.5;
 }
 // Compiles to a constant for each XR output variant. Alpha multiplies
 // additive energy in the target's own colour space.
 float linearTarget(){return 1.-step(.3,linearToOutputTexel(vec4(.25)).r);}
 vec3 display(vec3 c){
  float linear=linearTarget();
  return max(vec3(0.),linearToOutputTexel(vec4(c,1.)).rgb+grain()*mix(1./255.,1./1800.,linear));
 }`;

const skyVertex=`
 varying vec3 direction;
 void main(){
  direction=position;
  // Infinity dome. Preserve StageRoot's yaw but omit eye translation.
  gl_Position=(projectionMatrix*vec4(mat3(modelViewMatrix)*position,1.)).xyww;
 }`;
const skyFragment=color+`
 varying vec3 direction;
 uniform sampler2D haze;
 void main(){
  vec3 d=normalize(direction);
  // Oblique projections of one tile avoid a longitude seam and stretch
  // the clouds into a broad, torn band across the upper hemisphere.
  vec2 q=vec2(d.x+.53*d.z,d.y+.21*d.z-.17*d.x);
  vec3 a=texture2D(haze,q*.012+vec2(.12,.29)).rgb-.5;
  vec2 uv=q+vec2(a.y,a.x)*.086;
  vec3 b=texture2D(haze,uv*.041+vec2(.21,.51)).rgb-.5;
  vec2 f=texture2D(haze,uv.yx*.146+b.xy*.012).rg-.5;
  float dust=texture2D(haze,uv*.52+f.xy*.04).r-.5;
  float lane=d.y+.21*d.x+.11*d.z-.27+.17*a.x+.074*b.y+.018*f.x;
  float arc=exp(-abs(lane)*5.5);
  float scatter=clamp(.45+.69*a.y+.41*b.r+.21*f.y+.1*dust,0.,1.);
  float veil=.15+.85*smoothstep(.002,.13,abs(lane+.043*b.z+.02*f.y));
  vec3 cloud=mix(vec3(.012,.067,.176),vec3(.115,.036,.191),smoothstep(-.66,.58,d.x+a.b));
  vec3 c=mix(vec3(.002,.005,.019),vec3(.0005,.001,.006),smoothstep(-.05,.8,d.y));
  c+=cloud*arc*scatter*veil*.84;
  c+=vec3(.035,.064,.1)*arc*smoothstep(.55,.92,scatter)*veil;
  float horizon=exp(-abs(d.y+.037)*7.);
  c+=vec3(.004,.008,.031)*horizon*(.64+.36*scatter);
  c*=.72+.28*smoothstep(-.7,.06,d.y);
  gl_FragColor=vec4(display(c*gain*mix(1.,1.32,linearTarget())),fade);
 }`;

const beamVertex=`
 uniform vec4 uRitual;
 varying vec3 hit,tint,lateral;
 varying vec4 origin,axisLength;
 void main(){
  mat4 m=modelViewMatrix*instanceMatrix;
  hit=(m*vec4(position,1.)).xyz;
  origin=vec4(m[3].xyz,length(m[0].xyz));
  lateral=normalize(m[0].xyz);
  axisLength=vec4(normalize(m[1].xyz),length(m[1].xyz));
  tint=instanceColor;
  float inner=step(1.5,float(gl_InstanceID));
  float crest=1.-smoothstep(0.,.34,abs(uRitual.y-(.32+.41*inner)));
  tint*=1.+uRitual.w*crest*.79;
  gl_Position=projectionMatrix*vec4(hit,1.);
 }`;

const beamFragment=color+`
 varying vec3 hit,tint,lateral;
 varying vec4 origin,axisLength;
 uniform sampler2D haze;

 // Intersect a unit eye ray with a finite, expanding cone. The proxy's
 // back face bounds the exit even for an observer inside the cone.
 float column(){
  vec3 ray=normalize(hit),axis=axisLength.xyz;
  float span=axisLength.w,start=.067,slope=(origin.w-start)/span;
  float axial=dot(ray,axis),h0=-dot(origin.xyz,axis);
  float nearT=0.,farT=length(hit);
  if(abs(axial)<1e-5){
   if(h0<0.||h0>span)return 0.;
  }else{
   vec2 caps=(vec2(0.,span)-h0)/axial;
   nearT=max(nearT,min(caps.x,caps.y));
   farT=min(farT,max(caps.x,caps.y));
  }
  if(farT<=nearT)return 0.;
  // Shift the quadratic to its closest approach to the emitter. This
  // avoids subtracting large squared distances near a narrow light source.
  float shift=dot(origin.xyz,ray);
  vec3 p=ray*shift-origin.xyz;
  float h=dot(p,axis),r=start+slope*h,dr=slope*axial;
  vec3 offset=p-axis*h,side=ray-axis*axial;
  float a=dot(side,side)-dr*dr;
  float b=dot(side,offset)-r*dr;
  float c=dot(offset,offset)-r*r;
  float q=b*b-a*c;
  nearT-=shift;farT-=shift;
  if(abs(a)<1e-5){
   if(abs(b)<1e-6){if(c>0.)return 0.;}
   else if(b>0.)farT=min(farT,-.5*c/b);
   else nearT=max(nearT,-.5*c/b);
  }else if(q>0.){
   float root=sqrt(q);
   if(a>0.||axial>0.)nearT=max(nearT,(-b-root)/a);
   if(a>0.||axial<0.)farT=min(farT,(-b+root)/a);
  }else if(a>0.)return 0.;
  if(farT<=nearT)return 0.;

  // Exact integral of (R² - radialDistance²)² on the clipped segment.
  // Normalise by midpoint radius and attenuate the scattered light there.
  float mid=.5*(nearT+farT),w=.5*(farT-nearT),w2=w*w;
  float m=(a*mid+2.*b)*mid+c,n=2.*(a*mid+b);
  float integral=2.*w*(m*m+w2*((n*n+2.*a*m)/3.+w2*a*a*.2));
  float radius=max(.05,r+mid*dr),r2=radius*radius;
  float along=(h+mid*axial)/span;
  float smoke=texture2D(haze,vec2(dot(p+ray*mid,lateral)*.004+.003*clock,along*.039)).r;
  float fadeOut=1.-.79*smoothstep(.82,1.,along);
  return min(1.65,max(0.,integral)/(r2*r2*(.125+r2))*.36)*(.84+.27*smoke)*fadeOut;
 }
 void main(){
  float density=column();
  float energy=.74+.18*response.x+.16*response.y+.18*response.w;
  float strength=density*gain*fade*energy*mix(.46,.18,linearTarget());
  gl_FragColor=vec4(display(tint),min(1.,strength));
 }`;

const pointVertex=`
 attribute vec4 seed;
 uniform float clock;
 uniform vec4 viewport,response;
 uniform vec2 pointCaps;
 varying vec3 tint;
 varying vec2 glow;
 void main(){
  bool air=seed.w>0.;
  float phase=seed.z;
  vec3 p=position;
  if(air){
   p+=vec3(.12*sin(.5*clock+phase),.18*sin(.31*clock+phase),.08*cos(.47*clock-phase));
  }
  vec4 view=modelViewMatrix*vec4(p,1.);
  float distanceToEye=length(view.xyz);
  gl_Position=projectionMatrix*view;
  if(!air)gl_Position.z=gl_Position.w*.9999999;
  float pixels=.5*viewport.w*projectionMatrix[1][1];
  float diameter=seed.x*pixels/(air?max(.3,distanceToEye):1.);
  gl_PointSize=min(pointCaps.x,clamp(diameter,2.3,air?11.:23.));
  tint=mix(vec3(.32,.57,1.),vec3(.98,.85,1.),fract(phase*.781));
  if(fract(phase*3.95)>.964)tint=vec3(1.,.63,.23);
  float energy=seed.y*(.88+.12*sin(clock*.68+phase));
  if(air)energy*=smoothstep(.42,1.65,distanceToEye)*(.63+.36*response.z+.19*response.w);
  glow=vec2(energy,air?0.:smoothstep(3.,12.,diameter));
 }`;

const pointFragment=color+`
 varying vec3 tint;
 varying vec2 glow;
 void main(){
  vec2 d=abs(gl_PointCoord*2.-1.);
  float r2=dot(d,d),star=glow.y;
  float edge=max(0.,1.-r2);
  float core=exp(-r2*mix(3.,64.,star));
  float spike=star*.33*exp(-34.*min(d.x,d.y));
  float profile=edge*(core+spike+.095*star*edge);
  float strength=min(1.,glow.x*profile*gain*fade);
  gl_FragColor=vec4(display(tint*(1.+star*linearTarget())),strength);
 }`;

// Stable across load, scrub and stereo views. The interleaved draw range
// preserves a representative fraction of both depth layers on lower tiers.
function skyData(){
 let sequence=0xa57c1996;
 const random=()=>((sequence=(Math.imul(1664525,sequence)+1013904223)>>>0)/4294967296);
 const tile=new Uint8Array(256*256*4);
 for(let i=0;i<tile.length;i++)tile[i]=random()*256;
 const haze=new T.DataTexture(tile,256,256,T.RGBAFormat);
 haze.wrapS=haze.wrapT=T.RepeatWrapping;
 haze.minFilter=T.LinearMipmapLinearFilter;
 haze.magFilter=T.LinearFilter;
 haze.generateMipmaps=true;
 haze.needsUpdate=true;
 const points=new T.BufferGeometry();
 const position=[],seed=[];
 for(let i=0;i<3600;i++){
  const angle=random()*Math.PI*2,s=Math.sin(angle),c=Math.cos(angle);
  const phase=random()*40,brightness=random()**4;
  if(i%15===0){
   const radius=1.3+random()*4.3;
   position.push(radius*s,.25+random()*4.8,radius*c);
   seed.push(.008+brightness*.021,.3+.54*brightness,phase,1);
  }else{
   const y=i%3?random()*1.4-.4:.33-.21*s-.11*c+(random()+random()-1)*.31;
   const radius=26+random()*26,radial=Math.sqrt(Math.max(0,1-y*y))*radius;
   position.push(radial*s,y*radius,radial*c);
   seed.push(.0017+.0021*brightness+.011*brightness**9,.25+.65*brightness,phase,0);
  }
 }
 points.setAttribute('position',new T.Float32BufferAttribute(position,3));
 points.setAttribute('seed',new T.Float32BufferAttribute(seed,4));
 return {haze,points};
}

export function buildAtmosphere({back,uniforms}){
 const {haze,points}=skyData();
 const group=new T.Group();
 group.name='Nova atmosphere';
 back.add(group);
 const shared={...uniforms,pointCaps:uniforms.pointCaps??pointCaps(),haze:{value:haze},fade:{value:1},clock:{value:0},response:{value:new T.Vector4()}};
 const sky=new T.Mesh(new T.BoxGeometry(2,2,2),new T.ShaderMaterial({
  uniforms:shared,vertexShader:skyVertex,fragmentShader:skyFragment,
  transparent:true,depthWrite:false,side:T.BackSide
 }));
 sky.name='Sidereal veil';
 sky.renderOrder=-1000;
 const stars=new T.Points(points,new T.ShaderMaterial({
  ...additive,uniforms:shared,vertexShader:pointVertex,fragmentShader:pointFragment
 }));
 stars.name='Far stars and air motes';
 stars.renderOrder=-990;
 // A circumscribed, closed frustum keeps the actual integration domain
 // entirely inside the proxy, independent of its polygon count.
 const shape=new T.CylinderGeometry(1.04,.14,1,14,1,false).translate(0,.5,0);
 const beams=new T.InstancedMesh(shape,new T.ShaderMaterial({
  ...additive,uniforms:shared,vertexShader:beamVertex,fragmentShader:beamFragment,side:T.BackSide
 }),4);
 beams.name='Prism shafts';
 beams.renderOrder=-980;
 beams.instanceMatrix.setUsage(T.DynamicDrawUsage);
 const lamps=[2,9,0,11].map((index,i)=>{
  const a=(index+.5)*Math.PI/6;
  const source=new T.Vector3(6.15*Math.sin(a),6.85,-6.15*Math.cos(a));
  const color=i<2?new T.Color(.19,.52,1.):new T.Color(.51,.28,1.);
  beams.setColorAt(i,color);
  return {source,side:Math.sign(source.x)};
 });
 group.add(sky,stars,beams);
 for(const object of group.children)object.frustumCulled=false;
 const axis=new T.Vector3(0,1,0),span=new T.Vector3(),scale=new T.Vector3();
 const turn=new T.Quaternion(),transform=new T.Matrix4();
 return {update(state,scene){
  const reveal=T.MathUtils.clamp(state.reveal,0,1);
  group.visible=reveal>.001;
  if(!group.visible)return;
  const {time,bass=0,mid=0,high=0,onset=0}=scene.clock;
  const t=scene.intro?.reducedMotion?0:time;
  shared.clock.value=t;
  shared.response.value.set(bass,mid,high,onset);
  shared.fade.value=T.MathUtils.smoothstep(reveal,.08,.98);
  const highTier=(state.quality??'high')==='high';
  beams.count=highTier&&state.effects?.beams!==false?4:2;
  points.setDrawRange(0,highTier?3600:1650);
  for(let i=0;i<beams.count;i++){
   const {source,side}=lamps[i];
   const inner=i>=2;
   const lead=shared.uRitual?.value.z??0;
   const sweep=Math.sin(t*.31+(inner?.8:0.)+lead);
   span.set(side*(inner?3.21+.22*sweep:1.85-.25*sweep),.04,inner?-1.45:-2.34);
   span.sub(source);
   const width=inner?.64:.80;
   scale.set(width,span.length(),width);
   turn.setFromUnitVectors(axis,span.normalize());
   beams.setMatrixAt(i,transform.compose(source,turn,scale));
  }
  beams.instanceMatrix.needsUpdate=true;
 }};
}
