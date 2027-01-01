// Clean-Room dual-end optical fusion contract + analytic 9-SH irradiance builder
// and light-space orthographic shadow projection frame math (MIT TranSplat / Beer-Lambert).
// Synchronous JS mirror of stage-fusion-rig.json (asserted 1:1 equal in test-wave6a-fusion-rig.cjs).
import {multiply,identity} from '../../../gl-renderer.js';
import {inverse4} from '../../../ground.js';

const DEG=Math.PI/180;

export const STUDIO_BASE_SH9_TUPLES=Object.freeze([
 Object.freeze([0.88,0.87,0.86]),
 Object.freeze([0.14,0.14,0.13]),
 Object.freeze([0.08,0.08,0.08]),
 Object.freeze([0.0,0.0,0.0]),
 Object.freeze([0.0,0.0,0.0]),
 Object.freeze([0.0,0.0,0.0]),
 Object.freeze([0.04,0.04,0.04]),
 Object.freeze([0.0,0.0,0.0]),
 Object.freeze([0.0,0.0,0.0])
]);

export const STUDIO_BASE_SH9=new Float32Array(STUDIO_BASE_SH9_TUPLES.flat());

export const STAGE_FUSION_RIGS=Object.freeze({
 'yangshuo-karst':Object.freeze({
  stageId:'yangshuo-karst',label:'阳朔山水',
  sunDirRh:[0.42,0.8,0.42],minProjectionElevationDeg:0,
  sunColor:[0.72,0.68,0.56],skyColor:[0.52,0.68,0.82],groundColor:[0.42,0.31,0.22],ambientFill:[0.21,0.235,0.22],
  relightStrength:0.65,relightClamp:[0.45,1.75],normalSmoothMix:0.25,
  fresnelRimColor:[0.85,0.94,1.0],fresnelRimPower:3.2,fresnelRimStrength:0.24,
  blackLevelLift:0.0015,groundBounceColor:[0.42,0.31,0.22],groundBounceStrength:0.14,
  whiteBalance:[0.99,1.01,1.0],actorExposure:1.0,
  fogParams:[0.009,0.18,2.2,0.24],fogColor:[0.46,0.58,0.62],
  shadowAmbientTint:[0.26,0.34,0.4],maxCastOpacity:0.74,contactAoOpacity:0.65,penumbraScale:1.15,waterCutoffY:-0.35,
  sunBoxHalfWidth:2.35,sunBoxBackExtent:2.0,sunBoxForwardExtent:2.8,sunBoxMaxFadeDist:3.2,nadirHalfExtent:1.65,
  bidirectionalShadow:'none'
 }),
 'snowfield-sunrise':Object.freeze({
  stageId:'snowfield-sunrise',label:'雪原日出',
  sunDirRh:[-0.173,0.071,-0.982],minProjectionElevationDeg:13.0,
  sunColor:[1.18,0.58,0.24],skyColor:[0.32,0.52,0.88],groundColor:[0.42,0.56,0.78],ambientFill:[0.015,0.055,0.03],
  relightStrength:0.82,relightClamp:[0.38,2.15],normalSmoothMix:0.25,
  fresnelRimColor:[1.25,0.68,0.3],fresnelRimPower:2.6,fresnelRimStrength:0.46,
  blackLevelLift:0.001,groundBounceColor:[0.42,0.56,0.78],groundBounceStrength:0.22,
  whiteBalance:[1.03,0.99,0.96],actorExposure:1.0,
  fogParams:[0.012,0.14,1.8,0.28],fogColor:[0.36,0.44,0.62],
  shadowAmbientTint:[0.34,0.48,0.68],maxCastOpacity:0.85,contactAoOpacity:0.5,penumbraScale:1.05,waterCutoffY:-100.0,
  sunBoxHalfWidth:2.35,sunBoxBackExtent:1.2,sunBoxForwardExtent:6.0,sunBoxMaxFadeDist:5.6,nadirHalfExtent:1.65,
  bidirectionalShadow:'ridge'
 }),
 'coastal-retreat':Object.freeze({
  stageId:'coastal-retreat',label:'海岸别墅',
  sunDirRh:[0.3,0.86,0.4],minProjectionElevationDeg:0,
  sunColor:[0.62,0.6,0.55],skyColor:[0.64,0.68,0.72],groundColor:[0.52,0.48,0.42],ambientFill:[0.145,0.13,0.1125],
  relightStrength:0.55,relightClamp:[0.5,1.55],normalSmoothMix:0.25,
  fresnelRimColor:[0.96,0.92,0.84],fresnelRimPower:3.6,fresnelRimStrength:0.18,
  blackLevelLift:0.0015,groundBounceColor:[0.52,0.48,0.42],groundBounceStrength:0.18,
  whiteBalance:[1.01,1.0,0.98],actorExposure:1.0,
  fogParams:[0.005,0.22,3.0,0.14],fogColor:[0.56,0.58,0.6],
  shadowAmbientTint:[0.28,0.3,0.34],maxCastOpacity:0.58,contactAoOpacity:0.72,penumbraScale:1.5,waterCutoffY:-0.35,
  sunBoxHalfWidth:2.25,sunBoxBackExtent:2.0,sunBoxForwardExtent:2.5,sunBoxMaxFadeDist:2.9,nadirHalfExtent:1.65,
  bidirectionalShadow:'eaves'
 }),
 'seychelles-beach':Object.freeze({
  stageId:'seychelles-beach',label:'塞舌尔海湾',
  sunDirRh:[0.36,0.88,0.3],minProjectionElevationDeg:0,
  sunColor:[1.05,0.98,0.82],skyColor:[0.54,0.8,0.98],groundColor:[0.68,0.64,0.52],ambientFill:[0.1675,0.095,0.065],
  relightStrength:0.72,relightClamp:[0.45,2.0],normalSmoothMix:0.25,
  fresnelRimColor:[0.84,0.98,1.05],fresnelRimPower:3.0,fresnelRimStrength:0.28,
  blackLevelLift:0.002,groundBounceColor:[0.68,0.64,0.52],groundBounceStrength:0.24,
  whiteBalance:[1.02,1.01,0.98],actorExposure:1.04,
  fogParams:[0.007,0.16,2.6,0.2],fogColor:[0.58,0.74,0.86],
  shadowAmbientTint:[0.3,0.42,0.54],maxCastOpacity:0.72,contactAoOpacity:0.58,penumbraScale:0.9,waterCutoffY:-100.0,
  sunBoxHalfWidth:2.25,sunBoxBackExtent:1.9,sunBoxForwardExtent:2.5,sunBoxMaxFadeDist:2.9,nadirHalfExtent:1.65,
  bidirectionalShadow:'flipbook'
 }),
 'heidu-mountain':Object.freeze({
  stageId:'heidu-mountain',label:'黑独山',
  sunDirRh:[0.46,0.72,0.52],minProjectionElevationDeg:0,
  sunColor:[0.82,0.74,0.64],skyColor:[0.44,0.48,0.6],groundColor:[0.22,0.21,0.23],ambientFill:[0.125,0.13,0.145],
  relightStrength:0.74,relightClamp:[0.38,1.85],normalSmoothMix:0.25,
  fresnelRimColor:[0.92,0.86,0.78],fresnelRimPower:3.0,fresnelRimStrength:0.3,
  blackLevelLift:0.003,groundBounceColor:[0.22,0.21,0.23],groundBounceStrength:0.08,
  whiteBalance:[0.98,0.99,1.02],actorExposure:0.96,
  fogParams:[0.011,0.16,2.0,0.26],fogColor:[0.32,0.34,0.4],
  shadowAmbientTint:[0.26,0.29,0.38],maxCastOpacity:0.7,contactAoOpacity:0.58,penumbraScale:1.0,waterCutoffY:-100.0,
  sunBoxHalfWidth:2.35,sunBoxBackExtent:2.0,sunBoxForwardExtent:3.0,sunBoxMaxFadeDist:3.4,nadirHalfExtent:1.65,
  bidirectionalShadow:'none'
 }),
 'xiata-ancient-path':Object.freeze({
  stageId:'xiata-ancient-path',label:'夏塔古道',
  sunDirRh:[0.42,0.84,0.34],minProjectionElevationDeg:0,
  sunColor:[0.88,0.84,0.72],skyColor:[0.46,0.66,0.94],groundColor:[0.34,0.42,0.24],ambientFill:[0.28,0.19,0.19],
  relightStrength:0.68,relightClamp:[0.42,1.85],normalSmoothMix:0.25,
  fresnelRimColor:[0.88,0.95,1.04],fresnelRimPower:3.1,fresnelRimStrength:0.26,
  blackLevelLift:0.0015,groundBounceColor:[0.34,0.42,0.24],groundBounceStrength:0.15,
  whiteBalance:[0.99,1.0,1.02],actorExposure:1.02,
  fogParams:[0.009,0.15,2.4,0.24],fogColor:[0.48,0.62,0.78],
  shadowAmbientTint:[0.28,0.38,0.5],maxCastOpacity:0.72,contactAoOpacity:0.6,penumbraScale:0.95,waterCutoffY:-100.0,
  sunBoxHalfWidth:2.25,sunBoxBackExtent:1.9,sunBoxForwardExtent:2.6,sunBoxMaxFadeDist:3.0,nadirHalfExtent:1.65,
  bidirectionalShadow:'none'
 }),
 'madagascar-island':Object.freeze({
  stageId:'madagascar-island',label:'马达加斯加',
  sunDirRh:[0.52,0.58,0.54],minProjectionElevationDeg:0,
  sunColor:[1.12,0.62,0.28],skyColor:[0.48,0.44,0.68],groundColor:[0.62,0.38,0.2],ambientFill:[0.03,0.155,0.13],
  relightStrength:0.8,relightClamp:[0.4,2.05],normalSmoothMix:0.25,
  fresnelRimColor:[1.18,0.72,0.36],fresnelRimPower:2.8,fresnelRimStrength:0.38,
  blackLevelLift:0.002,groundBounceColor:[0.62,0.38,0.2],groundBounceStrength:0.2,
  whiteBalance:[1.05,0.97,0.91],actorExposure:1.0,
  fogParams:[0.01,0.16,2.2,0.25],fogColor:[0.52,0.38,0.36],
  shadowAmbientTint:[0.36,0.34,0.46],maxCastOpacity:0.7,contactAoOpacity:0.52,penumbraScale:1.1,waterCutoffY:-0.3,
  sunBoxHalfWidth:2.45,sunBoxBackExtent:1.8,sunBoxForwardExtent:3.5,sunBoxMaxFadeDist:3.8,nadirHalfExtent:1.65,
  bidirectionalShadow:'none'
 }),
 'basketball-arena':Object.freeze({
  stageId:'basketball-arena',label:'鹏城篮球场',
  sunDirRh:[0.16,0.96,0.22],minProjectionElevationDeg:0,
  sunColor:[0.74,0.7,0.62],skyColor:[0.78,0.76,0.74],groundColor:[0.58,0.44,0.26],ambientFill:[0.095,0.155,0.225],
  relightStrength:0.58,relightClamp:[0.52,1.6],normalSmoothMix:0.25,
  fresnelRimColor:[1.0,0.94,0.84],fresnelRimPower:3.8,fresnelRimStrength:0.2,
  blackLevelLift:0.002,groundBounceColor:[0.58,0.44,0.26],groundBounceStrength:0.18,
  whiteBalance:[1.02,1.0,0.97],actorExposure:1.02,
  fogParams:[0.004,0.24,3.5,0.12],fogColor:[0.52,0.48,0.44],
  shadowAmbientTint:[0.28,0.27,0.26],maxCastOpacity:0.56,contactAoOpacity:0.72,penumbraScale:1.85,waterCutoffY:-100.0,
  sunBoxHalfWidth:2.15,sunBoxBackExtent:2.0,sunBoxForwardExtent:2.2,sunBoxMaxFadeDist:2.6,nadirHalfExtent:1.65,
  bidirectionalShadow:'none'
 }),
 'minimalist-black':Object.freeze({
  stageId:'minimalist-black',label:'暗调影院',
  sunDirRh:[0.18,0.94,0.28],minProjectionElevationDeg:0,
  sunColor:[0.62,0.58,0.52],skyColor:[0.22,0.28,0.42],groundColor:[0.16,0.17,0.2],ambientFill:[0.115,0.11,0.12],
  relightStrength:0.78,relightClamp:[0.35,1.9],normalSmoothMix:0.25,
  fresnelRimColor:[0.76,0.88,1.12],fresnelRimPower:2.5,fresnelRimStrength:0.42,
  blackLevelLift:0.0045,groundBounceColor:[0.2,0.22,0.28],groundBounceStrength:0.08,
  whiteBalance:[0.95,0.98,1.05],actorExposure:0.92,
  fogParams:[0.014,0.18,1.6,0.3],fogColor:[0.06,0.075,0.11],
  shadowAmbientTint:[0.38,0.4,0.44],maxCastOpacity:0.44,contactAoOpacity:0.55,penumbraScale:1.8,waterCutoffY:-100.0,
  sunBoxHalfWidth:2.2,sunBoxBackExtent:2.0,sunBoxForwardExtent:2.4,sunBoxMaxFadeDist:2.8,nadirHalfExtent:1.65,
  bidirectionalShadow:'none'
 }),
 'beachfront-cinema':Object.freeze({
  stageId:'beachfront-cinema',label:'海滨影院',
  sunDirRh:[0.44,0.72,0.52],minProjectionElevationDeg:0,
  sunColor:[0.62,0.58,0.52],skyColor:[0.22,0.28,0.42],groundColor:[0.16,0.17,0.2],ambientFill:[0.115,0.11,0.12],
  relightStrength:0.78,relightClamp:[0.35,1.9],normalSmoothMix:0.25,
  fresnelRimColor:[0.76,0.88,1.12],fresnelRimPower:2.5,fresnelRimStrength:0.42,
  blackLevelLift:0.0045,groundBounceColor:[0.2,0.22,0.28],groundBounceStrength:0.08,
  whiteBalance:[0.96,0.98,1.04],actorExposure:0.94,
  fogParams:[0.014,0.18,1.6,0.3],fogColor:[0.07,0.085,0.12],
  shadowAmbientTint:[0.38,0.4,0.44],maxCastOpacity:0.56,contactAoOpacity:0.55,penumbraScale:1.35,waterCutoffY:-0.35,
  sunBoxHalfWidth:2.25,sunBoxBackExtent:2.0,sunBoxForwardExtent:2.6,sunBoxMaxFadeDist:3.0,nadirHalfExtent:1.65,
  bidirectionalShadow:'none'
 }),
 'celestial-pavilion':Object.freeze({
  stageId:'celestial-pavilion',label:'星穹水阁',
  sunDirRh:[-0.34,0.69,0.67],minProjectionElevationDeg:0,
  sunColor:[0.72,0.78,0.96],skyColor:[0.28,0.38,0.58],groundColor:[0.42,0.28,0.18],ambientFill:[0.12,0.14,0.18],
  relightStrength:0.74,relightClamp:[0.38,1.9],normalSmoothMix:0.25,
  fresnelRimColor:[0.72,0.86,1.15],fresnelRimPower:2.7,fresnelRimStrength:0.38,
  blackLevelLift:0.003,groundBounceColor:[0.52,0.32,0.18],groundBounceStrength:0.16,
  whiteBalance:[0.96,0.99,1.05],actorExposure:0.95,
  fogParams:[0.011,0.18,2.0,0.26],fogColor:[0.08,0.12,0.2],
  shadowAmbientTint:[0.22,0.28,0.4],maxCastOpacity:0.58,contactAoOpacity:0.62,penumbraScale:1.45,waterCutoffY:-0.35,
  sunBoxHalfWidth:2.25,sunBoxBackExtent:2.0,sunBoxForwardExtent:2.8,sunBoxMaxFadeDist:3.2,nadirHalfExtent:1.65,
  bidirectionalShadow:'none'
 }),
 'dunhuang-grotto':Object.freeze({
  stageId:'dunhuang-grotto',label:'敦煌莫高窟',
  sunDirRh:[0.13,0.53,-0.84],minProjectionElevationDeg:0,
  sunColor:[1.08,0.74,0.42],skyColor:[0.42,0.34,0.28],groundColor:[0.58,0.36,0.18],ambientFill:[0.14,0.11,0.08],
  relightStrength:0.76,relightClamp:[0.4,2.0],normalSmoothMix:0.25,
  fresnelRimColor:[1.15,0.78,0.42],fresnelRimPower:2.8,fresnelRimStrength:0.36,
  blackLevelLift:0.0025,groundBounceColor:[0.66,0.4,0.18],groundBounceStrength:0.22,
  whiteBalance:[1.04,0.99,0.92],actorExposure:0.98,
  fogParams:[0.01,0.16,2.2,0.24],fogColor:[0.32,0.22,0.14],
  shadowAmbientTint:[0.34,0.26,0.2],maxCastOpacity:0.66,contactAoOpacity:0.64,penumbraScale:1.3,waterCutoffY:-100.0,
  sunBoxHalfWidth:2.3,sunBoxBackExtent:1.8,sunBoxForwardExtent:3.2,sunBoxMaxFadeDist:3.6,nadirHalfExtent:1.65,
  bidirectionalShadow:'none'
 }),
 'mr-passthrough':Object.freeze({
  stageId:'mr-passthrough',label:'MR 透视空间',
  sunDirRh:[0.22,0.92,0.32],minProjectionElevationDeg:0,
  sunColor:[0.58,0.57,0.55],skyColor:[0.68,0.69,0.7],groundColor:[0.48,0.47,0.45],ambientFill:[0.15,0.15,0.15],
  relightStrength:0.55,relightClamp:[0.55,1.45],normalSmoothMix:0.25,
  fresnelRimColor:[0.92,0.94,0.96],fresnelRimPower:3.5,fresnelRimStrength:0.15,
  blackLevelLift:0.0,groundBounceColor:[0.3,0.3,0.3],groundBounceStrength:0.06,
  whiteBalance:[1.0,1.0,1.0],actorExposure:1.0,
  fogParams:[0.0,0.2,4.0,0.0],fogColor:[0.3,0.3,0.3],
  shadowAmbientTint:[0.02,0.025,0.035],maxCastOpacity:0.48,contactAoOpacity:0.55,penumbraScale:1.7,waterCutoffY:-100.0,
  sunBoxHalfWidth:2.2,sunBoxBackExtent:2.0,sunBoxForwardExtent:2.4,sunBoxMaxFadeDist:2.2,nadirHalfExtent:1.65,
  bidirectionalShadow:'none'
 })
});

