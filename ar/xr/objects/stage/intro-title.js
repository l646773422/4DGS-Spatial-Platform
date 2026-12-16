import * as T from '../../../vendor/three/build/three.module.min.js';
import {softGlowGLSL} from './soft-glow.js';
import {additive} from './lens.js';
import {WIDTH,HEIGHT,COUNT,sampleTitle} from './intro-type.js';
export {prepareFont} from './intro-type.js';

// A shallow cylindrical inscription, with real depth between the polished
// face, inset shoulder and reflected edge. The surround shines behind it.
const common=`
 uniform vec3 ice,amethyst,gold;
 uniform float progress,fade,gain,still,seconds;
 const vec2 span=vec2(3.12,3.12*448./1536.);
 vec3 letter(vec2 coords){
  vec2 p=(coords-.5)*span;
  return vec3(p,-.081*p.x*p.x);
 }`;
const display=softGlowGLSL+`
 vec3 outputRGB(vec3 color){
  vec3 c=max(color*gain,vec3(0.));
  // Renderer variants share the same linear palette. Roll off only the
  // display-referred variant, retaining super-white light in the HDR buffer.
  float ldr=step(.3,linearToOutputTexel(vec4(.25)).r);
  vec3 compressed=min(c,vec3(.75))+.25*(1.-exp(-max(c-.75,vec3(0.))*4.));
  return linearToOutputTexel(vec4(mix(c,compressed,ldr),1.)).rgb;
 }`;

const plateVertex=common+`
 varying vec2 coords;
 varying float recess;
 void main(){
  coords=uv;
  recess=position.z;
  vec3 p=letter(uv);
  p.z-=recess*.018;
  p.y-=recess*.003;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
 }`;
const plateFragment=common+display+`
 varying vec2 coords;
 varying float recess;
 uniform sampler2D atlas;
 uniform float subWidth;
 float diamond(vec2 p,vec2 size){
  vec2 v=abs(p)/size;
  return 1.-smoothstep(.65,1.15,v.x+v.y);
 }
 void main(){
  vec2 uv=vec2(coords.x,1.-coords.y);
  float d=(texture2D(atlas,uv).r*255.-128.)/6.;
  bool sub=uv.y>.66;
  vec2 slope=vec2(dFdx(d),dFdy(d));
  float fx=max(length(slope),.72);
  float h=sub?(358.-448.*uv.y)/57.+.5:(165.-448.*uv.y)/245.+.5;
  float wave=uv.x-.082*(h-.5);
  float sweep=mix(-.21,1.21,smoothstep(.434,.946,progress));
  float shine=exp(-abs(wave-sweep)*14.)*(1.-still)*(1.-smoothstep(.85,.93,progress));
  float start=.427+.104*uv.x+(sub?.097:0.);
  float resolve=smoothstep(start,start+.184,progress);
  #ifdef CORONA
   float haze=softGlow(d*.29)*smoothstep(-21.,-6.,d);
   float bloom=resolve*haze*(.143+.28*shine);
   // A fine brass fillet, tapered to a four-point star, flanks the subtitle.
   vec2 p=vec2(abs(uv.x-.5),(.7991-uv.y)*.29167);
   float x0=.5*subWidth+.021;
   float x1=.376;
   float rail=clamp((p.x-x0)/max(.001,x1-x0),0.,1.);
   float leaf=smoothstep(x0,x0+.024,p.x)*(1.-smoothstep(x1-.01,x1,p.x));
   float light=exp(-abs(p.y)*1390.)*leaf*(1.-.82*rail);
   vec2 star=p-vec2(x0+.012,0.);
   light+=diamond(star,vec2(.015,.00145))+diamond(star,vec2(.0025,.0072));
   light+=.245*exp(-length(star)*167.);
   light*=subWidth>0.?smoothstep(.53,.79,progress):0.;
   vec3 radiance=mix(ice,amethyst,uv.x)*bloom+gold*light*1.55;
   gl_FragColor=vec4(outputRGB(radiance),fade);
  #else
   float edge=1.-smoothstep(.18,.95+fx,d);
   float aa=max(.65,.54*fx);
   float coverage=smoothstep(-aa,aa,d+min(.26*fx,.88)+(sub?.26:0.));
   vec3 blue=mix(ice,amethyst,clamp(uv.x*.89+.12*(1.-h),0.,1.));
   vec3 face;
   if(recess>.5){
    face=blue*(recess>1.5?.048:.24)+gold*edge*.058;
    coverage*=.86;
   }else{
    // Grazing reflection on the raised lip, cut into cool enamel.
    float bevel=1.-smoothstep(.24,3.85,d);
    float rim=clamp(dot(slope,vec2(.34,-.94))/fx,-1.,1.);
    float sky=h+.19*(uv.x-.5)+.10*cos(uv.x*6.3);
    float glint=exp(-abs(sky-.64)*12.);
    float horizon=smoothstep(.394,.56,sky);
    vec3 metal=mix(blue*.48+vec3(.15,.18,.26),vec3(.81,.92,1.08),horizon);
    metal=mix(metal,gold*.88,.54*(1.-smoothstep(-.11,.25,sky)));
    metal+=glint*gold*.55;
    vec3 lip=mix(blue*.28,gold*1.47,smoothstep(-.57,.61,rim));
    metal=mix(metal,lip,bevel*.77);
    face=sub?mix(gold,vec3(1.3,1.2,1.1),.22)*(.82+.23*rim):metal;
    face+=shine*(.34+glint+edge*.57)*gold*.76;
   }
   gl_FragColor=vec4(outputRGB(face),coverage*resolve*fade);
  #endif
 }`;

