import {paintSpread} from './intro-art.js';
import * as T from '../../../vendor/three/build/three.module.min.js';

const PI=Math.PI,TAU=2*PI;
const boardWidth=1.28,boardDepth=1.54;
const smooth=(v,a,b)=>{const t=T.MathUtils.clamp((v-a)/(b-a),0,1);return t*t*(3-2*t);};

// Red carries the engraved front, green the compass chart and blue the
// companion lunar chart. Shared vellum borders write green and blue at once.
function engravings(){
 const canvas=document.createElement('canvas');canvas.width=640;canvas.height=768;
 const g=canvas.getContext('2d');
 g.fillStyle='#000';g.fillRect(0,0,640,768);
 g.translate(320,384);
 g.globalCompositeOperation='lighter';g.lineCap=g.lineJoin='round';
 const gold='#f00',paper='#0ff',compass='#0f0',lunar='#00f';
 function stroke(brush,w){
  g.lineWidth=w;g.strokeStyle=brush;g.stroke();
 }
 function arc(r,w,brush,a=0,b=TAU,x=0,y=0){
  g.beginPath();g.arc(x,y,r,a,b);stroke(brush,w);
 }
 function polygon(vertices,w,brush,close=true){
  g.beginPath();vertices.forEach(([x,y],i)=>{if(i===0)g.moveTo(x,y);else g.lineTo(x,y);});
  if(close)g.closePath();
  stroke(brush,w);
 }
 function line(x,y,u,v,w,brush){polygon([[x,y],[u,v]],w,brush,false);}
 function star(x,y,r,n,w,brush,angle=0){
  polygon(Array.from({length:n*2},(_,i)=>{
   const k=i*PI/n+angle,s=i%2?r*.29:r;
   return [x+Math.cos(k)*s,y+Math.sin(k)*s];
  }),w,brush);
 }
 function border(d,w,brush){
  const a=320-d,b=384-d,t=32;
  polygon([[a-t,-b],[a,-b+t],[a,b-t],[a-t,b],[-a+t,b],[-a,b-t],[-a,-b+t],[-a+t,-b]],w,brush);
 }
 for(const [inset,w] of [[28,3.5],[36,1.2],[45,2.2],[63,.8]])border(inset,w,gold);
 for(const [inset,w] of [[22,2],[32,1.3],[40,1.6]])border(inset,w,paper);
 for(const h of [-1,1])for(const k of [-1,1]){
  g.save();g.scale(h,k);
  const ornament=(x,y,ink)=>{
   g.save();g.translate(x,y);
   for(let j=0;j<2;j++){
    polygon([[0,0],[-124,0],[-74,-11],[-41,-11],[-15,-34],[-9,-66]],2,ink,false);
    arc(16,1.7,ink,PI*.5,PI*2,-68,-17);
    line(-90,-34,-33,-34,1.5,ink);
    g.transform(0,1,1,0,0,0);
   }
   star(-52,-52,18,4,1.8,ink);
   g.restore();
  };
  ornament(257,321,gold);ornament(279,344,paper);
  for(let i=0;i<31;i++)line(269,i*9.1,i%5?273:280,i*9.1,1.4,gold);
  g.restore();
 }
 for(const [r,w] of [[95,1.7],[125,2],[147,2],[150,1.2],[178,4],[199,1.2],[220,1.5],[226,3],[239,1]])arc(r,w,gold);
 for(let i=0;i<144;i++){
  g.rotate(TAU/144);
  line(182,0,i%12?i%3?189:194:198,0,i%12?1.5:3,gold);
  if(i%12===0){
   polygon([[193,0],[210,-9],[222,0],[210,9]],2.3,gold);
   star(210,0,6,4,1.7,gold);
   arc(66,1.8,gold,-PI*.57,PI*.57,88,0);
   if(i%36===0){
    polygon([[227,-18],[292,0],[227,18],[251,0]],2,gold);
    line(215,0,270,0,2,gold);
   }
  }
 }
 star(0,0,171,8,3.3,gold);
 star(0,0,124,8,2,gold,PI*.125);
 for(let i=0;i<2;i++){
  g.rotate(PI);
  polygon([[-40,318],[0,293],[40,318],[0,340]],2.4,gold);
  line(-113,318,113,318,1.6,gold);
  star(0,317,15,4,2,gold);
 }
 // The chart packs a celestial grid, lunar phases, a reticle and two
 // isolated constellations on the interior. Stroke widths account for
 // mipmap filtering at the shallow angle of the opened leaves.
 for(const [r,w] of [[191,2],[215,2.7],[234,4.6],[243,1.8]])arc(r,w,paper);
 for(const [r,w] of [[38,2.4],[79,2],[117,2],[139,3.2],[145,1.9]])arc(r,w,compass);
 for(let i=0;i<96;i++){
  g.rotate(TAU/96);
  line(216,0,i%8?i%2?224:228:236,0,i%8?2.1:4.3,paper);
  if(i%8===0){
   line(65,0,179,0,1.4,'#00a600');
   star(188,0,13,4,3.1,paper);
   if(i%24===0)polygon([[225,0],[266,-9],[291,0],[266,9]],2.8,paper);
  }
 }
 g.save();g.rotate(-.33);
 for(const w of [64,132]){
  g.beginPath();g.ellipse(0,0,w,191,0,0,TAU);stroke('#00a000',2.4);
  g.beginPath();g.ellipse(0,0,191,w,0,0,TAU);stroke('#00a000',2.4);
 }
 g.restore();
 star(0,0,167,4,3.8,compass);star(0,0,91,8,2.6,compass,PI/8);
 // The facing leaf traces an inclined lunar orbit. Turning a physical
 // sheet swaps charts without ever swapping its printed texture midair.
 g.save();g.rotate(-.48);
 for(const [r,q] of [[136,38],[152,54],[164,84],[179,119]]){
  g.beginPath();g.ellipse(0,0,r,q,0,0,TAU);stroke('#0000ac',2.8);
 }
 arc(59,3.7,lunar);arc(71,2.2,lunar);
 for(let i=0;i<6;i++){
  g.rotate(TAU/6);
  arc(12,3,lunar,0,TAU,121,0);arc(4,6,lunar,0,TAU,121,0);
 }
 g.restore();g.save();g.rotate(.37);
 g.fillStyle=lunar;
 g.beginPath();g.arc(0,0,49,PI*.34,PI*1.66);
 g.arc(23.6,0,43,PI*1.5,PI*.5,true);g.fill();
 star(26,-1,20,4,3.8,lunar);
 for(let i=0;i<48;i++){
  g.rotate(TAU/48);
  line(72,0,i%4?80:93,0,2.2,lunar);
 }
 g.restore();
 for(let i=0;i<2;i++){
  g.rotate(PI);
  for(let j=-4;j<=4;j++){
   const x=j*40,y=309;
   if(!j)star(x,y,18,4,3.8,paper);
   else{
    arc(10,2.2,paper,0,TAU,x,y);
    g.beginPath();g.arc(x,y,9,-PI/2,PI/2);
    g.ellipse(x,y,Math.abs(j)*2,9,0,PI/2,-PI/2,j<0);
    g.fillStyle=paper;g.fill();
   }
  }
  for(const y of [284,333]){
   line(-132,y,132,y,1.8,paper);
   for(const side of [-1,1])star(140*side,y,5,4,1.7,paper);
  }
 }
 let seed=881;
 const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
 for(let i=0;i<159;i++){
  const x=rand()*508-254,y=rand()*540-270;
  if(Math.hypot(x,y)>205&&Math.hypot(x,y)<252)continue;
  arc(1+rand()*1.65,1.5,'#00d9d9',0,TAU,x,y);
 }
 for(let i=0;i<4;i++){
  g.save();g.scale(i%2?1:-1,i<2?1:-1);
  const stars=[[86,262],[128,240],[159,228],[195,212],[184,170],[214,144],[246,170],[259,101],[244,77]];
  polygon(stars,2.8,paper,false);
  for(const [x,y] of stars){
   arc(3.2,4.5,paper,0,TAU,x,y);
   if(x===195||y===101)star(x,y,14,4,2.5,paper);
  }
  g.restore();
 }
 return new T.CanvasTexture(canvas);
}

