import * as T from '../../../vendor/three/build/three.module.min.js';
import {weather} from './steppe-weather.js';
import {naturalLightGLSL} from './natural-light.js';

// Feather grass occupies the inner 8 m. Its roots do not bend, so the
// soft contact at each foot can be filtered once, even for a low camera.
export function rootShade(grass,sun){
 const size=512,scale=size/18,data=new Uint8Array(size*size);
 const {position,uv}=grass.geometry.attributes,p=new T.Vector3();
 grass.updateWorldMatrix(true,false);
 const length=Math.hypot(sun[0],sun[2]),dx=-sun[0]/length,dz=-sun[2]/length;
 for(let i=0;i<position.count;i++){
  if(uv.getY(i)>.01)continue;
  p.fromBufferAttribute(position,i).applyMatrix4(grass.matrixWorld);
  const x=(p.x+.064*dx)*scale+(size-1)/2,z=(p.z+.064*dz)*scale+(size-1)/2;
  for(let v=Math.ceil(z-6);v<=z+6;v++)for(let u=Math.ceil(x-6);u<=x+6;u++){
   const a=((u-x)*dx+(v-z)*dz)/6,b=((v-z)*dx-(u-x)*dz)/2.4;
   const w=Math.max(0,1-a*a-b*b),index=v*size+u;
   data[index]=Math.min(255,data[index]+54*w*w);
  }
 }
 const texture=new T.DataTexture(data,size,size,T.RedFormat);
 texture.magFilter=T.LinearFilter;
 texture.minFilter=T.LinearMipmapLinearFilter;
 texture.generateMipmaps=true;
 texture.needsUpdate=true;
 return texture;
}

export const steppeLight=weather+`
 uniform sampler2D clay,clayN,prairie,prairieN,aerial;
 vec3 fieldLight(vec3 n,vec3 atlas,float cloud){
  float light=max(.03,dot(n,sun));
  vec3 sky=steppeDiffuse()*(.24+.76*atlas.g);
  return (sky+amber*cloud*(.072+1.71*light))*(.46+.54*atlas.r);
 }
`;

// The wind and moving window have metre-scale footprints. Evaluate once
// on the authored pasture vertices, keeping contact and actor shadows sharp.
const fieldVertex=`
 #define STEPPE_PASTURE
 uniform vec3 sun;
 uniform vec4 theatreCues;
 uniform float lightLevel;
`+naturalLightGLSL+weather+`
 float windRing(){
  float d=(length(p.xz-uContactBody.xy)-gesture.x*4.7)*1.4;
  return gesture.x*exp2(-d*d);
 }
`;
const pasture=fieldVertex+`
 varying vec2 flow;
 vec3 bend(){
  flow=vec2((wave(p.xz,clock)+.84*windRing())*airMotion,groundWindow(p));
  return vec3(0.);
 }
`;

const grassFloor=`
 uniform sampler2D roots;
 varying vec2 flow;
 vec3 finishSurface(vec3 v,vec3 atlas){
  float r=length(p.xz),wind=flow.x;
  // Aerial red carries the dry patches, the grass tile supplies fine straw.
  // Both diffuse and normal detail follow the same warped coordinates.
  vec3 field=texture2D(aerial,p.xz*.036,2.4).rgb;
  vec2 tuft=tile*1.72+.025*field.rg;
  vec3 turf=texture2D(prairie,tuft).rgb;
  vec3 relief=texture2D(prairieN,tuft).rgb;
  float patchiness=field.r+.016*wind+.24*(turf.r-.08);
  #ifdef NOISE_LUT
   patchiness+=.023*(colourNoise(p.xz*vec2(.37,.84))-.5);
  #endif
  float dry=smoothstep(.091,.288,patchiness);
  vec3 leaves=mix(vec3(.072,.114,.051),vec3(.197,.189,.091),dry);
  leaves+=vec3(.063,.04,.017)*smoothstep(.098,.164,turf.r);
  leaves*=.64+.58*smoothstep(.03,.14,turf.r)+.126*wind;
  #ifdef STEPPE_DECK
   // The deck ends at 2.4 m. Its outer ring shares the exact pasture
   // material with Steppe so the radial mesh joint is invisible.
   float edge=r+1.65*(field.g-.12)+1.42*(turf.r-.08);
   float cover=max(smoothstep(1.17,2.32,edge),smoothstep(2.04,2.39,r));
   vec2 earth=tile*1.32;
   vec3 grain=texture2D(dataMap,earth).rgb;
   vec3 soil=texture2D(clay,earth).rgb*vec3(1.1,1.035,.955)*(.56+.44*grain.r);
   vec3 baseColour=mix(soil,leaves,cover);
   relief=mix(texture2D(clayN,earth).rgb,relief,cover);
   float bump=mix(.51,.31,cover);
  #else
   vec3 baseColour=leaves;
   float bump=.31;
  #endif
  vec3 n=bumpNormal(relief,bump);
  // One bilinear horizon lookup, shared with AO. The sun stays at 28°.
  float visible=.1+.9*smoothstep(-.038,.038,.48869219-atlas.b*horizonRange);
  float direct=flow.y*visible*(1.-.776*actorShade(p,sun,4.1));
  float light=max(.03,dot(n,sun));
  vec3 sky=steppeDiffuse()*(.36+.64*atlas.g);
  vec3 sunlit=vec3(1.,.881,.695)*direct*(.09+1.55*light);
  vec3 c=baseColour*(sky+sunlit)*(.46+.54*atlas.r);
  #ifdef STEPPE_DECK
   float lobe=max(0.,dot(n,normalize(v+sun)));
   lobe*=lobe;lobe*=lobe;
   c+=sunlit*(1.-cover)*.024*(1.-grain.g)*lobe;
  #endif
  c*=1.-(.14+.18*direct)*texture2D(roots,p.xz/18.+.5).r;
  vec3 haze=mix(vec3(.062,.107,.15),vec3(.206,.259,.168),lightLevel);
  c=mix(c,haze,.33*smoothstep(8.,21.8,r));
  return groundDancer(c,p.xz);
 }
`;

