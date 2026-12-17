import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';
import {buildFlow} from './intro-vault-flow.js';
import {buildOculus} from './intro-vault-oculus.js';

const palette=['#89edff','#bd9aff','#ffe3ac'];
const unit=value=>Math.max(0,Math.min(1,value||0));

// Bake periodic value noise into a single RGBA tile (cloud, ridge, warp,
// dust). All views and layers sample the same field, even after a replay.
// No render target, external media or per-fragment octave loop is needed.
function tile(random){
 const n=256;
 const cloud=new Float32Array(n*n),warp=new Float32Array(n*n);
 for(let side=8;side<=128;side*=2){
  const size=n/side,mask=side-1,amp=4/side;
  const lattice=Float32Array.from({length:side*side},()=>random()-.5);
  for(let y=0;y<n;y++){
   const row=Math.floor(y/size),next=((row+1)&mask)*side;
   let v=y/size-row;
   v*=v*(3-2*v);
   for(let x=0;x<n;x++){
    const col=Math.floor(x/size),i=(col+1)&mask;
    let u=x/size-col;
    u*=u*(3-2*u);
    const a=lattice[row*side+col]*(1-u)+lattice[row*side+i]*u;
    const b=lattice[next+col]*(1-u)+lattice[next+i]*u;
    const value=(a*(1-v)+b*v)*amp;
    cloud[y*n+x]+=value;
    if(side<=16)warp[y*n+x]+=value;
   }
  }
 }
 const bytes=new Uint8Array(n*n*4);
 for(let i=0;i<n*n;i++){
  bytes[i*4]=unit(.5+cloud[i]*1.6)*255;
  bytes[i*4+1]=unit(1-Math.abs(cloud[(i+7192)%cloud.length])*5)*255;
  bytes[i*4+2]=unit(.5+warp[(i+23467)%warp.length]*1.8)*255;
  bytes[i*4+3]=random()*256;
 }
 const map=new T.DataTexture(bytes,n,n,T.RGBAFormat);
 map.name='Vault • periodic dust';
 map.wrapS=map.wrapT=T.RepeatWrapping;
 map.minFilter=T.LinearMipmapLinearFilter;
 map.magFilter=T.LinearFilter;
 map.generateMipmaps=true;
 map.needsUpdate=true;
 return map;
}

const common=`
 uniform float clock,trip,tunnelAlpha,vaultAlpha,standbyAlpha,surge,gain,still,minimal;
 uniform vec3 ice,iris,gold;
 uniform vec4 viewport;
 uniform sampler2D mist;
 const float tau=6.28318530718;
 float sq(float x){return x*x;}
 float peak(float x,float scale){return exp2(-sq(x*scale));}
`;
const output=`
 float hdr(){return 1.-step(.31,linearToOutputTexel(vec4(.25)).r);}
 vec3 encode(vec3 c){
  c=max(vec3(0.),c);
  vec3 mapped=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14);
  return linearToOutputTexel(vec4(mix(mapped,c,hdr()),1.)).rgb;
 }
 float ign(){
  return fract(52.982*fract(dot(gl_FragCoord.xy-viewport.xy,vec2(.06711056,.00583715))))-.5;
 }
 vec4 light(vec3 c,float weight){
  // Display-referred additive layers use lower energy after encoding.
  vec3 v=encode(c*gain)*mix(.84,1.,hdr());
  return vec4(max(vec3(0.),v+ign()*mix(.0039,.00028,hdr())),clamp(weight,0.,1.));
 }`;

const skyVertex=`
 varying vec3 dir;
 void main(){
  dir=position;
  gl_Position=(projectionMatrix*vec4(mat3(modelViewMatrix)*dir,1.)).xyww;
 }`;
const skyFragment=`
 varying vec3 dir;
 void main(){
  vec3 d=normalize(dir);
  vec2 uv=vec2(d.x+.46*d.z,d.y+.26*d.x);
  vec3 cloud=texture2D(mist,uv*.57+vec2(.27,.63)).rgb;
  vec3 wisps=texture2D(mist,uv.yx*1.48+.08*cloud.gb+vec2(clock*.001,.2)).rgb;
  float band=peak(d.y+.22*d.x+.18*d.z+.28*cloud.b,3.7);
  float density=band*(.18+.76*cloud.r+.15*wisps.g);
  float center=length(d.xy+vec2(0.,.103));
  float shade=mix(1.,.22,vaultAlpha*peak(center,3.4));
  // Deep velvety cosmic black backdrop (90% pure dark negative space in premiere mode).
  float wash=mix(.55,.12,minimal);
  vec3 c=vec3(.0004,.0005,.0018);
  c+=mix(ice*vec3(.018,.032,.105),iris*vec3(.078,.026,.092),cloud.g)*density*shade*wash;
  // Subtle low dark-violet mist floor haze in the book sanctuary.
  c+=iris*vec3(.048,.022,.072)*(.35+.65*wisps.r)*peak(d.y+.52,1.35)*vaultAlpha*mix(1.,.55,minimal);
  // Quiet dark pupil in the center of the distant nebula portal.
  float pupil=smoothstep(.04,.42,trip)*(1.-smoothstep(.68,.95,trip))*tunnelAlpha;
  c*=1.-.85*peak(center,9.)*pupil;
  c+=mix(ice,gold,.23)*surge*(.008+.145*peak(center,4.));
  float coverage=clamp(tunnelAlpha+vaultAlpha+standbyAlpha,0.,1.);
  gl_FragColor=vec4(max(vec3(0.),encode(c*gain)+ign()*mix(.0039,.00028,hdr())),coverage);
 }`;