// Each board and the barrel hinge are one batch. Material codes are constant
// over each triangle, including the bevels and raised metal fittings.
function binding(side){
 const positions=[],codes=[],uv=[];
 function tri(a,b,c,id){
  for(const p of [a,b,c]){
   positions.push(...p);codes.push(id);uv.push((side*p[0]-.024)/boardWidth,.5-p[2]/boardDepth);
  }
 }
 function quad(a,b,c,d,id){tri(a,b,c,id);tri(a,c,d,id);}
 function barrel(y,z0,z1,r,id,n=18){
  const p=(a,z)=>[Math.cos(a)*r,y+Math.sin(a)*r,z];
  for(let i=0;i<n;i++){
   const a=i*TAU/n,b=(i+1)*TAU/n;
   quad(p(a,z0),p(b,z0),p(b,z1),p(a,z1),id);
   tri([0,y,z0],p(b,z0),p(a,z0),id);tri([0,y,z1],p(a,z1),p(b,z1),id);
  }
 }
 function block(x,y,z,w,h,d,bevel,id,outer=id,inner=id){
  const corner=Math.min(.042,d*.18,w*.18);
  function outline(py,r){
   const a=w*.5-r,b=d*.5-r,t=Math.min(corner,Math.min(a,b)*.9);
   return [[a-t,-b],[a,-b+t],[a,b-t],[a-t,b],[-a+t,b],[-a,b-t],[-a,-b+t],[-a+t,-b]]
    .map(([u,v])=>[x+u,py,z+v]);
  }
  const rings=[outline(y-h*.5,bevel),outline(y-h*.5+bevel,0),outline(y+h*.5-bevel,0),outline(y+h*.5,bevel)];
  for(let i=0;i<8;i++){
   const j=(i+1)%8;
   for(let k=0;k<3;k++)quad(rings[k][i],rings[k+1][i],rings[k+1][j],rings[k][j],id);
   tri([x,y-h/2,z],rings[0][i],rings[0][j],outer);
   tri([x,y+h/2,z],rings[3][j],rings[3][i],inner);
  }
 }
 function stone(x,y,z,r,depth,id,n){
  const p=(t,k)=>[x+r*Math.cos(t)*k,y-depth*(1-k),z+r*Math.sin(t)*1.23*k];
  for(let i=0;i<n;i++){
   const a=TAU*i/n,b=TAU*(i+1)/n,c=(a+b)/2;
   tri(p(a,1),p(b,1),p(c,.52),id);
   tri(p(b,1),p(b+PI/n,.52),p(c,.52),id);
   tri(p(c,.52),p(b+PI/n,.52),[x,y-depth*.65,z],id);
  }
 }
 if(!side){
  barrel(-.061,-.787,.787,.066,0,24);
  for(let i=-3;i<=3;i++){
   const pos=i*.248;
   barrel(-.061,pos-.037,pos+.037,.073,1,20);
   barrel(-.061,pos-.015,pos+.015,.075,4,20);
  }
 }else{
  const mid=side*(.024+boardWidth*.5);
  block(mid,-.136,0,boardWidth,.068,boardDepth,.012,0,3);
  block(mid,-.136,0,boardWidth+.003,.012,boardDepth+.003,.003,1);
  block(mid,-.096,0,boardWidth-.026,.018,boardDepth-.03,.005,1);
  block(mid-side*.009,-.052,0,1.188,.078,1.426,.005,2,2,5);
  for(const x of [side*.111,side*1.21])for(const z of [-.681,.681]){
   block(x,-.174,z,.11,.016,.101,.005,1);
   stone(x,-.182,z,.026,.023,4,6);
  }
  for(const z of [-.31,.31])block(side*1.271,-.124,z,.09,.13,.144,.009,1);
  for(const [r,width] of [[.342,.009],[.469,.006]]){
   const p=(angle,dr,dy)=>[mid+(r+dr)*Math.cos(angle),-.169-dy,(r+dr)*Math.sin(angle)];
   for(let i=0;i<64;i++){
    const a=i*TAU/64,b=(i+1)*TAU/64;
    quad(p(a,-width,0),p(b,-width,0),p(b,0,.014),p(a,0,.014),1);
    quad(p(a,0,.014),p(b,0,.014),p(b,width,0),p(a,width,0),1);
   }
  }
  stone(mid,-.171,0,.158,.056,1,12);
  stone(mid,-.183,0,.121,.084,4,8);
 }
 const g=new T.BufferGeometry();
 g.setAttribute('position',new T.Float32BufferAttribute(positions,3));
 g.setAttribute('part',new T.Float32BufferAttribute(codes,1));
 g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));g.computeVertexNormals();
 return g;
}