export const grassFloorSurface={colourNoise:true,bend:pasture,fragment:grassFloor};
export const deckSurface={...grassFloorSurface,fragment:'#define STEPPE_DECK\n'+grassFloor};

export const blades={double:true,bend:fieldVertex+`
 vec3 bend(){
  float strength=wave(p.xz,clock);
  float tip=tile.y;
  float dry=smoothstep(-.07,.21,paint.r-paint.g);
  vec3 root=vec3(.022,.051,.031);
  vec3 seed=mix(vec3(.154,.211,.096),vec3(.412,.314,.14),dry);
  float exposed=.23+.77*abs(dot(n0,sun));
  float light=groundWindow(p)*(.5+.62*exposed+.22*tip);
  vec3 leaf=mix(root,seed,tip*(1.32-.32*tip));
  paint=leaf*(steppeDiffuse()+vec3(1.,.87,.66)*light)*(.94+.07*strength*airMotion);
  vec3 wind=vec3(.055*strength,-.019*abs(strength),.021*strength);
  return tip*tip*airMotion*(wind+windRing()*vec3(.071,-.024,.026));
 }
`,fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  float vein=1.-smoothstep(.045,.23,abs(tile.x-.52));
  return paint*(.85+.19*vein+.1*tile.x)*(.76+.24*atlas.r);
 }
`};

export const stones={fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile*.34).rgb,.76);
  vec3 stone=texture2D(baseMap,tile*.34).rgb;
  float rough=texture2D(dataMap,tile*.34).g;
  float key=groundWindow(p)*(.21+.79*horizon(atlas));
  vec3 c=(paint*.76+stone*.63)*(fieldLight(n,atlas,key)+steppeDiffuse()*.22);
  return c+amber*key*ggx(n,v,sun,.38+rough*.49,normalVariance(n))*.11;
 }
`};
export const larch={fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  float band=rockNoise(tile*vec2(64.,4.1));
  vec3 n=bumpNormal(texture2D(bumpMap,tile).rgb,.28);
  float key=groundWindow(p);
  return (.63+.61*band)*paint*(fieldLight(n,atlas,key)+.54*steppeDiffuse());
 }
`};

export const banners={double:true,bend:`
 vec3 bend(){
  float f=tile.y,wind=wave(p.xz,clock);
  float flap=sin(6.1*clock-10.*f+p.x*3.61);
  float fold=sin(4.72*clock+9.5*tile.x-7.*tile.y);
  float lift=gust(clock)*.093+gesture.x*.152;
  return f*airMotion*vec3(lift+.034*wind,lift*.48+.013*fold,.031*flap+.022*fold+.12*wind);
 }
`,fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec2 st=tile-.5;
  vec2 hem=abs(st);
  float border=softLine(max(hem.x,hem.y)-.42,.0084)+softLine(max(hem.x,hem.y)-.376,.0042);
  float wearFold=rockNoise(vec2(31.*st.x,5.8*st.y));
  float ink=softLine(length(st*vec2(1.,1.18))-.198,.0061);
  float flower=softLine(length(st)-.113-.047*cos(atan(st.y,st.x)*7.),.013);
  float wear=texture2D(baseMap,tile*.4).g;
  float weave=bandSin(tile.x*224.)*bandSin(tile.y*316.);
  float medallion=softLine(length(st*vec2(1.,1.18))-.226,.009);
  float spoke=softLine(sin(8.*atan(st.y,st.x))*.108,.007)*step(length(st),.219);
  float dye=clamp(.025+.22*border+.21*(medallion+spoke+flower+ink)+.096*wearFold+.21*wear,0.,.72);
  vec3 pigment=mix(paint,vec3(.76,.608,.37),dye);
  vec3 surface=normalize(cross(dFdx(p),dFdy(p)));
  vec3 orient=dot(n0,surface)<0.?-n0:n0;
  vec3 n=normalize(.26*surface+.74*orient+vec3(.26,-.15,.09)*(wearFold-.56));
  float key=groundWindow(p);
  float crease=sin(13.*tile.x+2.4*tile.y+2.7*wave(p.xz,clock));
  float sunlight=.32+.78*abs(dot(n,sun));
  return pigment*(steppeDiffuse()+amber*key*sunlight)*(.73+.48*wear+.082*weave+.15*crease)*(.79+.21*atlas.r);
 }
`};

export const wheel={fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  float patina=rockNoise(tile*23.);
  vec3 n=bumpNormal(texture2D(bumpMap,tile).rgb,.24);
  float rough=.186+.264*patina;
  float key=groundWindow(p);
  float hl=ggx(n,v,sun,rough,normalVariance(n));
  vec3 metal=mix(paint,vec3(.057,.163,.14),.78*smoothstep(.56,.88,patina));
  vec3 edge=reflectionProbe(v,n,rough);
  return metal*(.137+.36*edge*lightLevel+key*amber*(.134+.54*hl+.65*max(dot(n,sun),0.)))*(.61+.39*atlas.r);
 }
`};
