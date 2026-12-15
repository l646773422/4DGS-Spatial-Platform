import * as T from '../../../vendor/three/build/three.module.min.js';

import {lensGLSL,additive,punchPass} from './lens.js';
const vertex=`varying vec2 st;
 void main(){st=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
const display=`
 float ign(){return fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;}
 vec3 soft(vec3 c){vec3 h=max(c-.75,0.);return min(c,vec3(.75))+.25*h/(.25+h);}
`;

export function createGraybox(){
 const A=new T.Scene(),C=new T.Scene();
 const back=new T.Group(),front=new T.Group();
 A.add(back);C.add(front);
 const uniforms={center:{value:new T.Vector3()},axis:{value:new T.Vector3()},radius:{value:0},
  viewport:{value:new T.Vector4()},inverseProjection:{value:new T.Matrix4()},gain:{value:1},time:{value:0}};
 function mesh(parent,geometry,material,x=0,y=0,z=0){
  const m=new T.Mesh(geometry,material);
  m.position.set(x,y,z);parent.add(m);return m;
 }
 const basic=color=>new T.MeshBasicMaterial({color});
 const slab=mesh(back,new T.BoxGeometry(.76,.85,.09),basic(0x306073),-.38,.87,.4);
 const floor=mesh(back,new T.PlaneGeometry(12,12),new T.ShaderMaterial({
  uniforms,vertexShader:vertex,fragmentShader:`varying vec2 st;uniform float gain;
   ${display}
   void main(){
    vec2 p=(st-.5)*12.;
    vec2 edge=abs(fract(p*2.-.5)-.5)/max(fwidth(p*2.),vec2(.0001));
    float grid=1.-min(min(edge.x,edge.y),1.);
    vec3 col=vec3(.015,.03,.052)+vec3(.035,.055,.083)*exp(-.55*dot(p,p))+.024*grid;
    gl_FragColor=vec4(soft(col)*gain,1.);
    #include <colorspace_fragment>
    gl_FragColor.rgb+=ign()/255.;
   }`
 }));
 floor.rotation.x=-Math.PI/2;
 const glass=mesh(back,new T.PlaneGeometry(2.45,1.95),
  new T.MeshBasicMaterial({color:0x547baa,transparent:true,depthWrite:false,opacity:.31}),0,.98,-.52);
 glass.renderOrder=1;
 const beam=mesh(back,new T.PlaneGeometry(1.5,2.2),new T.ShaderMaterial({...additive,uniforms,vertexShader:vertex,
  fragmentShader:`varying vec2 st; uniform float gain;
   ${display}
   void main(){
    float x=(st.x-.5)/(.48-.34*st.y);
    float power=exp(-3.*x*x)*smoothstep(0.,.23,st.y);
    gl_FragColor=vec4(soft(vec3(.24,.52,.96))*gain,power*.4+ign()/255.);
   }`}),.06,1.1,-.32);
 beam.renderOrder=2;
 const cards=[0x101010,0x404040,0x808080,0xb98168,0xf0f0f0].map((color,i)=>
  mesh(back,new T.BoxGeometry(.13,.13,.025),basic(color),-.94+.16*i,1.62,-.12));
 // Clip-space eye marker detects a wrong viewport, a stale FBO or clearing the first eye.
 const flag=mesh(A,new T.PlaneGeometry(2,2),new T.ShaderMaterial({
  uniforms:{tag:{value:new T.Vector3()}},depthTest:false,depthWrite:false,
  vertexShader:'void main(){gl_Position=vec4(position.xy*.035+vec2(-.92,.92),0.,1.);}',
  fragmentShader:'uniform vec3 tag;void main(){gl_FragColor=vec4(tag,1.);}'
 }));
 flag.frustumCulled=false;flag.renderOrder=10;
 const punch=punchPass(uniforms);
 const stars=new T.InstancedMesh(new T.PlaneGeometry(1,1),new T.ShaderMaterial({
  ...additive,uniforms,
  vertexShader:`varying vec2 st;uniform float time;
   void main(){
    st=uv;vec4 pos=instanceMatrix*vec4(position,1.);
    pos.y+=.016*sin(pos.x*20.+time);
    gl_Position=projectionMatrix*modelViewMatrix*pos;
   }`,
  fragmentShader:lensGLSL+`
   varying vec2 st;uniform float gain;
   void main(){
    float a=insideLens()?0.:pow(max(0.,1.-length(st-.5)*2.),2.);
    gl_FragColor=vec4(vec3(.28,.84,1.)*gain,a);
   }`
 }),64);
 for(let i=0;i<stars.count;i++){
  const s=i===0?.11:.026+.038*(i%5)/5;
  const x=i===0?-.25:(i%2?1:-1)*(.29+.54*((i*13)%37)/37);
  const y=i===0?.91:.28+1.23*((i*31)%61)/61;
  stars.setMatrixAt(i,new T.Matrix4().makeScale(s,s,1).setPosition(x,y,.69));
 }
 front.add(stars);
 return {A,C,punch,
  update(root,blend,options={},time){
   for(const group of [back,front]){
    group.position.fromArray(root.center);group.rotation.y=root.yaw;
   }
   const dark=blend==='additive';
   const gain=dark?.12:1;
   uniforms.gain.value=gain;
   uniforms.time.value=options.freeze?0:time*.001;
   slab.material.color.setHex(0x306073).multiplyScalar(gain);
   glass.material.opacity=dark?.06:.31;
   slab.visible=options.wall!==false;
   beam.visible=options.beam!==false;
   stars.visible=options.stars!==false;
   for(const card of cards)card.visible=!dark;
  },
  eye(view,lens,inv){
   const v=view.viewport;
   uniforms.viewport.value.set(v.x,v.y,v.width,v.height);
   uniforms.inverseProjection.value.copy(inv);
   uniforms.radius.value=lens?.radius??0;
   if(lens){
    uniforms.center.value.fromArray(lens.center);
    uniforms.axis.value.fromArray(lens.normal);
   }
   flag.material.uniforms.tag.value.set(view.eye==='left'?1:0,0,view.eye==='right'?1:0);
  },
  dispose(){
   for(const scene of [A,C,punch])scene.traverse(o=>{
    o.geometry?.dispose();o.material?.dispose();if(o.isInstancedMesh)o.dispose();
   });
  }
 };
}