const cometVertex=common+`
 uniform float focal,fromFolio;
 varying vec3 tint;
 varying float energy,sharp;
 float hash(float s){return fract(s*819.3791+fract(s*41.83)*47.983);}
 void main(){
  float seed=position.z,a=hash(seed),b=hash(seed+.47),h=hash(seed*.29);
  vec3 goal=letter(position.xy);
  float order=.087*position.x+.074*b;
  float travel=smoothstep(.056+order,.377+order,progress);
  float launch=smoothstep(.0,.23,progress+.17*seed);
  float lane=floor(seed*6.);
  float side=mod(lane,2.)*2.-1.;
  // Six luminous streams rise out of the book. The spread in Z deliberately
  // remains visible as they sweep around the viewer's convergence plane.
  float phase=(a*.76+progress*.79)*6.28318+lane*1.02;
  float radius=(.52+1.27*a)*launch;
  float haze=(h-.5)*(.085+.21*a);
  vec3 source=vec3(side*radius*(.75+.26*cos(phase)),radius*.45*sin(phase)+haze-.29*(1.-launch),
   -1.04+radius*(.26+.60*cos(phase))+haze);
  // Reconstruct the physical card perimeter in title-holder coordinates.
  // Stagger the release, then split into the six existing comet streams.
  float u=a*4.;
  vec2 edge=u<1.?vec2(u,0.):u<2.?vec2(1.,u-1.):u<3.?vec2(3.-u,1.):vec2(0.,4.-u);
  vec3 frame=vec3(.54,.30,-.22)+vec3((edge-.5)*vec2(1.48,.90),.0);
  frame+=vec3(b-.5,h-.5,a-.5)*.057;
  float lift=smoothstep(.003,.3+order,progress);
  source=mix(source,frame,fromFolio*(1.-lift));
  vec3 p=mix(source,goal,travel);
  float bend=4.*travel*(1.-travel);
  p.yz+=bend*vec2(.22*side*sin(phase),.59*cos(phase));
  float scatter=smoothstep(.85,1.,progress)*(1.-fade);
  p+=(scatter*scatter)*vec3((a-.5)*4.,(h-.5)*2.,2.*b-1.);
  p.z+=.009+.014*h;
  vec4 mv=modelViewMatrix*vec4(p,1.);
  gl_Position=projectionMatrix*mv;
  sharp=1.-step(.036,fract(seed*6.));
  float tail=1.-smoothstep(.532,.746,progress);
  float extent=mix(.013,.005+.0028*tail,travel)*(.7+.86*a)+.044*sharp;
  gl_PointSize=clamp(extent*focal/max(.1,-mv.z),1.35,25.);
  float track=.85+.15*sin(a*17.+seconds*2.3);
  float spark=exp(-abs(position.x-mix(-.21,1.21,smoothstep(.434,.946,progress)))*26.);
  energy=track*(tail+spark*sharp*1.77+scatter*.75)*mix(smoothstep(.0,.086,progress),.28+.72*lift,fromFolio);
  tint=mix(mix(ice,amethyst,b),gold,step(.695,a));
 }`;
const cometFragment=common+display+`
 varying vec3 tint;
 varying float energy,sharp;
 void main(){
  vec2 q=abs(2.*gl_PointCoord-1.);
  float r2=dot(q,q);
  float hot=softGlow(sqrt(r2)*mix(3.2,8.,sharp))*(1.-smoothstep(.72,1.,r2));
  float rays=sharp*exp(-min(q.x,q.y)*23.)*(1.-smoothstep(.02,1.,max(q.x,q.y)));
  float alpha=fade*energy*clamp(hot+rays*.87+.11*exp(-r2*3.),0.,1.);
  gl_FragColor=vec4(outputRGB(tint*tint*1.23+hot*(.12+.38*sharp)),alpha);
 }`;

