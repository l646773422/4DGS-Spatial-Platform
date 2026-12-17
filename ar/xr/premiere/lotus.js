import * as T from '../../vendor/three/build/three.module.min.js';
import {additive} from '../objects/stage/lens.js';
import {LOTUS_BASE} from './relic.js';

const tau=Math.PI*2;
const vertex=`
 varying vec3 n,v;
 varying vec2 coord;
 void main(){
  coord=uv;
  vec4 p=modelViewMatrix*vec4(position,1.);
  v=-p.xyz;n=normalMatrix*normal;
  gl_Position=projectionMatrix*p;
 }`;
const metal=`
 varying vec3 n,v;
 varying vec2 coord;
 uniform int part;
 uniform float spark;
 uniform vec3 lampTint;
 void main(){
  vec3 N=normalize(n)*(gl_FrontFacing?1.:-1.),V=normalize(v);
  vec3 R=reflect(-V,N);
  float edge=1.-abs(dot(N,V));
  float stripe=exp2(-120.*pow(abs(R.y-.41),2.))+.38*exp2(-44.*pow(abs(R.y+.24),2.));
  float x=abs(2.*coord.x-1.),y=coord.y;
  vec3 gold=vec3(.54,.215,.033)*(.59+.41*N.y)+vec3(1.,.59,.175)*stripe*1.8+vec3(.62,.261,.061)*pow(edge,3.);
  vec3 color=gold;
  if(part==1||part==2){
   float pulse=pow(1.-x,1.3);
   float engraving=exp(-160.*abs(x-.58*(1.-y*y)));
   float goldLeaf=smoothstep(.916,.959,x)+1.-smoothstep(.017,.047,x)+engraving*.6;
   float reed=.55+.45*cos(49.*x+3.*sin(4.*y));
   vec3 lacquer=part==1?vec3(.013,.24,.213):vec3(.83,.174,.04);
   vec3 inside=mix(lacquer,vec3(1.,.615,.147),pulse*(1.-y)*.91);
   color=inside*(.13+.48*reed*.39+(.41+.6*spark)*pulse+.47*pow(edge,2.))+.091*stripe;
   color=mix(color,gold+.22*vec3(1.,.65,.28),min(goldLeaf,1.));
  }else if(part==3){
   color=vec3(1.,.39,.067)*(1.3+spark*1.1)+vec3(1.,.8,.4)*(1.-edge);
  }else if(part==4){
   float rib=pow(abs(cos(50.26548*coord.x)),12.);
   color=mix(vec3(.015,.119,.129)*(.55+stripe+.41*edge),gold,rib);
  }
  gl_FragColor=linearToOutputTexel(vec4(color*lampTint,1.));
 }`;

// Two curved whorls. Tangent span narrows to a single gilded point.
// UV follows the leaf ribs instead of being projected onto a billboard.
function petals(count,outer){
 const xyz=[],uv=[],index=[],nx=14,ny=11;
 for(let i=0;i<count;i++){
  const offset=xyz.length/3,a=tau*(i+(outer?.5:0))/count;
  for(let j=0;j<=ny;j++)for(let k=0;k<=nx;k++){
   const t=j/ny,s=k/nx*2-1;
   const r=.025+t*(outer?.079:.048)-.006*s*s+.008*Math.sin(t*Math.PI);
   const angle=a+s*(.064*(1-t)+.007+.32*Math.pow(Math.sin(Math.PI*t),.72));
   const h=(outer?-.029:-.017)+(outer?.049:.074)*t*t+.011*Math.sin(t*Math.PI)+.011*s*s*Math.sin(t*Math.PI);
   xyz.push(r*Math.sin(angle),h,r*Math.cos(angle));uv.push(k/nx,t);
   const q=offset+j*(nx+1)+k;
   if(j<ny&&k<nx)index.push(q,q+nx+1,q+1,q+1,q+nx+1,q+nx+2);
  }
 }
 const g=new T.BufferGeometry();
 g.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
 g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
 g.setIndex(index);g.computeVertexNormals();
 return g;
}

