// Resolve once per set. Explicit per-feature switches override the performance
// preset in both directions. Opening choreography always needs its own opt-in.
export const stageFeatures=Object.freeze(['ridgeLut','noiseLut','steppeDefer','grottoOpt','classicOpt']);

export function stageExperiments(params=new URLSearchParams(globalThis.location?.search),stageId){
 const stageOpt=params.get('stageOpt')==='1';
 const flags={stageOpt,ritual:params.get('ritual')==='1'};
 for(const key of stageFeatures){
  const value=params.get(key);
  const snow=stageId==='snowfield-sunrise'&&(key==='ridgeLut'||key==='noiseLut');
  const grotto=stageId==='dunhuang-grotto'&&key==='grottoOpt';
  const classic=key==='classicOpt'&&(stageId==='celestial-pavilion'||stageId==='neon-arena');
  flags[key]=value==='1'||(value==null&&(stageOpt||snow||grotto||classic));
 }
 return Object.freeze(flags);
}
