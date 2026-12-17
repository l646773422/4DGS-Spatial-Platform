import * as T from '../../../vendor/three/build/three.module.min.js';

import {lettering,photo,portrait,RADAR_LABELS} from './intro-art.js';

export const BOOK_CARD=Object.freeze({center:Object.freeze([.54,1.59,.14]),width:1.48,height:.90});
const xyz=v=>v?.x===undefined?v:[v.x,v.y,v.z];
const valid=v=>v?.length===3&&v.every(Number.isFinite);
const [cx,cy,cz]=BOOK_CARD.center,{width:W,height:H}=BOOK_CARD;

// Input has already been converted to the current StageRoot reference frame.
// The director gates this stationary target while the card emerges or turns.
export function bookHit(point,ray){
 const inside=(x,y)=>{
  const u=W/2-Math.abs(x-cx),v=H/2-Math.abs(y-cy);
  return u>=0&&v>=0&&u+v>=.045;
 };
 const p=xyz(point);
 if(valid(p)&&Math.abs(p[2]-cz)<.07&&inside(p[0],p[1]))return true;
 const origin=xyz(ray?.origin),d=xyz(ray?.direction);
 if(!valid(origin)||!valid(d)||Math.abs(d[2])<1e-6)return false;
 const t=(cz-origin[2])/d[2];
 return t>0&&inside(origin[0]+d[0]*t,origin[1]+d[1]*t);
}

function paintAtlas(canvas,title,artist,artwork){
 const ctx=canvas.getContext('2d');
 ctx.clearRect(0,0,1024,896);
 const gold='#ffe0a0',ice='#9de5f3';
 portrait(ctx,artwork?.get(artist?.portrait),42,43,397,538);
 ctx.strokeStyle='#ffdfaa88';ctx.lineWidth=2;ctx.strokeRect(42,43,397,538);
 lettering(ctx,artist?.name?title:'L U M I N A',484,87,479,38,gold,'left');
 lettering(ctx,artist?.name||title,480,183,489,91,'#fff8ec','left');
 const tags=artist?.tags??[];
 const rows=artist?.radar?2:3,cols=Math.ceil(tags.length/rows);
 for(let i=0;i<tags.length;i++){
  const w=(artist.radar?240:496)/cols,x=478+(i%cols)*w,y=253+Math.floor(i/cols)*69;
  ctx.fillStyle='#85ddeb29';ctx.fillRect(x,y,w-9,55);
  lettering(ctx,tags[i],x+(w-9)/2,y+28,w-20,32,ice);
 }
 if(artist?.radar){
  ctx.strokeStyle='#a2eafb8c';
  for(let ring=1;ring<=4;ring++){
   ctx.beginPath();
   for(let j=0;j<5;j++){
    const a=j*2*Math.PI/5;
    ctx.lineTo(842+ring*23*Math.sin(a),371-ring*23*Math.cos(a));
    if(ring===4)lettering(ctx,RADAR_LABELS[j],842+123*Math.sin(a),371-123*Math.cos(a),69,29,ice);
   }
   ctx.closePath();ctx.stroke();
  }
 }else if(!tags.length){
  for(let i=0;i<16;i++){
   ctx.beginPath();ctx.moveTo(477,358+5*i);
   ctx.bezierCurveTo(649,213+4*i,756,498-4*i,973,289+6*i);ctx.stroke();
  }
 }
 lettering(ctx,'轻触翻页',726,546,315,39,gold);
 const autograph=artwork?.get(artist?.signature);
 if(autograph)photo(ctx,autograph,0,626,731,267,true);
 return !!autograph;
}

const vertexShader=`
 varying vec2 panel;
 varying float side,shine;
 void main(){
  vec4 mv=modelViewMatrix*vec4(position,1.);
  panel=vec2(position.x/1.48+.5,.5-position.y/.9);
  side=normal.z;
  shine=abs(dot(normalize(normalMatrix*normal),normalize(vec3(-.3,.65,1.))));
  gl_Position=projectionMatrix*mv;
 }`;