// Send the three offset layers as one indexed strip batch, back to front.
// Angular segments keep the SDF and incoming glyph particles co-located.
function plate(layers){
 const pos=[],uv=[],index=[];
 for(let layer=layers-1;layer>=0;layer--){
  for(let i=0;i<=64;i++){
   const a=pos.length/3,x=i/64;
   if(i!==64)index.push(a,a+2,a+1,a+1,a+2,a+3);
   pos.push(x-.5,-.5,layer,x-.5,.5,layer);
   uv.push(x,0,x,1);
  }
 }
 const g=new T.BufferGeometry();
 g.setIndex(index);
 g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
 g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
 return g;
}

const palette=['#89edff','#bd9aff','#ffe3ac'];
export function createTitle(group){
 let sample=sampleTitle(),disposed=false;
 const holder=new T.Group();
 holder.name='Lumina inscription';
 holder.position.set(0,1.29,.36);
 group.add(holder);
 const atlas=new T.DataTexture(sample.data,WIDTH,HEIGHT,T.RedFormat);
 atlas.name='Glyph distance field';
 atlas.minFilter=atlas.magFilter=T.LinearFilter;
 atlas.needsUpdate=true;
 const uniforms={
  atlas:{value:atlas},subWidth:{value:sample.subtitleWidth},
  fromFolio:{value:0},progress:{value:0},fade:{value:0},seconds:{value:0},still:{value:0},
  gain:{value:1},focal:{value:640},
  ice:{value:new T.Color(palette[0])},amethyst:{value:new T.Color(palette[1])},gold:{value:new T.Color(palette[2])}
 };
 function place(obj,name,order){
  obj.name=name;
  obj.renderOrder=order;
  obj.frustumCulled=false;
  holder.add(obj);
  return obj;
 }
 const planes={uniforms,vertexShader:plateVertex,fragmentShader:plateFragment,
  side:T.DoubleSide,forceSinglePass:true,transparent:true,depthWrite:false};
 const glow=place(new T.Mesh(plate(1),new T.ShaderMaterial({...planes,...additive,defines:{CORONA:1}})),'Radiant filigree',70);
 const face=place(new T.Mesh(plate(3),new T.ShaderMaterial(planes)),'Carved inscription',71);
 const positions=new T.BufferAttribute(sample.particles.slice(),3);
 const geometry=new T.BufferGeometry();
 geometry.setAttribute('position',positions);
 const dust=place(new T.Points(geometry,new T.ShaderMaterial({
  ...additive,uniforms,vertexShader:cometVertex,fragmentShader:cometFragment
 })),'Assembly trails',72);
 const viewport=new T.Vector4();
 dust.onBeforeRender=(renderer,scene,camera)=>{
  renderer.getCurrentViewport(viewport);
  uniforms.focal.value=.5*viewport.w*camera.projectionMatrix.elements[5];
 };
 let keyTitle=sample.title,keySubtitle=sample.subtitle,keyLogo;
 let c0=palette[0],c1=palette[1],c2=palette[2];
 return {
  update({config={},time=0,title=0,titleAlpha=1,gain=1,reducedMotion=false,quality='high'}){
   if(disposed)return;
   holder.visible=titleAlpha>.001&&gain>.001;
   if(!holder.visible)return;
   const logo=config.artwork?.get(config.logo);
   if(keyTitle!==config.title||keySubtitle!==config.subtitle||keyLogo!==logo){
    keyLogo=logo;
    keyTitle=config.title;keySubtitle=config.subtitle;
    const next=sampleTitle(config);
    if(next!==sample){
     sample=next;
     atlas.image.data=next.data;
     atlas.needsUpdate=true;
     positions.array.set(next.particles);
     positions.needsUpdate=true;
     uniforms.subWidth.value=next.subtitleWidth;
    }
   }
   const colors=config.colors??palette;
   if(c0!==colors[0])uniforms.ice.value.set(c0=colors[0]??palette[0]);
   if(c1!==colors[1])uniforms.amethyst.value.set(c1=colors[1]??palette[1]);
   if(c2!==colors[2])uniforms.gold.value.set(c2=colors[2]??palette[2]);
   uniforms.fromFolio.value=config.premiere?1:0;
   const p=reducedMotion?1:title;
   uniforms.seconds.value=time;
   uniforms.progress.value=p;
   uniforms.fade.value=titleAlpha;
   uniforms.still.value=reducedMotion?1:0;
   uniforms.gain.value=gain;
   glow.visible=face.visible=p>.427;
   const count=Math.round((quality==='lite'?2400:COUNT)*Math.max(0,Math.min(1,config.particles??1)));
   dust.visible=!reducedMotion&&sample.count>0&&count>0&&(p>0||config.premiere)&&(p<.946||titleAlpha<.999);
   if(dust.visible)geometry.setDrawRange(0,count);
  },
  dispose(){
   if(disposed)return;
   disposed=true;
   holder.removeFromParent();
   for(const child of holder.children){
    child.geometry.dispose();child.material.dispose();
   }
   holder.clear();
   atlas.dispose();
  }
 };
}