const DEFAULT_FALLBACK_RIG=Object.freeze({
 stageId:'default',label:'默认舞台',
 sunDirRh:[0.24,0.9,0.36],minProjectionElevationDeg:0,
 sunColor:[0.68,0.66,0.62],skyColor:[0.52,0.58,0.68],groundColor:[0.34,0.34,0.36],ambientFill:[0.18,0.18,0.18],
 relightStrength:0.6,relightClamp:[0.45,1.7],normalSmoothMix:0.25,
 fresnelRimColor:[0.9,0.94,1.0],fresnelRimPower:3.2,fresnelRimStrength:0.22,
 blackLevelLift:0.002,groundBounceColor:[0.32,0.34,0.4],groundBounceStrength:0.1,
 whiteBalance:[1.0,1.0,1.0],actorExposure:1.0,
 fogParams:[0.006,0.18,2.8,0.16],fogColor:[0.34,0.38,0.44],
 shadowAmbientTint:[0.34,0.38,0.46],maxCastOpacity:0.52,contactAoOpacity:0.55,penumbraScale:1.55,waterCutoffY:-100.0,
 sunBoxHalfWidth:2.25,sunBoxBackExtent:2.0,sunBoxForwardExtent:2.6,sunBoxMaxFadeDist:3.0,nadirHalfExtent:1.65,
 bidirectionalShadow:'none'
});