const fragmentShader=`
 varying vec2 panel;
 varying float side,shine;
 uniform sampler2D marks;
 uniform float clock,fade,gain,cardAlpha,waitForTouch,flash;
 uniform vec3 ice,gold,violet;
 uniform float radar[5],reveal;
 vec3 chart(vec2 p){
  vec3 c=vec3(0.);
  vec2 last=vec2(0.,-1.)*radar[0];
  for(int i=1;i<=5;i++){
   float a=float(i)*1.2566371;
   vec2 next=vec2(sin(a),-cos(a))*radar[i%5];
   vec2 d=next-last;
   float dist=length(p-last-d*clamp(dot(p-last,d)/max(.0001,dot(d,d)),0.,1.));
   c+=ice*exp(-dist*.37)+gold*1.4*exp(-length(p-next)*.24);
   float det=last.x*next.y-last.y*next.x;
   if(det>.001){
    vec2 q=vec2(next.y*p.x-next.x*p.y,last.x*p.y-last.y*p.x)/det;
    if(min(q.x,q.y)>=0.&&q.x+q.y<=1.)c+=mix(ice,violet,.73)*.56;
   }
   last=next;
  }
  return c;
 }
 float aa;
 float line(float d,float w){return 1.-smoothstep(w,w+aa,abs(d));}
 float cut(vec2 p){
  vec2 q=min(p,vec2(1024.,624.)-p);
  return min(min(q.x,q.y),(q.x+q.y-31.)*.7071);
 }
 vec3 signet(vec2 p){
  float a=atan(p.y,p.x),r=length(p),t=a+clock*.13;
  float teeth=abs(fract(t*12.732395)-.5);
  float rose=abs(r-(100.+62.*cos(6.*a)))/max(1.,3.*abs(sin(6.*a)));
  float f=line(r-174.,1.7)+line(r-191.,1.2)+line(rose,1.2);
  f+=line(r-183.,5.)*line(teeth,.045);
  f+=line(r-(74.+32.*cos(4.*t)),1.2);
  return gold*f+ice*(.12*exp(-r*.01)+line(abs(p.x)+.6*abs(p.y)-38.,2.));
 }
 void main(){
  vec2 p=panel*vec2(1024.,624.);
  aa=max(.62,fwidth(p.x)*.62);
  float edge=cut(p),streak=exp(-abs(.0017*p.x+.001*p.y-.38-.42*sin(clock*.9))*9.);
  float phase=.5+.5*cos(.007*p.x+.003*p.y+clock*.8);
  vec3 edgeColor=mix(ice,violet,phase);
  float grain=fract(52.982*fract(dot(p,vec2(.06711,.00584))))-.5;
  vec3 color=vec3(.004,.011,.03)+.002*grain;
  color+=.024*edgeColor*streak+.069*ice*exp(-.016*length(p-vec2(0.,380.)));
  color+=.09*violet*exp(-.012*length(p-vec2(885.,0.)));
  color+=edgeColor*exp(-max(edge,0.)*.035)*.12;
  color+=gold*(line(edge-19.,1.1)*.55+line(edge-5.,2.)*.7);
  color+=edgeColor*line(edge-10.,.7)*.3;
  color+=gold*line(edge-26.,1.5)*(1.-smoothstep(55.,120.,min(p.x,1024.-p.x)));
  float pulse=waitForTouch*(.5+.5*sin(clock*4.));
  color+=flash*.24*gold*exp(-max(0.,edge)*.021);
  float alpha=.955;
  if(abs(side)<.97){
   color=mix(gold,edgeColor,.44)*(.34+shine*1.48);alpha=1.;
  }else if(side<0.){
   color+=signet(p-vec2(512.,312.));
  }else{
   vec4 ink=texture2D(marks,vec2(p.x/1024.,1.-p.y/896.));
   if(p.y>511.&&p.x>495.)ink.a*=waitForTouch*(.71+.29*pulse);
   color=mix(color,ink.rgb*1.1,ink.a);
   if(reveal>0.&&p.x>701.&&abs(p.y-371.)<118.)
    color+=chart((p-vec2(842.,371.))/reveal)*reveal;
   alpha=mix(alpha,1.,ink.a);
  }
  gl_FragColor=vec4(color*gain,alpha*fade*cardAlpha);
  #include <colorspace_fragment>
 }`;