const bindVertex=`
 attribute float part;
 varying vec2 coord;
 varying vec3 normalV,eye,pos;
 varying float kind;
 void main(){
  kind=part;coord=uv;pos=position;
  normalV=normalMatrix*normal;
  vec4 mv=modelViewMatrix*vec4(position,1.);
  eye=-mv.xyz;gl_Position=projectionMatrix*mv;
 }`;
const bindFragment=`
 varying vec2 coord;
 varying vec3 normalV,eye,pos;
 varying float kind;
 uniform sampler2D relief;
 uniform vec3 ice,gold,violet;
 uniform float fade,gain,clock;
 void main(){
  vec3 n=normalize(normalV)*(gl_FrontFacing?1.:-1.),v=normalize(eye);
  float gloss=pow(max(0.,dot(n,normalize(v+vec3(-.58,.86,.67)))),14.);
  float rim=pow(1.-clamp(dot(v,n),0.,1.),3.);
  vec3 r=reflect(-v,n);
  float stria=.5+.5*sin(13.*r.y+6.*r.x-5.*r.z);
  float slit=pow(max(0.,stria),12.);
  float weave=fract(52.982*fract(dot(pos.xy+pos.zz,vec2(17.75,54.31))))-.5;
  vec3 brass=gold*(.15+.4*stria+.58*rim+1.25*gloss+1.44*slit)+vec3(.037,.012,0.);
  vec3 leather=vec3(.006,.014,.037)+violet*.054*(gloss+rim)+weave*.004;
  vec3 color=leather;
  if(kind>.5&&kind<1.5)color=brass;
  else if(kind>1.5&&kind<2.5){
   float t=pos.y*1360.+.8*sin(pos.x*14.+pos.z*17.);
   float lines=.48+.12*sin(t)/(1.+.35*fwidth(t))+.065*cos(t*.61);
   color=gold*(.72*lines+.13*stria+.2*gloss)+.036*ice;
  }else if(kind>2.5&&kind<3.5){
   vec3 m=texture2D(relief,coord).rgb;
   float shade=smoothstep(.0,.14,min(coord.x,1.-coord.x));
   float d=length((coord-.5)*vec2(640.,768.));
   float enamel=1.-smoothstep(1.,5.,abs(d-210.));
   vec3 inlay=mix(gold,ice,enamel)*(.24+.48*gloss+.69*stria+.72*enamel);
   color=leather+vec3(.005,.011,.03)*shade+inlay*m.r;
  }else if(kind>4.5){
   vec2 q=(coord-.5)*vec2(1.076,1.08)+.5;
   float mask=texture2D(relief,q).g;
   float stamp=smoothstep(.01,.65,mask);
   color=mix(vec3(.192,.084,.046),vec3(.513,.336,.187),smoothstep(.04,.36,coord.x));
   color=mix(color,vec3(.062,.018,.007),stamp*.92);
  }else if(kind>3.5)color=mix(violet,ice,.46+.41*r.y)*(.26+.88*rim+gloss+.88*slit+.23*stria);
  gl_FragColor=vec4(color*gain,fade);
  #include <colorspace_fragment>
 }`;