// Attach to the same StageRoot as the book. No camera, per-eye render target
// or XRFrame is stored. All animation depends on the supplied show snapshot.
const doorVertex=`
 varying vec2 local;
 void main(){
  local=position.xy;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;
const doorFragment=`
 uniform float aperture;
 varying vec2 local;
 void main(){
  vec2 p=vec2(abs(local.x)-aperture*2.88,local.y);
  float m=max(abs(p.x-1.5)-1.5,abs(p.y)-1.9);
  float border=exp(-abs(m)*84.)+.35*exp(-abs(m)*12.);
  float halo=exp(-abs(length(vec2(p.x,p.y))-1.21)*45.);
  float spine=exp(-abs(p.x-.17)*115.)+.32*exp(-abs(p.x-.22)*63.);
  float corners=exp(-abs(abs(p.y)+.8*abs(p.x-1.5)-2.74)*56.);
  vec3 sheen=mix(ice,iris,.5+.5*sin(p.y*1.6+p.x*.6));
  vec3 c=sheen*(.022+.036*exp(-length(p)*1.5)+.65*halo)+gold*(.37*spine+.52*corners+.67*border);
  gl_FragColor=vec4(encode(c*gain),tunnelAlpha*(1.-smoothstep(.0,.024,m)));
 }`;

export function createVault(group){
 let seed=0x5ef9fab3,disposed=false;
 const random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
 const root=new T.Group();
 root.name='Sidereal passage';
 root.visible=false;
 group.add(root);
 const field=tile(random);
 const colors=palette.map(hex=>new T.Color(hex));
 const u={
  ice:{value:colors[0]},iris:{value:colors[1]},gold:{value:colors[2]},
  clock:{value:0},trip:{value:0},still:{value:0},minimal:{value:0},tunnelAlpha:{value:0},vaultAlpha:{value:0},standbyAlpha:{value:0},
  aperture:{value:0},surge:{value:0},gain:{value:1},mist:{value:field},viewport:{value:new T.Vector4(0,0,1024,1024)}
 };
 function make(name,geometry,vertex,fragment,order,options={}){
  const {points=false,...props}=options;
  const material=new T.ShaderMaterial({
   name,uniforms:u,vertexShader:common+vertex,fragmentShader:common+output+fragment,
   ...additive,side:T.DoubleSide,...props
  });
  material.forceSinglePass=true;
  const object=points?new T.Points(geometry,material):new T.Mesh(geometry,material);
  object.name=name;
  object.frustumCulled=false;
  object.renderOrder=order;
  root.add(object);
  return object;
 }
 const sky=make('Umbra',new T.BoxGeometry(2,2,2),skyVertex,skyFragment,-900,
  {side:T.BackSide,blending:T.NormalBlending});
 sky.onBeforeRender=renderer=>renderer.getCurrentViewport(u.viewport.value);
 const doors=make('Still portal',new T.PlaneGeometry(12,4.1),doorVertex,doorFragment,28,{blending:T.NormalBlending});
 doors.position.set(0,1.03,-2.36);
 const flow=buildFlow(make,random);
 const dome=buildOculus(make,random);
 const previous=palette.slice();
 return {
  update(state){
   if(disposed)return;
   const {time,tunnel,tunnelAlpha,vaultAlpha,standbyAlpha,standbyClock,burst,config,reducedMotion,quality,gain}=state;
   const stars=unit(config?.particles??1);
   const lite=quality==='lite';
   u.tunnelAlpha.value=unit(tunnelAlpha);
   u.vaultAlpha.value=unit(vaultAlpha);
   u.standbyAlpha.value=unit(standbyAlpha);
   u.surge.value=unit(burst)*(reducedMotion?.18:1);
   root.visible=u.tunnelAlpha.value+u.vaultAlpha.value+u.standbyAlpha.value+u.surge.value>.001;
   if(!root.visible)return;
   for(let i=0;i<3;i++){
    const hex=config?.colors?.[i]??palette[i];
    if(hex!==previous[i]){
     colors[i].set(hex);
     previous[i]=hex;
    }
   }
   u.gain.value=unit(gain??1);
   u.still.value=reducedMotion?1:0;
   u.minimal.value=config?.premiere?1:0;
   const useStandbyClock=u.standbyAlpha.value>.01&&u.tunnelAlpha.value<.01&&standbyClock!=null;
   u.clock.value=reducedMotion?0:useStandbyClock?standbyClock:time;
   u.trip.value=reducedMotion?.45:unit(tunnel);
   // A room-materialisation cue can have a burst without either backdrop.
   // It must leave passthrough alpha untouched.
   sky.visible=u.tunnelAlpha.value+u.vaultAlpha.value+u.standbyAlpha.value>.001;
   doors.visible=!!reducedMotion&&u.tunnelAlpha.value>.001;
   u.aperture.value=T.MathUtils.smoothstep(tunnel,.17,.94);
   flow(doors.visible?0:u.tunnelAlpha.value,stars,lite,!!config?.premiere);
   dome(u.vaultAlpha.value,u.surge.value,sky.visible?stars:0,lite,state.preset==='stage-materialize',u.standbyAlpha.value,!!config?.premiere);
  },
  dispose(){
   if(disposed)return;
   disposed=true;
   root.removeFromParent();
   for(const object of root.children){
    object.geometry.dispose();
    object.material.dispose();
   }
   field.dispose();
   root.clear();
  }
 };
}
