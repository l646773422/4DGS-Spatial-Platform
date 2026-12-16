import * as T from '../../vendor/three/build/three.module.min.js';
import {additive,lensGLSL} from '../objects/stage/lens.js';
import {softGlowGLSL} from '../objects/stage/soft-glow.js';
import {smooth} from './score.js';

function paintSign(canvas,show,images){
 const c=canvas.getContext('2d'),profile=show.opening?.artist;
 const portrait=images?.get(profile?.portrait),signature=images?.get(profile?.signature);
 const title=show.title;
 c.clearRect(0,0,1024,512);
 c.save();
 c.beginPath();
 c.roundRect(65,67,894,342,[166,46,166,46]);c.clip();
 const wash=c.createLinearGradient(0,0,850,435);
 for(const [x,value] of [[0,'#93daccdc'],[.3,'#235657dc'],[.7,'#0a2635dc'],[1,'#366562cd']])wash.addColorStop(x,value);
 c.fillStyle=wash;c.fillRect(0,0,1024,512);
 c.strokeStyle='#ffe8b2';c.lineWidth=5;c.stroke();
 c.beginPath();c.arc(262,227,117,0,Math.PI*2);c.fillStyle='#ffe7ad';c.fill();
 if(portrait){
  c.save();c.clip();
  const size=Math.min(portrait.width,portrait.height);
  c.drawImage(portrait,(portrait.width-size)/2,0,size,size,145,110,234,234);c.restore();
 }else{
  c.beginPath();c.arc(290,212,114,0,Math.PI*2);c.fillStyle='#1c4a53';c.fill();
 }
 for(let i=0;i<28;i++){
  c.beginPath();c.moveTo(40,210+i*7);
  c.bezierCurveTo(170,390+i*3,182,140+i*4,321,265+i*3);
  c.bezierCurveTo(445,370+i*3,651,368-i*2,997,286+i*1.2);
  c.strokeStyle=i%8?'rgba(161,245,225,.33)':'#f5cc87';c.lineWidth=i%8?1.5:3;c.stroke();
 }
 c.restore();
 c.textAlign='center';c.textBaseline='middle';c.fillStyle='#fff6d9';
 c.shadowColor='#ffe09a';c.shadowBlur=12;
 c.font='600 91px "STKaiti","KaiTi","Noto Serif CJK SC",serif';
 c.fillText(title,632,profile?.name?189:211,503);
 if(profile?.name){
  c.font='32px "Microsoft YaHei",sans-serif';
  c.fillText(profile.name,636,272,365);
 }
 if(signature)c.drawImage(signature,679,282,211,88);
}

