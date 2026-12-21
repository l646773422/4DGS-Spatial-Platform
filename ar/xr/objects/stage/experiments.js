// Resolve once per set. Explicit per-feature switches override the performance
// preset in both directions. Opening choreography always needs its own opt-in.
export const stageFeatures=Object.freeze(['ridgeLut','noiseLut','steppeDefer','grottoOpt','classicOpt']);

export function stageExperiments(params=new URLSearchParams(globalThis.location?.search)){
 const stageOpt=params.get('stageOpt')==='1';
 const flags={stageOpt,ritual:params.get('ritual')==='1'};
 for(const key of stageFeatures){
  const value=params.get(key);
  flags[key]=value==='1'||(value==null&&stageOpt);
 }
 return Object.freeze(flags);
}
