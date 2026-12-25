import * as T from '../../../vendor/three/build/three.module.min.js';
import {makeCloudTexture} from './openings/antigravity/noise.js';

export const PLAQUE_LOCAL=Object.freeze([0,1.46,1.78]);
const W=1792,H=1024;
const serif='"LuminaSC","Noto Serif CJK SC","Songti SC","SimSun",serif';

function inscription(g,text,y,font,tracking,limit,stroke=0){
 g.font=font;
 const letters=Array.from(text),widths=letters.map(ch=>g.measureText(ch).width);
 const w=widths.reduce((n,v)=>n+v,0)+tracking*(letters.length-1);
 const box=g.measureText(text),baseline=(box.actualBoundingBoxAscent-box.actualBoundingBoxDescent)/2;
 const scale=Math.min(1,limit/Math.max(w,1));
 g.save();g.translate(W/2,y);g.scale(scale,scale);
 if(stroke){g.lineWidth=stroke;g.strokeStyle='red';g.lineJoin='round';}
 for(let i=0,x=-w/2;i<letters.length;i++){
  if(stroke)g.strokeText(letters[i],x,baseline);
  g.fillText(letters[i],x,baseline);
  x+=widths[i]+tracking;
 }
 g.restore();
}

function paint(canvas,{title,subtitle,artist}){
 const g=canvas.getContext('2d');
 g.clearRect(0,0,W,H);
 g.fillStyle='red';
 inscription(g,'LUMINA · 星穹剧场',205,'400 30px Georgia,'+serif,10,970,.42);
 inscription(g,String(title||'星穹剧场').trim(),414,'600 190px '+serif,48,1460);
 const sub=[subtitle?.trim().toUpperCase(),artist?.name?.trim()].filter(Boolean).join('  ·  ');
 if(sub)inscription(g,sub,632,'400 33px Georgia,'+serif,10,1360);
 inscription(g,'等待启幕',817,'400 36px '+serif,14,800,.45);
 g.save();
 g.translate(W/2,562);
 for(const side of [-1,1]){
  const taper=g.createLinearGradient(0,0,side*412,0);
  taper.addColorStop(0,'red');taper.addColorStop(1,'rgba(255,0,0,0)');
  g.fillStyle=taper;
  g.fillRect(side*23,-1,side*389,2);
 }
 g.fillStyle='red';
 for(const [y,r] of [[0,8],[191,15]]){
  g.beginPath();
  g.moveTo(0,y-r);
  g.quadraticCurveTo(1,y-1,r,y);
  g.quadraticCurveTo(1,y+1,0,y+r);
  g.quadraticCurveTo(-1,y+1,-r,y);
  g.quadraticCurveTo(-1,y-1,0,y-r);
  g.fill();
 }
 g.restore();

 // As in the grotto inscription, the red channel is ink and green is diffusion.
 g.save();
 g.globalCompositeOperation='lighter';g.shadowOffsetX=W;
 g.shadowBlur=27;g.shadowColor='lime';g.drawImage(canvas,-W,0);
 g.globalCompositeOperation='destination-over';g.fillStyle='black';g.fillRect(0,0,W,H);
 g.restore();
}