const sh9Cache=new Map();

function normalize3(v,fallback=[0.24,0.9,0.36]){
 const x=Number(v?.[0])||0,y=Number(v?.[1])||0,z=Number(v?.[2])||0;
 const len=Math.hypot(x,y,z);
 if(!(len>1e-6))return fallback.slice();
 return [x/len,y/len,z/len];
}

export function getStageFusionRig(stageId,{mrPassthrough=false}={}){
 if(mrPassthrough)return STAGE_FUSION_RIGS['mr-passthrough'];
 if(typeof stageId==='string'){
  const key=stageId.trim().toLowerCase();
  if(Object.prototype.hasOwnProperty.call(STAGE_FUSION_RIGS,key))return STAGE_FUSION_RIGS[key];
 }
 return DEFAULT_FALLBACK_RIG;
}

/**
 * Analytic 3-source Ramamoorthi 9-SH irradiance projection (Blueprint §3.1).
 * Pre-multiplied with irradiance convolution constants (A0=1, A1=2/3, A2=1/4)
 * normalized to diffuse unit gain so shader eval is pure polynomial dot product.
 * Returns Float32Array(27) = 9 RGB triplets.
 */
export function buildStageSH9(rig,sunDirOverride=null){
 const useCache=!sunDirOverride&&rig?.stageId&&sh9Cache.has(rig.stageId);
 if(useCache)return sh9Cache.get(rig.stageId);

 const sh=new Float32Array(27);
 const d=normalize3(sunDirOverride??rig.sunDirRh);
 const [dx,dy,dz]=d;
 const sun=rig.sunColor??[0.6,0.6,0.6];
 const sky=rig.skyColor??[0.5,0.5,0.5];
 const gnd=rig.groundColor??[0.3,0.3,0.3];
 const fill=rig.ambientFill??[0,0,0];

 for(let ch=0;ch<3;ch++){
  const ls=sun[ch],lsky=sky[ch],lgnd=gnd[ch],lf=fill[ch];
  // L0 DC: directional sun + sky/ground hemisphere + ambient fill
  sh[0*3+ch]=0.25*ls+0.5*(lsky+lgnd)+lf;
  // L1 (y, z, x)
  sh[1*3+ch]=0.5*dy*ls+0.3333*(lsky-lgnd);
  sh[2*3+ch]=0.5*dz*ls;
  sh[3*3+ch]=0.5*dx*ls;
  // L2 (xy, yz, 3z^2-1, xz, x^2-y^2)
  sh[4*3+ch]=0.375*dx*dy*ls;
  sh[5*3+ch]=0.375*dy*dz*ls;
  sh[6*3+ch]=0.125*(3*dz*dz-1)*ls+0.0625*(lsky+lgnd);
  sh[7*3+ch]=0.375*dx*dz*ls;
  sh[8*3+ch]=0.1875*(dx*dx-dy*dy)*ls;
 }

 if(!sunDirOverride&&rig?.stageId)sh9Cache.set(rig.stageId,sh);
 return sh;
}

