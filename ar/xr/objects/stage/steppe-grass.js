import * as T from '../../../vendor/three/build/three.module.min.js';
import {weather} from './steppe-weather.js';
import {naturalLightGLSL} from './natural-light.js';
import {alpsBackdropGLSL} from './steppe-sky.js';

// Gentle vertical scale keeps subtle organic meadow roll while letting the
// foreground pasture flow smoothly into the open alpine valley floor.
const RELIEF_SCALE=.12;

function ramp(lo,hi,x){
 const t=Math.max(0,Math.min(1,(x-lo)/(hi-lo)));
 return t*t*(3-2*t);
}

// Matches the rendered Steppe mesh elevation (build_steppe_horizon.py * RELIEF_SCALE)
// so all 3D grass roots sit flush with the alpine meadow floor.
export function fieldHeight(x,z){
 const r=Math.hypot(x,z);
 const close=Math.sin(2.7*z+.6*x)+Math.sin(2.12*x+z)+.75*Math.cos(6.54*z+2.91*x);
 const hills=.46+.26*Math.sin(.45*x+.16*z)+.18*Math.sin(.4*z-.3*x)+.09*Math.cos(1.15*x+.76*z);
 return (ramp(2.4,3.6,r)*(.036+.018*close)+ramp(3.22,9.1,r)*hills+
  ramp(8.5,19.,r)*(.26+.31*Math.sin(.43*x+.26*z)))*RELIEF_SCALE;
}

export function rootShade(){
 const texture=new T.DataTexture(new Uint8Array(4),1,1,T.RedFormat);
 texture.needsUpdate=true;
 return texture;
}

export const steppeLight=weather+alpsBackdropGLSL+`
 uniform sampler2D prairie,prairieN,aerial;
 vec3 fieldLight(vec3 n,vec3 atlas,float cloud){
  float light=max(.03,dot(n,sun));
  vec3 sky=steppeDiffuse()*(.55+.45*clamp(n.y,0.,1.));
  return sky+amber*cloud*(.09+1.55*light);
 }
`;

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
  // Soften the authored mounds into a sweeping alpine valley floor so the 3D
  // meadow merges invisibly into the photographic pasture without dark humps.
  return vec3(0.,-p.y*${(1-RELIEF_SCALE).toFixed(4)},0.);
 }
`;

const grassFloor=`
 varying vec2 flow;
 vec3 finishSurface(vec3 v,vec3 atlas){
  float r=length(p.xz),wind=flow.x;
  // Multi-scale sunlit alpine meadow texture (zero dirt circle, zero ghost prop AO).
  vec3 field=texture2D(aerial,p.xz*.036,2.1).rgb;
  vec2 tuftA=tile*1.85+.022*field.rg;
  vec2 tuftB=tile*.57-.018*field.gr;
  vec3 turfA=texture2D(prairie,tuftA).rgb;
  vec3 turfB=texture2D(prairie,tuftB).rgb;
  vec3 relief=normalize(texture2D(prairieN,tuftA).rgb*.7+texture2D(prairieN,tuftB).rgb*.3);
  float macroPatch=field.r*.58+field.g*.42+.22*(turfB.r-.08)+.014*wind;
  #ifdef NOISE_LUT
   macroPatch+=.038*(colourNoise(p.xz*vec2(.31,.67))-.5);
  #endif
  float meadowMix=smoothstep(.05,.27,macroPatch);
  float cloverTip=smoothstep(.08,.18,turfA.r);
  // Natural sunlit alpine meadow palette colour-matched to alps-peak's pasture.
  vec3 deepTurf=vec3(.058,.094,.026);
  vec3 lushMeadow=vec3(.112,.158,.046);
  vec3 sunlitStraw=vec3(.198,.224,.074);
  vec3 leaves=mix(deepTurf,lushMeadow,meadowMix);
  leaves=mix(leaves,sunlitStraw,.34*cloverTip);
  leaves*=.78+.42*smoothstep(.02,.15,turfA.r)+.085*wind;
  #ifdef STEPPE_DECK
   float underfoot=1.-smoothstep(.45,2.25,r);
   leaves*=mix(1.,.90,underfoot*.4);
  #endif
  // Blend smoothed upward normal since mounds are softened to alpine valley roll.
  vec3 upN=normalize(mix(vec3(0.,1.,0.),normalize(n0),.16));
  vec3 t=normalize(tan0.xyz-upN*dot(upN,tan0.xyz));
  vec3 b=cross(upN,t)*tan0.w;
  vec3 n=normalize(upN+.28*(t*(relief.r*2.-1.)+b*(relief.g*2.-1.)));

  // Analytic open-meadow sky visibility (avoiding baked shadows from removed Ovoo).
  float dancerShadow=actorShade(p,sun,4.6);
  float direct=flow.y*(1.-.86*dancerShadow);
  float light=max(.08,dot(n,sun));
  vec3 sky=steppeDiffuse()*(.76+.24*clamp(n.y,0.,1.));
  vec3 sunlit=vec3(1.,.92,.77)*direct*(.14+1.45*light);
  vec3 c=leaves*(sky+sunlit);

  // Subtle sunlit velvet meadow sheen when looking toward the alpine sun.
  float rim=pow(1.-max(0.,dot(n,v)),3.)*max(0.,dot(-v,sun));
  c+=vec3(.16,.19,.05)*rim*direct*.20;
  c=groundDancer(c,p.xz);

  // Seamless 360-degree dissolve into the exact photographic dome ray,
  // transitioning smoothly across the valley floor with zero visible horizon edge.
  vec3 viewRay=-v;
  vec3 distantBackdrop=alpsLit(viewRay,-.3);
  float horizonBlend=smoothstep(6.2,16.8,r);
  horizonBlend=horizonBlend*horizonBlend*(3.-2.*horizonBlend);
  return mix(c,distantBackdrop,horizonBlend);
 }
`;

export const grassFloorSurface={colourNoise:true,bend:pasture,fragment:grassFloor};
export const deckSurface={...grassFloorSurface,fragment:'#define STEPPE_DECK\n'+grassFloor};

export const blades={double:true,bend:fieldVertex+`
 vec3 bend(){return vec3(0.);}
`,fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){return paint;}
`};
export const stones={fragment:`vec3 finishSurface(vec3 v,vec3 atlas){return paint;}`};
export const larch=stones;
export const banners=stones;
export const wheel=stones;