export function lotusLamp(A,C){
 const lamp=new T.Group(),spark={value:.5},lampTint={value:new T.Vector3(1,1,1)};
 A.add(lamp);
 const materials=new Map();
 function add(geometry,part){
  if(!materials.has(part))materials.set(part,new T.ShaderMaterial({
   uniforms:{part:{value:part},spark,lampTint},vertexShader:vertex,fragmentShader:metal,side:T.DoubleSide
  }));
  const mesh=new T.Mesh(geometry,materials.get(part));
  lamp.add(mesh);return mesh;
 }
 const lathe=(profile,part)=>add(new T.LatheGeometry(profile.map(p=>new T.Vector2(...p)),64),part);
 lathe([[0,-LOTUS_BASE],[.045,-LOTUS_BASE],[.049,-.056],[.049,-.053],[.035,-.047],[.035,-.041],[.057,-.027],[.05,-.022],[0,-.022]],4);
 for(const [r,h,w] of [[.048,-.055,.002],[.036,-.046,.0015],[.05,-.03,.0025],[.039,.01,.0013]]){
  const lip=add(new T.TorusGeometry(r,w,6,64),0);
  lip.rotation.x=Math.PI*.5;lip.position.y=h;
 }
 add(petals(12,true),1);add(petals(8,false),2);
 lathe([[.02,-.023],[.037,-.007],[.039,.011],[.037,.012],[.021,.002],[0,.002]],0);
 const flame=lathe([[0,.002],[.018,.007],[.023,.021],[.019,.034],[.012,.046],[.009,.053],[.006,.064],[0,.078]],3);
 const contact=new T.Mesh(new T.PlaneGeometry(.44,.44),new T.ShaderMaterial({
  uniforms:{lampTint,spark},vertexShader:vertex,...additive,
  fragmentShader:`varying vec2 coord;uniform vec3 lampTint;uniform float spark;
   void main(){
    float r=length(coord-.5);
    float lit=smoothstep(.10,.17,r)*exp(-21.*r*r)*(1.-smoothstep(.38,.5,r));
    gl_FragColor=vec4(vec3(1.,.41,.08)*lampTint,lit*(.31+.05*spark));
   }`
 }));
 contact.rotation.x=-Math.PI/2;
 A.add(contact);
 const haze=new T.Mesh(new T.PlaneGeometry(.44,.44),new T.ShaderMaterial({
  uniforms:{spark,lampTint},vertexShader:vertex,transparent:true,...additive,depthWrite:false,
  fragmentShader:`varying vec2 coord;uniform float spark;uniform vec3 lampTint;
   void main(){vec2 p=coord-.5;float g=exp(-dot(p,p)*29.);
    gl_FragColor=vec4(vec3(1.,.39,.047)*lampTint,g*(.28+spark*.13));}`
 }));
 const wave=new T.Mesh(new T.TorusGeometry(1,.009,6,84),
  new T.MeshBasicMaterial({color:0xffbb66,transparent:true,depthWrite:false,...additive}));
 haze.renderOrder=52;wave.renderOrder=53;C.add(haze,wave);
 return function update(i,reduced){
  const s=i?.relic;
  lamp.visible=haze.visible=!!s?.visible;
  contact.visible=lamp.visible&&s.state==='ready';
  wave.visible=!!s?.wave&&s.age<.63;
  if(!s)return false;
  const t=reduced?0:s.seconds;
  lampTint.value.fromArray(s.color??[1,1,1]).multiplyScalar(s.intensity??1);
  lamp.scale.setScalar(Math.min(1,Math.sqrt(s.intensity??1)));
  spark.value=.57+.13*Math.sin(4*t)+.08*Math.cos(7*t)+(s.state==='held'?.23:0);
  flame.rotation.z=.058*Math.sin(t*2.5);
  flame.scale.y=.87+.18*spark.value;
  lamp.position.fromArray(s.position);lamp.quaternion.fromArray(s.rotation);
  if(contact.visible){
   lamp.position.y=s.floor+LOTUS_BASE*lamp.scale.y;
   contact.position.set(lamp.position.x,s.floor+.0015,lamp.position.z);
   contact.scale.copy(lamp.scale);
  }
  haze.position.set(0,.04,0).applyQuaternion(lamp.quaternion).add(lamp.position);
  haze.quaternion.setFromRotationMatrix(view.fromArray(i.viewer));
  if(wave.visible){
   const f=s.age/.63;
   wave.position.fromArray(s.wave);wave.quaternion.copy(haze.quaternion);
   wave.scale.setScalar(.083+f*(reduced?.19:.47));
   wave.material.opacity=.72*(1-f)**2;
  }
  return lamp.visible;
 };
}
const view=new T.Matrix4();