/**
 * Exact JS mirror of GLSL evalIrradianceSH9(vec3 sh[9], vec3 n) for unit testing & parity checks.
 */
export function evalIrradianceSH9(sh,n){
 const [nx,ny,nz]=normalize3(n,[0,1,0]);
 const out=[0,0,0];
 for(let ch=0;ch<3;ch++){
  const v=sh[0*3+ch]
   +sh[1*3+ch]*ny+sh[2*3+ch]*nz+sh[3*3+ch]*nx
   +sh[4*3+ch]*(nx*ny)+sh[5*3+ch]*(ny*nz)
   +sh[6*3+ch]*(3*nz*nz-1)+sh[7*3+ch]*(nx*nz)
   +sh[8*3+ch]*(nx*nx-ny*ny);
  out[ch]=Math.max(0.02,v);
 }
 return out;
}

/**
 * Clamp sun direction elevation for shadow map orthographic projection (e.g., Snowfield 4.1 deg -> 13 deg)
 * while preserving exact azimuth.
 */
export function resolveShadowSunDir(sunDirRh,minElevationDeg=0){
 const d=normalize3(sunDirRh);
 const minY=Math.max(0.05,minElevationDeg>0?Math.sin(minElevationDeg*DEG):0.05);
 if(d[1]>=minY)return d;
 const horiz=Math.hypot(d[0],d[2]);
 const targetHoriz=Math.sqrt(Math.max(1e-6,1-minY*minY));
 if(horiz>1e-5)return [d[0]/horiz*targetHoriz,minY,d[2]/horiz*targetHoriz];
 return [0,1,0];
}