function leaves(){
 // Four leaves cross the gutter as the cover opens. The next one is reserved
 // for the interactive turn. A final sheet stays on the right throughout.
 const sheet=new T.PlaneGeometry(1,1,26,8);
 const g=new T.InstancedBufferGeometry();
 g.index=sheet.index;g.attributes=sheet.attributes;g.instanceCount=6;
 return g;
}
const sheetVertex=`
 uniform float opening,cover,turn,sway;
 varying vec2 coord;
 varying float fold,variant;
 varying vec3 pos;
 void main(){
  float i=float(gl_InstanceID);
  // Clamp the fan to the actual space between both boards. Earlier
  // leaves would otherwise overtake the cover while it is still moving.
  float raw=i<4.?smoothstep(.12+i*.073,.705+i*.073,opening):i<5.?turn:0.;
  float f=raw*cover;
  float a=cover*mix(.058,3.08359,raw);
  float u=uv.x,v=uv.y;
  float arc=sin(f*3.1415926),lift=.13*arc;
  // Integrate the bending angle along the sheet so its arc length
  // stays constant. The tip trails the hinge, then flattens on landing.
  float bend=arc*(1.74+.17*cos(3.*v))+1.e-4;
  float x=.042+1.205*sin(bend*u)/bend;
  float z=(.5-v)*(1.418-.002*i);
  float edge=sin(3.1415926*u);
  float y=.009+.0026*mix(5.-i,i,f)+.045*edge+.013*sin(u*6.283185);
  float curl=1.205*(cos(bend*u)-1.)/bend+lift*edge*(1.+.43*sin(v*5.+sway))+arc*(v-.5)*u*.116;
  pos=vec3(cos(a)*x-sin(a)*curl,y+x*sin(a)+cos(a)*curl,z+.012*arc*sin(u*4.));
  variant=mod(i,2.);fold=arc;coord=vec2(u,v);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(pos,1.);
 }`;
