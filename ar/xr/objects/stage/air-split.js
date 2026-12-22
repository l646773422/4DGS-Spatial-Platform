import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive,lensGLSL} from './lens.js';
import {beamVolume} from './air-volume.js';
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
 if(u.lengthSq()<1e-8)u.set(0,0,1,0);
 u.normalize();
 u.w=-(u.x*b.x+u.y*.84+u.z*b.y);
}

function split(layers,name,geometries,vertexShader,fragmentShader){
 const meshes=[];
 for(const front of [false,true]){
  const material=new T.ShaderMaterial({
   ...additive,uniforms:{...layers.uniforms},vertexShader,fragmentShader,
   defines:{AIR_SIDE:front?1:-1},forceSinglePass:true
  });
  const mesh=new T.Mesh(geometries[front?1:0],material);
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
 const show=split(layers,name,[geometry,geometry],vertexShader,fragmentShader);
 return (state,live)=>{
  geometry.instanceCount=state.adaptive?.level===2?Math.ceil(count/2):count;
  show(live&&state.effects?.particles!==false);
 };
}

// Integrate a finite shaft in local metres. Clamp its interval at the
// dancer plane in each pass instead of drawing two whole overlapping cones.
export function airBeam(layers,{from,to,radius,color,phase,density,opacity=.06,tint}){
 const start=new T.Vector3(...from),end=new T.Vector3(...to);
 const axis=end.clone().sub(start),length=axis.length();
 axis.normalize();
 const {geometries,basis}=beamVolume(layers,start,end,axis,radius);
 const u=layers.uniforms;
 // Transform into an orthonormal shaft frame at the vertices. Entry,
 // eye ray and distances to both clipping planes are affine in position.
 Object.assign(u,{beamStart:{value:start},beamBasis:{value:basis},
  beamShape:{value:new T.Vector4(radius*radius,length,phase,density)},beamOpacity:{value:opacity}});
 if(tint)u.beamTint={value:tint};
 const varying=`
  varying vec3 entry,ray;
  varying vec4 caps;
 `;
 const vertexShader=plane+varying+`
  uniform vec3 beamStart;
  uniform mat3 beamBasis;
  void main(){
   vec3 r=position-(stageInverse*vec4(cameraPosition,1.)).xyz;
   entry=beamBasis*(position-beamStart);
   ray=beamBasis*r;
   vec4 split=float(AIR_SIDE)*airPlane;
   caps=vec4(position.y,dot(split,vec4(position,1.)),-r.y,-dot(split.xyz,r));
   gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }`;
 const fragmentShader=plane+varying+lensGLSL+displayGLSL+`
  uniform vec4 beamShape;
  uniform float beamOpacity;
  ${tint?'uniform vec3 beamTint;':''}
  // Static per venue, so Direct's display conversion can be folded.
  const vec3 beamColor=vec3(${color.map(c=>c.toFixed(6)).join(',')});
  void main(){
   // Solve for exit as a multiple of the unnormalised eye ray. The
   // entry is on the depth-tested hull, including when the eye is inside.
   float aa=max(dot(ray.xy,ray.xy),1e-12),ab=dot(ray.xy,entry.xy),r2=beamShape.x;
   float span=(sqrt(max(0.,ab*ab+aa*(r2-dot(entry.xy,entry.xy))))-ab)/aa;
   span=min(span,(ray.z>0.?beamShape.y-entry.z:entry.z)/max(abs(ray.z),1e-7));
   if(caps.z>0.)span=min(span,caps.x/caps.z);
   if(caps.w>0.)span=min(span,caps.y/caps.w);
   vec2 q=entry.xy+.5*span*ray.xy;
   float profile=1.-smoothstep(.02*r2,r2,dot(q,q));
   float inv=inversesqrt(dot(ray,ray));
   float g=beamShape.z,baseHG=max(.04,1.+g*g+2.*g*ray.z*inv);
   float hg=(1.-g*g)*inversesqrt(baseHG)/baseHG;
   float optical=beamShape.w*max(0.,span)/inv*profile*(.23+.44*hg);
   float alpha=insideLens()?0.:min(beamOpacity,optical)*airLight;
   gl_FragColor=vec4(displayRGB(beamColor)${tint?'*beamTint':''},alpha);
  }`;
 const show=split(layers,'Sun shaft',geometries,vertexShader,fragmentShader);
 // The natural venues have a single principal shaft. At L2 thin the surrounding particles first.
 return (state,live)=>show(live&&(state.effects?.beams!==false||
  state.adaptive?.level===2&&state.effects.particles));
}