function cross3(a,b){
 return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
}
function dot3(a,b){return a[0]*b[0]+a[1]*b[1]+a[2]*b[2];}

/**
 * Compute orthographic light-space camera and affine receiver projection rows for both:
 * - Layer A (Sun directional soft shadow, stage-local and world-space matrices)
 * - Layer B (Nadir contact AO)
 */
export function computeShadowProjectionFrame(rootMatrix,rig,actorLocalPos=[0,0,0],actorHeight=1.65,sunDirOverride=null){
 const root=rootMatrix??identity();
 const invRoot=inverse4(root)??identity();
 const sunLocal=resolveShadowSunDir(sunDirOverride??rig.sunDirRh,rig.minProjectionElevationDeg??0);

 // Right-handed orthonormal light basis in stage-local space:
 // +Z points toward the sun (camera looks along -sunLocal).
 const refUp=Math.abs(sunLocal[1])>0.96?[0,0,1]:[0,1,0];
 const basisX=normalize3(cross3(refUp,sunLocal),[1,0,0]);
 const basisY=normalize3(cross3(sunLocal,basisX),[0,1,0]);

 const h=Math.max(0.5,actorHeight||1.65);
 const halfW=Math.max(rig.sunBoxHalfWidth??2.25,h*1.1);
 const backExt=rig.sunBoxBackExtent??2.0;
 const fwdExt=rig.sunBoxForwardExtent??2.6;
 const spanX=halfW*2;
 const spanY=backExt+fwdExt;
 const zDepth=Math.max(8.0,h*4.5);

 // Pivot centered at actor chest height shifted slightly along cast direction (-sunLocal XZ)
 const castShift=(fwdExt-backExt)*0.5;
 const pivot=[
  actorLocalPos[0]-basisY[0]*castShift,
  (actorLocalPos[1]||0)+h*0.5-basisY[1]*castShift,
  actorLocalPos[2]-basisY[2]*castShift
 ];
 const camPos=[
  pivot[0]+sunLocal[0]*(zDepth*0.5),
  pivot[1]+sunLocal[1]*(zDepth*0.5),
  pivot[2]+sunLocal[2]*(zDepth*0.5)
 ];

 // Column-major WebGL view matrix (stage-local -> light view)
 const viewLocal=identity();
 viewLocal[0]=basisX[0];viewLocal[4]=basisX[1];viewLocal[8]=basisX[2];viewLocal[12]=-dot3(basisX,camPos);
 viewLocal[1]=basisY[0];viewLocal[5]=basisY[1];viewLocal[9]=basisY[2];viewLocal[13]=-dot3(basisY,camPos);
 viewLocal[2]=sunLocal[0];viewLocal[6]=sunLocal[1];viewLocal[10]=sunLocal[2];viewLocal[14]=-dot3(sunLocal,camPos);

 // Orthographic projection mapping [-halfW,+halfW] x [-spanY/2,+spanY/2] x [-zDepth,0] -> [-1,+1]^3
 const proj=identity();
 proj[0]=2/spanX;
 proj[5]=2/spanY;
 proj[10]=-2/zDepth;
 proj[14]=-1;

 const sunViewWorld=multiply(viewLocal,invRoot);
 const sunVpLocal=multiply(proj,viewLocal);
 const sunVpWorld=multiply(proj,sunViewWorld);

 // Layer B: Nadir orthographic camera looking straight down (-Y) onto actor XZ footprint
 const nadirHalf=Math.max(rig.nadirHalfExtent??1.65,h*0.8);
 const nadirNear=0.05,nadirFar=Math.max(3.0,h*2.0);
 const nadirCamPos=[actorLocalPos[0],(actorLocalPos[1]||0)+nadirFar*0.5,actorLocalPos[2]];
 const nadirViewLocal=identity();
 // Right = +X, Up = -Z, Back = +Y (camera looks down -Y)
 nadirViewLocal[0]=1;nadirViewLocal[4]=0;nadirViewLocal[8]=0;nadirViewLocal[12]=-nadirCamPos[0];
 nadirViewLocal[1]=0;nadirViewLocal[5]=0;nadirViewLocal[9]=-1;nadirViewLocal[13]=nadirCamPos[2];
 nadirViewLocal[2]=0;nadirViewLocal[6]=1;nadirViewLocal[10]=0;nadirViewLocal[14]=-nadirCamPos[1];
 const nadirProj=identity();
 nadirProj[0]=1/nadirHalf;
 nadirProj[5]=1/nadirHalf;
 nadirProj[10]=-2/(nadirFar-nadirNear);
 nadirProj[14]=-(nadirFar+nadirNear)/(nadirFar-nadirNear);
 const nadirViewWorld=multiply(nadirViewLocal,invRoot);

 // World-space sun direction (stage root rotation applied)
 const sunWorld=normalize3([
  root[0]*sunLocal[0]+root[4]*sunLocal[1]+root[8]*sunLocal[2],
  root[1]*sunLocal[0]+root[5]*sunLocal[1]+root[9]*sunLocal[2],
  root[2]*sunLocal[0]+root[6]*sunLocal[1]+root[10]*sunLocal[2]
 ]);

 return {
  sunLocal,
  sunWorld,
  basisX,
  basisY,
  spanX,
  spanY,
  zDepth,
  sunViewLocal:viewLocal,
  sunViewWorld,
  sunProj:proj,
  sunVpLocal,
  sunVpWorld,
  nadirViewLocal,
  nadirViewWorld,
  nadirProj,
  nadirBounds:new Float32Array([actorLocalPos[0],actorLocalPos[2],0.5/nadirHalf,1]),
  sunFadeParams:new Float32Array([actorLocalPos[0],actorLocalPos[2],1/Math.max(0.5,rig.sunBoxMaxFadeDist??3.2),h]),
  groundY:actorLocalPos[1]||0
 };
}