const sheetFragment=`
 varying vec2 coord;
 varying float fold,variant;
 varying vec3 pos;
 uniform float clock,fade,gain;
 uniform vec3 ice,gold,violet;
 uniform sampler2D relief,spread;
 uniform float printed;
 void main(){
  vec3 n=normalize(cross(dFdx(pos),dFdy(pos)));
  float diffuse=.6+.4*abs(dot(n,normalize(vec3(-.46,1.,.4))));
  float gutter=smoothstep(0.,.28,abs(pos.x));
  vec2 p=(coord-.5)*vec2(640.,768.);
  float d=length(p);
  float azimuth=atan(p.y,p.x);
  float edge=min(min(coord.x,1.-coord.x),min(coord.y,1.-coord.y));
  float bevel=1.-smoothstep(.001,.009,edge);
  float grain=fract(52.982*fract(dot(coord,vec2(145.,235.))))-.5;
  float side=gl_FrontFacing?0.:1.;
  vec2 maps=texture2D(relief,coord).gb;
  float starfield=mix(maps.x,maps.y,variant);
  float ink=smoothstep(.015,.58,starfield);
  float goldEdge=1.-smoothstep(1.1,3.4,abs(d-242.));
  float portal=1.-smoothstep(237.,243.,d);
  float halo=exp(-abs(d-141.)*.057);
  float rift=exp(-d*.012);
  vec3 tint=mix(ice,violet,side);
  // Sepia vellum around a dark enamel planisphere. Local light falls
  // towards the corners and a broad shadow follows the binding.
  vec3 paper=mix(vec3(.249,.121,.058),vec3(.648,.484,.292),.25+gutter*.63);
  paper*=.87+.081*sin(11.*coord.x)+.11*sin(4.*coord.y);
  paper=mix(paper,vec3(.06,.014,.006),ink*.96);
  vec3 field=mix(vec3(.003,.016,.035),vec3(.017,.01,.046),side);
  field+=tint*(.026*halo+.135*rift+.016*fold);
  float glint=.5+.5*sin(azimuth*4.+clock*.92);
  vec3 line=mix(gold,tint,.2+.66*smoothstep(146.,210.,d));
  field+=ink*line*(.34+.32*glint+.68*rift);
  field+=gold*goldEdge*.82;
  paper=mix(paper,field,portal);
  if(printed>.5){
   vec2 uv=vec2(mix(coord.x,1.-coord.x,side),coord.y);
   vec4 print=texture2D(spread,vec2(.5*(uv.x+1.-variant),uv.y));
   paper=mix(paper,print.rgb,print.a);
   float sheen=exp(-abs(coord.x-.43-.67*fold)*14.);
   paper+=gold*fold*sheen*.53;
  }
  paper*=diffuse*(.5+.5*gutter)*(1.+.05*grain);
  paper+=gold*bevel*.28;
  gl_FragColor=vec4(paper*gain,fade);
  #include <colorspace_fragment>
 }`;

