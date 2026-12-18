import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive,lensGLSL} from './lens.js';
import {windGLSL} from './wind-field.js';
import {displayGLSL} from './display.js';

const plane=`
 uniform mat4 stageInverse;
 uniform vec2 base;
 uniform vec4 airPlane;
 uniform float clock,airLight,airMotion,gain;
 uniform vec4 theatreCues,gesture,uFootWake;
 uniform vec3 sun;
`;

// Keep both eyes on the same side of a drifting particle. Its signed
// distance is measured from the shared head pose, before eye projection.
export function updateAir(uniforms,scene){
 const m=scene.interaction?.viewer;
 const u=uniforms.airPlane.value,inv=uniforms.stageInverse.value.elements;
 if(m){
  const x=m[12],y=m[13],z=m[14];
  u.set(inv[0]*x+inv[8]*z+inv[12],y+inv[13],inv[2]*x+inv[10]*z+inv[14],0);
 }else u.set(0,1.55,4.2,0);
 const b=uniforms.base.value;
 u.x-=b.x;u.y-=.84;u.z-=b.y;
 u.multiplyScalar(1/Math.max(.001,u.length()));
 u.w=-(u.x*b.x+u.y*.84+u.z*b.y);
}

function split(layers,name,geometry,vertexShader,fragmentShader){
 const meshes=[];
 for(const front of [false,true]){
  const material=new T.ShaderMaterial({
   ...additive,uniforms:{...layers.uniforms},vertexShader,fragmentShader,
   defines:{AIR_SIDE:front?1:-1},forceSinglePass:true
  });
  const mesh=new T.Mesh(geometry,material);
  mesh.name=name+(front?' · front':' · back');
  mesh.renderOrder=front?11:6;mesh.frustumCulled=false;
  (front?layers.front:layers.back).add(mesh);
  meshes.push(mesh);
 }
 return shown=>{for(const mesh of meshes)mesh.visible=shown;};
}

export function airParticles(layers,name,count,body,fragment){
 const geometry=new T.InstancedBufferGeometry();
 geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,1,-1,0,1,1,0,-1,1,0],3));
 geometry.setIndex([0,1,2,0,2,3]);
 geometry.instanceCount=count;
 let seed=71037;
 const samples=Float32Array.from({length:count*4},()=>((seed=Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
 geometry.setAttribute('seed',new T.InstancedBufferAttribute(samples,4));
 const vertexShader=plane+windGLSL+`
  uniform vec4 viewport;
  attribute vec4 seed;
  varying vec2 st;
  varying vec4 dust;
  varying vec3 site;
  void main(){
   st=position.xy;
   float t=clock,id=float(gl_InstanceID);
   vec2 size;
   vec3 p;
   `+body+`
   float d=float(AIR_SIDE)*dot(airPlane,vec4(p,1.));
   if(d<=0.||dust.a<=0.){gl_Position=vec4(2.,2.,2.,1.);return;}
   site=p;
   vec4 q=modelViewMatrix*vec4(p,1.);
   dust.a*=airLight*smoothstep(0.,.22,d)*smoothstep(.85,1.35,-q.z);
   q.xy+=st*max(size,vec2(-q.z*1.5/(projectionMatrix[1][1]*viewport.w)));
   gl_Position=projectionMatrix*q;
  }`;
 const fragmentShader=plane+lensGLSL+displayGLSL+`
  varying vec2 st;
  varying vec4 dust;
  varying vec3 site;
  void main(){
   if(insideLens())discard;
   float r=dot(st,st);
   float a=dust.a;
   `+fragment+`
   gl_FragColor=vec4(displayRGB(dust.rgb),a);
  }`;
 const show=split(layers,name,geometry,vertexShader,fragmentShader);
 return (state,live)=>{
  geometry.instanceCount=state.adaptive?.level===2?Math.ceil(count/2):count;
  show(live&&state.effects?.particles!==false);
 };
}

// Integrate a finite shaft in local metres. Clamp its interval at the
// dancer plane in each pass instead of drawing two whole overlapping cones.
export function airBeam(layers,{from,to,radius,color,phase,density,opacity=.06}){
 const start=new T.Vector3(...from),end=new T.Vector3(...to);
 const axis=end.clone().sub(start),length=axis.length();
 axis.normalize();
 const geo=new T.BoxGeometry(radius*2,radius*2,length);
 geo.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0,0,1),axis));
 geo.translate(...start.clone().lerp(end,.5).toArray());
 // Invert the winding to see the exit wall while inside the shaft.
 for(let i=0;i<geo.index.count;i+=3){
  const a=geo.index.getX(i);
  geo.index.setX(i,geo.index.getX(i+1));geo.index.setX(i+1,a);
 }
 const u=layers.uniforms;
 Object.assign(u,{beamStart:{value:start},beamAxis:{value:axis},beamShape:{value:new T.Vector4(radius,length,phase,density)},
  beamOpacity:{value:opacity},beamColor:{value:new T.Vector3(...color)}});
 const vertexShader=`varying vec3 wall;
  varying vec2 zClip;
  void main(){
   wall=position;zClip=vec2(projectionMatrix[2].z,projectionMatrix[3].z);
   gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }`;
 const fragmentShader=plane+lensGLSL+displayGLSL+`
  uniform vec3 beamStart,beamAxis,beamColor;
  uniform vec4 beamShape;
  uniform float beamOpacity;
  varying vec3 wall;
  varying vec2 zClip;
  void main(){
   if(insideLens())discard;
   vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
   vec3 rd=normalize(wall-eye),o=eye-beamStart;
   float k=dot(rd,beamAxis),h=dot(o,beamAxis);
   vec3 a=rd-k*beamAxis,b=o-h*beamAxis;
   float aa=max(dot(a,a),1e-6),t=-dot(a,b)/aa;
   float width=sqrt(max(0.,(beamShape.x*beamShape.x-dot(b,b))/aa+t*t));
   float slope=abs(k)<1e-5?1e-5:k;
   vec2 ends=(vec2(0.,beamShape.y)-h)/slope;
   float lo=max(max(t-width,min(ends.x,ends.y)),0.),hi=min(t+width,max(ends.x,ends.y));
   float clip=dot(airPlane,vec4(eye,1.))/max(.0001,-dot(airPlane.xyz,rd));
   if(AIR_SIDE>0)hi=min(hi,clip);else lo=max(lo,clip);
   // Test the entry point, not the proxy box's exit face. A ray through the
   // shaft can reach the ice before it exits the volume.
   if(rd.y<-.0001)hi=min(hi,-eye.y/rd.y);
   float w=lo/max(.0001,gl_FragCoord.w*length(wall-eye));
   gl_FragDepth=clamp(.5*(1.-zClip.x+zClip.y/max(.0001,w)),0.,1.);
   vec3 q=b+.5*(hi+lo)*a;
   float profile=1.-smoothstep(.02,1.,dot(q,q)/(beamShape.x*beamShape.x));
   float g=beamShape.z;
   float hg=(1.-g*g)/pow(max(.04,1.+g*g+2.*g*k),1.5);
   float optical=beamShape.w*max(0.,hi-lo)*profile*(.23+.44*hg);
   gl_FragColor=vec4(displayRGB(beamColor),min(beamOpacity,optical)*airLight);
  }`;
 const show=split(layers,'Sun shaft',geo,vertexShader,fragmentShader);
 // The natural venues have a single principal shaft. At L2 thin the surrounding particles first.
 return (state,live)=>show(live&&(state.effects?.beams!==false||
  state.adaptive?.level===2&&state.effects.particles));
}
