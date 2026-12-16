import * as T from '../../../vendor/three/build/three.module.min.js';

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

const glyphs='0123456789,.—';
function text(value,fallback){
 const label=typeof value==='string'?value.trim().replace(/\s+/g,' '):'';
 return label||fallback;
}
function digits(buffer,num,isRate){
 buffer.fill(-1);
 let s='—';
 if(Number.isFinite(num)&&num>0)s=isRate?num.toFixed(1):String(Math.round(num)).replace(/\B(?=(\d{3})+(?!\d))/g,',');
 if(s.length>buffer.length)s='—';
 for(let i=0;i<s.length;i++)buffer[i]=glyphs.indexOf(s[i]);
}

// The static text and number glyphs share one atlas. Changes to measured
// frame rate and active splat count only update two small uniform arrays.
function paintAtlas(canvas,stage,actor,chapter){
 const ctx=canvas.getContext('2d');
 ctx.fillStyle='#000';ctx.fillRect(0,0,1024,768);
 ctx.textBaseline='middle';ctx.textAlign='left';
 const white='#f00',gold='#0f0',ice='#00f';
 function draw(label,x,y,size,width,color=white,face='LuminaSC'){
  const set=pt=>{ctx.font='600 '+pt+'px "'+face+'", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';};
  set(size);
  if(ctx.measureText(label).width>width)set(Math.max(26,Math.floor(size*width/ctx.measureText(label).width)));
  let visible=label;
  if(ctx.measureText(label).width>width){
   const points=Array.from(label);
   while(points.length&&ctx.measureText(points.join('')+'…').width>width)points.pop();
   visible=points.join('')+'…';
  }
  ctx.fillStyle=color;ctx.fillText(visible,x,y);
 }
 const line=(x,y,x2,y2,w=2,color=gold)=>{
  ctx.strokeStyle=color;ctx.lineWidth=w;
  ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x2,y2);ctx.stroke();
 };
 function diamond(x,y,r,color){
  ctx.fillStyle=color;
  ctx.beginPath();ctx.moveTo(x,y-r);ctx.lineTo(x+r*.65,y);ctx.lineTo(x,y+r);ctx.lineTo(x-r*.65,y);ctx.fill();
 }
 // A small engraved compass and chapter folio.
 diamond(83,80,25,gold);diamond(83,80,15,'black');diamond(83,80,6,white);
 for(const dx of [-24,24])line(83+dx,80,83+dx*.69,80);
 draw('L U M I N A   /   4 D',126,82,27,380,gold,'Bahnschrift');
 ctx.textAlign='right';draw(chapter,954,80,37,428,gold);ctx.textAlign='left';
 line(67,126,942,126,2,'#007a00');diamond(948,126,7,gold);
 draw(stage,64,217,89,896);
 draw('舞者',67,319,34,98,ice);line(169,301,169,337,2,'#00009b');
 draw(actor,195,319,43,765);
 line(67,379,956,379,2,'#000078');
 draw('高斯点',67,424,31,330,ice);
 draw('实时帧率',626,424,31,300,ice);
 line(574,416,574,530,2,'#000071');
 for(let i=0;i<12;i++){
  line(68+i*11,573,68+i*11,573-(i%4?7:14),3,i%4?'#000090':ice);
 }
 line(210,570,359,570,2,'#006a00');line(665,570,816,570,2,'#006a00');
 for(let i=0;i<3;i++)diamond(899+20*i,570,8-i*1.5,gold);
 ctx.textAlign='center';
 draw('轻触卡片  ·  翻页',512,569,30,278,gold);
 for(let i=0;i<glyphs.length;i++)draw(glyphs[i],i*64+32,695,59,61,white,'Bahnschrift');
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
 uniform float points[13],fps[6];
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
   vec2 gradX=dFdx(p)/vec2(1024.,-768.),gradY=dFdy(p)/vec2(1024.,-768.);
   vec3 ink=textureGrad(marks,vec2(p.x/1024.,1.-p.y/768.),gradX,gradY).rgb;
   if(p.y>536.&&abs(p.x-512.)<150.){
    if(waitForTouch<.5){
     ink=vec3(0.,line(abs(p.x-512.)+abs(p.y-570.)*.62-8.,1.3),0.);
     ink.g+=line(p.y-570.,.9)*smoothstep(22.,48.,abs(p.x-512.))*.44;
    }else ink*=1.+.38*pulse;
   }
   if(p.y>451.&&p.y<544.){
    bool rate=p.x>574.;
    float cell=(p.x-(rate?620.:60.))/(rate?43.:38.);
    int col=int(floor(cell));
    if(cell>=0.&&col<(rate?6:13)){
     float code=rate?fps[min(col,5)]:points[col];
     if(code>=0.){
      vec2 q=vec2((code*64.+32.+(fract(cell)-.5)*(rate?43.:38.))/1024.,1.-(695.+p.y-496.)/768.);
      float glyph=textureGrad(marks,q,gradX,gradY).r;
      ink.r+=glyph;
     }
    }
   }
   color+=ink.r*vec3(1.12,1.18,1.22)+ink.g*gold*1.12+ink.b*ice*.97;
   alpha=mix(alpha,1.,clamp(ink.r+ink.g+ink.b,0.,1.));
  }
  gl_FragColor=vec4(color*gain,alpha*fade*cardAlpha);
  #include <colorspace_fragment>
 }`;

export function createCard(parent,shared){
 const canvas=document.createElement('canvas');
 canvas.width=1024;canvas.height=768;
 const marks=new T.CanvasTexture(canvas);
 const uniforms={...shared,marks:{value:marks},points:{value:new Float32Array(13)},fps:{value:new Float32Array(6)},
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
 let lastStage,lastActor,lastChapter,lastCount=Symbol(),lastRate=Symbol();
 return ({card,turn=0,waiting,mode,canTurn,reducedMotion,info={}})=>{
  mesh.visible=card>.002;
  if(!mesh.visible)return;
  const stage=text(info.stage,'全息舞台'),actor=text(info.actor,'—'),chapter=text(info.chapter,'序章');
  if(stage!==lastStage||actor!==lastActor||chapter!==lastChapter){
   paintAtlas(canvas,stage,actor,chapter);marks.needsUpdate=true;
   lastStage=stage;lastActor=actor;lastChapter=chapter;
  }
  if(!Object.is(info.count,lastCount)){lastCount=info.count;digits(uniforms.points.value,info.count,false);}
  if(!Object.is(info.fps,lastRate)){lastRate=info.fps;digits(uniforms.fps.value,info.fps,true);}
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