export function createBinding(root,shared){
 const coverGroup=new T.Group();coverGroup.name='Astrolabe binding';root.add(coverGroup);
 // Allocate the texture before StageSet inventories GPU resources.
 const paper=document.createElement('canvas');
 paper.width=1024;paper.height=608;
 const spread=new T.CanvasTexture(paper);spread.colorSpace=T.SRGBColorSpace;
 let lastPages,lastArtwork;
 const uniforms={...shared,printed:{value:0},spread:{value:spread},relief:{value:engravings()},opening:{value:0},cover:{value:0},turn:{value:0},sway:{value:0}};
 const make=(vertexShader,fragmentShader)=>{
  const mat=new T.ShaderMaterial({uniforms,vertexShader,fragmentShader,depthWrite:true,
   transparent:true,side:T.DoubleSide,toneMapped:false});
  mat.forceSinglePass=true;
  return mat;
 };
 const bindingMat=make(bindVertex,bindFragment);
 const [left,right,spine]=[-1,1,0].map((side,i)=>{
  const mesh=new T.Mesh(binding(side),bindingMat);
  mesh.name=['Left board','Right board','Spine'][i];mesh.renderOrder=51+i;
  coverGroup.add(mesh);return mesh;
 });
 const pages=new T.Mesh(leaves(),make(sheetVertex,sheetFragment));
 pages.frustumCulled=false;pages.name='Hinged leaves';pages.renderOrder=54;coverGroup.add(pages);
 return ({book,turn,reducedMotion,config={}})=>{
  const {pages:content,artwork}=config;
  uniforms.printed.value=content?.length?1:0;
  if(content?.length&&(lastPages!==content||lastArtwork!==artwork)){
   paintSpread(paper,config);
   spread.needsUpdate=true;
   lastPages=content;lastArtwork=artwork;
  }
  const open=reducedMotion?1:smooth(book,.12,.51);
  const settle=reducedMotion?0:Math.sin(open*PI);
  const end=reducedMotion?0:smooth(book,.92,1.);
  const t=shared.clock.value;
  coverGroup.position.set(-.654*(1-open),1.22-.594*open-.16*end-.081*settle+.012*Math.sin(t*1.7),.04);
  coverGroup.scale.setScalar(1-.048*settle);
  coverGroup.rotation.set(1.395-(content?.length ? .73 : 1.058)*open+.11*end,-.34*(1-open)+.026*Math.sin(t*.8),.09*settle,'YXZ');
  left.rotation.z=-PI+(PI-.052)*open;
  right.rotation.z=.052*open;
  spine.rotation.z=(1-open)*.9;
  pages.visible=open>.073;
  uniforms.cover.value=open;
  uniforms.opening.value=reducedMotion?1:smooth(book,.145,.55);
  uniforms.turn.value=reducedMotion?(turn>=.5?1:0):turn;
  uniforms.sway.value=.38*t;
 };
}