const vertex=`
 varying vec2 st;
 void main(){
  st=uv*2.-1.;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;
const fragment=lensGLSL+softGlowGLSL+`
 varying vec2 st;
 uniform sampler2D signMap;
 uniform float alpha,edge;
 void main(){
  if(insideLens())discard;
  vec4 jade=texture2D(signMap,st*.5+.5);
  float arc=length(vec2(2.*st.x,st.y-.18))-.73;
  float halo=softGlow(arc*108.)*(.2+.8*abs(st.y));
  float rim=softGlow((abs(st.y-.07)-.672)*150.)*(1.-smoothstep(.29,.63,abs(st.x)));
  jade.rgb+=vec3(1.,.74,.35)*(rim+.28*halo)*edge;
  gl_FragColor=vec4(jade.rgb,alpha*max(jade.a,.75*rim));
  #include <colorspace_fragment>
 }`;
const ribbonVertex=`
 uniform vec3 startPoint,endPoint,right;
 uniform float progress;
 varying vec2 st;
 void main(){
  float lag=float(gl_InstanceID)/39.;
  float k=clamp(progress-.27*lag,0.,1.);
  float u=k*k*(3.-2.*k);
  vec3 p=mix(startPoint,endPoint,u)+right*.51*sin(u*3.141593);
  p.y+=.21*sin(u*6.283185);
  vec4 mv=modelViewMatrix*vec4(p,1.);
  mv.xy+=position.xy*(.08-.055*lag);
  st=uv*2.-1.;
  gl_Position=projectionMatrix*mv;
 }`;
const filament=lensGLSL+softGlowGLSL+`
 varying vec2 st;
 uniform float alpha;
 uniform vec3 hue;
 void main(){
  if(insideLens())discard;
  float r=length(st);
  gl_FragColor=vec4(hue,alpha*softGlow(r*9.)*(1.-smoothstep(.7,1.,r)));
  #include <colorspace_fragment>
 }`;
const ripple=lensGLSL+softGlowGLSL+`
 varying vec2 st;
 uniform float alpha,age;
 uniform vec3 hue;
 void main(){
  if(insideLens())discard;
  float r=length(st),d=r-(.04+.76*age);
  float wave=softGlow(d/(.006+.014*age))+.32*softGlow((d+.091)*118.);
  gl_FragColor=vec4(hue,alpha*(wave+.16*exp(-r*4.)));
  #include <colorspace_fragment>
 }`;

export function createSign({C,uniforms}){
 const canvas=globalThis.document?.createElement('canvas');
 if(canvas){canvas.width=1024;canvas.height=512;}
 const map=canvas?new T.CanvasTexture(canvas):null;
 if(map)map.colorSpace=T.SRGBColorSpace;
 const right=new T.Vector3(),startPoint=new T.Vector3(),endPoint=new T.Vector3();
 function make(parent,geometry,shader,order,extra,vertexShader=vertex){
  const material=new T.ShaderMaterial({uniforms:{...uniforms,...extra,alpha:{value:0},hue:{value:new T.Vector3()}},
   vertexShader,fragmentShader:shader,transparent:true,depthWrite:false,toneMapped:false,
   ...(shader===fragment?{}:additive)});
  const mesh=new T.Mesh(geometry,material);
  mesh.renderOrder=order;mesh.visible=false;mesh.frustumCulled=false;parent.add(mesh);
  return mesh;
 }
 const tablet=make(C,new T.PlaneGeometry(.49,.245),fragment,71,{signMap:{value:map},edge:{value:1}});
 const strip=new T.InstancedBufferGeometry().copy(new T.PlaneGeometry(1,1));
 strip.instanceCount=40;
 const trail=make(C,strip,filament,73,{startPoint:{value:startPoint},endPoint:{value:endPoint},
  right:{value:right},progress:{value:0}},ribbonVertex);
 const wave=make(C,new T.PlaneGeometry(2.8,2.8),ripple,58,{age:{value:0}});
 wave.rotation.x=-Math.PI/2;wave.position.y=.018;
 let last,art;
 return {dispose(){for(const mesh of [tablet,trail,wave])mesh.removeFromParent();},
 update(state,q,eye,star,light){
  const {clock:{time:t},evaluated,interaction:i,blueprint:show,stageRoot,intro}=state;
  const flight=evaluated?.flight;
  tablet.visible=trail.visible=wave.visible=false;
  if(!flight||!i.origin)return;
  const fx=evaluated.effects['star-core'],power=(fx.intensity??1)*light;
  const age=t-fx.start;
  startPoint.fromArray(i.origin);endPoint.fromArray(stageRoot.center);endPoint.y+=.055;
  right.set(1,0,0).applyQuaternion(q);
  const k=flight.progress,u=smooth(0,1,k);
  const fade=1-smooth(2.25,2.94,age);
  if(fade>0&&canvas&&eye.distanceTo(startPoint)>.72){
   if(show!==last||state.artwork!==art){
    last=show;art=state.artwork;paintSign(canvas,show,art);map.needsUpdate=true;
   }
   tablet.visible=true;tablet.quaternion.copy(q);
   tablet.position.set(0,.084,-.006).applyQuaternion(q).add(startPoint);
   const ink=tablet.material.uniforms;
   ink.edge.value=1+(i.ignitedAt!=null&&t>=i.ignitedAt?2*Math.exp(-9*(t-i.ignitedAt)):0);
   ink.alpha.value=fade*smooth(.08,.48,age)*light;
  }
  star.scale.setScalar(.48+.52*smooth(2.19,3.19,age));
  star.position.copy(startPoint);
  if(!intro.reducedMotion){
   star.position.lerp(endPoint,u).addScaledVector(right,.51*Math.sin(u*Math.PI));
   star.position.y+=.21*Math.sin(u*Math.PI*2);
   trail.visible=k>0&&flight.age<.16&&power>.001;
   const tail=trail.material.uniforms;
   tail.hue.value.fromArray(fx.color);tail.alpha.value=power*.76*smooth(0,.15,k);
   tail.progress.value=k+Math.max(0,flight.age)*1.7;
  }else if(k>.5)star.position.copy(endPoint);
  if(flight.ripple>0){
   wave.visible=true;wave.position.fromArray(stageRoot.center);wave.position.y+=.018;
   const ring=wave.material.uniforms;
   ring.hue.value.fromArray(fx.color);ring.age.value=flight.age;
   ring.alpha.value=light*flight.ripple*(flight.strength??1);
  }
 }};
}