export function createCard(parent,shared){
 const canvas=document.createElement('canvas');
 canvas.width=1024;canvas.height=896;
 const marks=new T.CanvasTexture(canvas);marks.colorSpace=T.SRGBColorSpace;
 const uniforms={...shared,marks:{value:marks},radar:{value:new Float32Array(5)},reveal:{value:0},
  cardAlpha:{value:0},waitForTouch:{value:0},flash:{value:0}};
 const shape=new T.Shape(),u=W/2,v=H/2,c=.045;
 shape.moveTo(-u+c,-v);
 for(const [x,y] of [[u-c,-v],[u,-v+c],[u,v-c],[u-c,v],[-u+c,v],[-u,v-c],[-u,-v+c]])shape.lineTo(x,y);
 shape.closePath();
 const g=new T.ExtrudeGeometry(shape,{depth:.012,bevelThickness:.004,bevelSize:.004,bevelSegments:2});
 g.translate(0,0,-.006);
 const mat=new T.ShaderMaterial({uniforms,vertexShader,fragmentShader,transparent:true,depthWrite:true,toneMapped:false});
 const mesh=new T.Mesh(g,mat);
 mesh.name='Holographic folio';mesh.renderOrder=66;parent.add(mesh);
 // The signature lives on a separate transparent plane, across the binding.
 // Its texture is packed under the printed face and is uploaded only once.
 const signature=new T.Mesh(new T.PlaneGeometry(1.09,.4),new T.ShaderMaterial({
  transparent:true,depthWrite:false,uniforms,
  vertexShader:`varying vec2 coord;
   void main(){coord=vec2(uv.x*.714,uv.y*.301);
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader:`uniform sampler2D marks;
   uniform float gain,fade,cardAlpha;
   varying vec2 coord;
   void main(){
    vec4 ink=texture2D(marks,coord);
    gl_FragColor=vec4(ink.rgb*gain,ink.a*fade*cardAlpha);
    #include <colorspace_fragment>
   }`
 }));
 signature.position.set(-.34,-.35,.024);signature.renderOrder=68;
 signature.name='Artist autograph';signature.visible=false;mesh.add(signature);
 let lastTitle,lastArtist,lastArtwork;
 return ({card,turn=0,waiting,mode,canTurn,reducedMotion,info={},config={},time})=>{
  mesh.visible=card>.002;
  if(!mesh.visible)return;
  const title=config.premiere?config.title:info.stage||config.title||'星穹剧场';
  const {artist,artwork}=config;
  if(title!==lastTitle||artist!==lastArtist||artwork!==lastArtwork){
   signature.visible=paintAtlas(canvas,title,artist,artwork);marks.needsUpdate=true;
   lastTitle=title;lastArtist=artist;lastArtwork=artwork;
   if(artist?.radar)uniforms.radar.value.set(artist.radar.map(n=>n*.92));
  }
  const cardAt=config?.presets?.['wormhole-full']?.card??6.25;
  uniforms.reveal.value=artist?.radar?(reducedMotion?1:T.MathUtils.smoothstep(time,cardAt+.28,cardAt+1.12)):0;
  // The director enables touch at .65. The animated plate must already
  // occupy BOOK_CARD at that threshold, even if it is still fading in.
  const flip=reducedMotion?0:turn,remaining=reducedMotion?0:1-T.MathUtils.smoothstep(card,0,.65);
  const arch=Math.sin(Math.PI*flip);
  uniforms.waitForTouch.value=canTurn&&(waiting||mode==='hybrid'&&card>.65)?1:0;
  uniforms.flash.value=Math.sin(turn*Math.PI);
  uniforms.cardAlpha.value=card;
  mesh.rotation.set(-remaining*.83+.1*arch,-.29*remaining+flip*Math.PI*2,.14*remaining);
  mesh.position.set(cx-.16*remaining,cy-.8*remaining+.195*arch,cz+.52*arch);
  mesh.scale.setScalar(1-.73*remaining-.115*arch);
 };
}