const fragmentShader=`
 varying vec2 st;
 uniform sampler2D ink,cloud;
 uniform float alpha,clock,dissolve,gain;
 uniform bool still,lite;

 float defocus(vec2 p,float blur){
  float bias=blur*3.0;
  float a=texture2D(ink,p,bias).r;
  if(blur<.001)return mix(a,smoothstep(.03,.81,a),.36);
  if(lite)return a;
  vec2 d=blur*vec2(.0035,.006);
  return .4*a+.15*(texture2D(ink,p+d,bias).r+texture2D(ink,p-d,bias).r
   +texture2D(ink,p+vec2(d.x,-d.y),bias).r+texture2D(ink,p-vec2(d.x,-d.y),bias).r);
 }

 void main(){
  vec2 p=st-.5;
  float u=smoothstep(0.,1.,dissolve),blur=still?0.:u;
  float halo=texture2D(ink,st).g;
  float coverage=mix(defocus(st,blur),halo,blur*blur);
  float vapor=0.;
  if(blur>.001){
   vec2 flow=st*vec2(1.52,.79)-vec2(0.,u*.15);
   vec2 bend=texture2D(cloud,flow).ra-.5;
   vec2 fog=texture2D(cloud,flow*1.8+.34*bend).rg;
   float front=u+4.*u*(1.-u)*(.68*bend.x+.42*(fog.x-.5)+.21*p.y);
   float lift=smoothstep(.08,.76,front);
   vec2 source=st-(vec2(.09*p.x,.22)+bend*vec2(.22,.34))*u*u;
   float mist=texture2D(ink,source,2.*u).g;
   vapor=mist*lift*(.34+.96*fog.x+.48*fog.y);
   coverage*=1.-lift;
   halo*=1.-lift;
  }
  float edge=1.-smoothstep(.429,.495,max(abs(p.x),abs(p.y)));
  float breath=still?.65:.64+.36*sin(clock*1.7);
  float sweep=p.x+.083*p.y+.85-fract(clock*.105)*1.7;
  float sheen=still?0.:exp(-sweep*sweep*166.);
  float star=length((p+vec2(0.,.235))*vec2(1.75,1.));
  float title=smoothstep(.49,.52,st.y)*(1.-smoothstep(.7,.73,st.y));
  vec3 pearl=mix(vec3(.52,.64,.72),vec3(1.,1.,.98),smoothstep(.48,.68,st.y));
  vec3 pigment=mix(vec3(.62,.465,.27),vec3(.47,.32,.145),smoothstep(.69,.76,st.y));
  pigment=mix(pigment,pearl,title);
  pigment=mix(pigment,vec3(.59,.49,.34)*(.76+.4*breath),1.-smoothstep(.24,.3,st.y));
  pigment+=vec3(.18,.16,.13)*sheen;
  vec3 light=vec3(.62,.77,1.)*(vapor+halo*(.039+.089*sheen));
  light+=vec3(1.,.65,.29)*exp(-star*87.)*(.14+.32*breath);
  light+=vec3(.003,.006,.013)*exp(-p.x*p.x*18.-(p.y-.09)*(p.y-.09)*26.);
  float fade=alpha*(1.-u)*edge;
  vec3 color=linearToOutputTexel(vec4(pigment*gain,1.)).rgb;
  gl_FragColor=vec4((color*coverage+light*gain)*fade,coverage*fade);
 }`;

export function createPlaque(group,compact=false,initialConfig=null){
 const canvas=document.createElement('canvas');
 canvas.width=W;canvas.height=H;
 const ink=compact?new T.DataTexture(new Uint8Array(2*W*H),W,H,T.RGFormat):new T.CanvasTexture(canvas);
 const cloud=makeCloudTexture(T,128);
 ink.magFilter=T.LinearFilter;ink.flipY=true;ink.generateMipmaps=true;
 ink.name='Opening inscription';ink.minFilter=T.LinearMipmapLinearFilter;
 const uniforms={ink:{value:ink},cloud:{value:cloud},clock:{value:0},alpha:{value:0},
  dissolve:{value:0},gain:{value:1},still:{value:false},lite:{value:false}};
 const material=new T.ShaderMaterial({
  name:'Opening inscription',uniforms,transparent:true,depthWrite:false,
  toneMapped:false,premultipliedAlpha:true,fragmentShader,
  vertexShader:`varying vec2 st;
   void main(){
    st=uv;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
   }`
 });
 const mesh=new T.Mesh(new T.PlaneGeometry(2.66,2.66*H/W),material);
 mesh.name='Opening plaque';mesh.position.fromArray(PLAQUE_LOCAL);mesh.rotation.x=-.03;
 mesh.visible=false;mesh.renderOrder=80;mesh.frustumCulled=false;group.add(mesh);
 let key;
 const syncConfig=cfg=>{
  const next=[cfg.title,cfg.subtitle,cfg.artist?.name].join('|');
  if(key===next)return;
  key=next;paint(canvas,cfg);
  if(compact){
   const data=canvas.getContext('2d').getImageData(0,0,W,H).data;
   for(let i=0;i<W*H;i++){
    ink.image.data[i*2]=data[i*4];
    ink.image.data[i*2+1]=data[i*4+1];
   }
  }
  ink.needsUpdate=true;
 };
 if(initialConfig)syncConfig(initialConfig);
 return {
  update(state){
   mesh.visible=state.plaqueAlpha>.002&&(state.plaqueDissolve??0)<1;
   if(!mesh.visible)return;
   syncConfig(state.config??{});
   uniforms.alpha.value=state.plaqueAlpha;
   uniforms.dissolve.value=state.plaqueDissolve??0;
   uniforms.clock.value=state.standbyClock??state.time??0;
   uniforms.still.value=!!state.reducedMotion;
   uniforms.lite.value=state.quality==='lite';
   uniforms.gain.value=state.gain??1;
  },
  dispose(){
   mesh.removeFromParent();mesh.geometry.dispose();material.dispose();ink.dispose();cloud.dispose();
  }
 };
}
