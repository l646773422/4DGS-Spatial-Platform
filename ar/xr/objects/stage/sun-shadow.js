import {multiply,identity} from '../../../gl-renderer.js';
import {inverse4} from '../../../ground.js';

export const shadowFragment=`#version 300 es
precision highp float;
in vec2 vUV;
in vec4 vColor;
uniform float uOpacity;
out vec4 result;
void main(){
 float a=exp(-dot(vUV,vUV))*vColor.a*uOpacity;
 result=vec4(0.,0.,0.,min(.985,a));
}`;

// Map the same stage-space point to both the caster's orthographic clip
// coordinates and the receiver's UV. The light is never attached to an eye.
export function shadowCamera(root,sun,[x,z,invHeight]){
 const [a,b,c]=sun,r=Math.hypot(a,c),h=1/invHeight;
 const right=[c/r,0,-a/r],up=[-a*b/r,r,-b*c/r],pivot=[x,h*.5,z];
 const view=identity(),projection=identity();
 for(const [i,row] of [right,up,sun].entries()){
  for(let j=0;j<3;j++)view[4*j+i]=row[j];
  view[12+i]=-row.reduce((n,v,j)=>n+v*pivot[j],0)-(i===2?5:0);
 }
 projection[0]=1/(h*.79);projection[5]=1/(h*.74);
 projection[10]=-.2;projection[14]=-1;
 return {view:multiply(view,inverse4(root)),projection,local:multiply(projection,view)};
}

export function shadowReceiver(uniforms,sun){
 const shadowClip={value:identity()},sunMap={value:null},mappedSun={value:0};
 Object.assign(uniforms,{shadowClip,sunMap,mappedSun});
 return {
  camera(root){
   const body=uniforms.uContactBody.value;
   if(body[3]<=0||sun[1]<=0)return null;
   const camera=shadowCamera(root,sun,body);
   shadowClip.value=camera.local;
   return camera;
  },
  bind(map){
   sunMap.value=map;
   mappedSun.value=map?1:0;
  }
 };
}

export const shadowGLSL=`
 uniform highp sampler2D sunMap;
 uniform mat4 shadowClip;
 uniform float mappedSun;
 float shadowCoverage(vec2 uv,float w){
  if(max(abs(uv.x-.5),abs(uv.y-.5))>.495)return 0.;
  float tr=textureLod(sunMap,uv+w*vec2(-.94,-.37),0.).r+
           textureLod(sunMap,uv+w*vec2(.46,-.82),0.).r+
           textureLod(sunMap,uv+w*vec2(.83,.48),0.).r+
           textureLod(sunMap,uv+w*vec2(-.27,.91),0.).r;
  return 1.-.25*tr;
 }
 float actorShade(vec3 p,vec3 sun,float reach){
  if(uContactBody.w<=0.||sun.y<=0.)return 0.;
  vec3 rel=p-vec3(uContactBody.x,0.,uContactBody.y);
  float d=-dot(rel,sun);
  float fade=(1.-smoothstep(reach*.68,reach,d))*smoothstep(-.24,.04,d)*uContactBody.w;
  if(fade<=0.)return 0.;
  if(mappedSun<.5){
   vec2 axis=normalize(sun.xz);
   float q=dot(rel.xz,vec2(-axis.y,axis.x))/(.17+.086*max(d,0.));
   return .52*fade*exp2(-q*q-d*d*.23);
  }
  vec2 uv=.5+.5*(shadowClip*vec4(p,1.)).xy;
  float w=(.01+.00466*max(0.,d))*uContactBody.z*.67;
  return shadowCoverage(uv,w)*fade;
 }
`;
