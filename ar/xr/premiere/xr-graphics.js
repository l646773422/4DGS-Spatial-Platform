// Persisted user-adjustable WebXR graphics settings for the 3D XR Cinema Hall.
const STORAGE_KEY='lumina.xr.graphics.v1';

export const GRAPHICS_OPTIONS=Object.freeze({
 renderScale:Object.freeze([
  {value:0.65,label:'65%'},
  {value:0.72,label:'72%'},
  {value:0.78,label:'78%'},
  {value:0.85,label:'85%'},
  {value:1.0,label:'100%'}
 ]),
 fixedFoveation:Object.freeze([
  {value:0,label:'关闭'},
  {value:0.5,label:'0.50'},
  {value:0.85,label:'0.85'},
  {value:1.0,label:'1.00'}
 ]),
 splatCutoff:Object.freeze([
  {value:1/255,label:'1/255 精细'},
  {value:3/255,label:'3/255 均衡'},
  {value:6/255,label:'6/255 性能'},
  {value:10/255,label:'10/255 极限'}
 ]),
 msaa:Object.freeze([
  {value:true,label:'4× MSAA'},
  {value:false,label:'关闭'}
 ]),
 waterReflection:Object.freeze([
  {value:true,label:'开启'},
  {value:false,label:'关闭'}
 ]),
 actorFusion:Object.freeze([
  {value:true,label:'开启'},
  {value:false,label:'关闭'}
 ])
});

export const GRAPHICS_PRESETS=Object.freeze([
 {id:'perf',label:'极速 72Hz',values:{renderScale:0.72,fixedFoveation:1.0,splatCutoff:3/255,msaa:true,waterReflection:false,actorFusion:false}},
 {id:'balanced',label:'均衡推荐',values:{renderScale:0.78,fixedFoveation:0.85,splatCutoff:3/255,msaa:true,waterReflection:false,actorFusion:true}},
 {id:'quality',label:'画质默认',values:{renderScale:0.85,fixedFoveation:0.5,splatCutoff:1/255,msaa:true,waterReflection:false,actorFusion:true}},
]);

export const GRAPHICS_DEFAULTS=Object.freeze({
 renderScale:0.85,
 fixedFoveation:0.5,
 splatCutoff:1/255,
 msaa:true,
 waterReflection:false,
 actorFusion:true
});

function snapOption(list,raw,fallback){
 if(typeof fallback==='boolean')return typeof raw==='boolean'?raw:fallback;
 const n=Number(raw);
 if(!Number.isFinite(n))return fallback;
 let best=list[0].value,bestDiff=Infinity;
 for(const item of list){
  const d=Math.abs(item.value-n);
  if(d<bestDiff){bestDiff=d;best=item.value;}
 }
 return best;
}

export function normalizeGraphics(input={},base=GRAPHICS_DEFAULTS){
 return {
  renderScale:snapOption(GRAPHICS_OPTIONS.renderScale,input?.renderScale,base.renderScale),
  fixedFoveation:snapOption(GRAPHICS_OPTIONS.fixedFoveation,input?.fixedFoveation,base.fixedFoveation),
  splatCutoff:snapOption(GRAPHICS_OPTIONS.splatCutoff,input?.splatCutoff,base.splatCutoff),
  msaa:snapOption(GRAPHICS_OPTIONS.msaa,input?.msaa,base.msaa),
  waterReflection:snapOption(GRAPHICS_OPTIONS.waterReflection,input?.waterReflection,base.waterReflection),
  actorFusion:snapOption(GRAPHICS_OPTIONS.actorFusion,input?.actorFusion,base.actorFusion)
 };
}

export function loadXrGraphics(params=null){
 let saved={};
 try{
  const raw=globalThis.localStorage?.getItem(STORAGE_KEY);
  if(raw)saved=JSON.parse(raw)||{};
 }catch{}
 const cfg=normalizeGraphics(saved,GRAPHICS_DEFAULTS);
 if(!params)return cfg;
 const q=params.get('xrQuality');
 if(q==='light')cfg.renderScale=0.65;
 else if(q==='clear')cfg.renderScale=1.0;
 const scaleParam=Number(params.get('xrScale'));
 if(Number.isFinite(scaleParam)&&scaleParam>=0.5&&scaleParam<=1.2){
  cfg.renderScale=snapOption(GRAPHICS_OPTIONS.renderScale,scaleParam,cfg.renderScale);
 }
 const fovRaw=params.get('foveation')?.trim();
 if(fovRaw==='off')cfg.fixedFoveation=0;
 else if(fovRaw){
  const fv=Number(fovRaw);
  if(fv>=0&&fv<=1)cfg.fixedFoveation=snapOption(GRAPHICS_OPTIONS.fixedFoveation,fv,cfg.fixedFoveation);
 }
 const msaaParam=params.get('xrMsaa');
 if(msaaParam==='1')cfg.msaa=true;
 else if(msaaParam==='0')cfg.msaa=false;
 const reflParam=params.get('reflection');
 if(reflParam==='1'||reflParam==='on')cfg.waterReflection=true;
 else if(reflParam==='0'||reflParam==='off')cfg.waterReflection=false;
 const fusionParam=params.get('actorFusion');
 if(fusionParam==='1'||fusionParam==='on')cfg.actorFusion=true;
 else if(fusionParam==='0'||fusionParam==='off')cfg.actorFusion=false;
 const cutParam=Number(params.get('splatCutoff'));
 if(Number.isFinite(cutParam)&&cutParam>0){
  cfg.splatCutoff=snapOption(GRAPHICS_OPTIONS.splatCutoff,cutParam>1?cutParam/255:cutParam,cfg.splatCutoff);
 }
 return cfg;
}

export function saveXrGraphics(cfg){
 const normalized=normalizeGraphics(cfg);
 try{globalThis.localStorage?.setItem(STORAGE_KEY,JSON.stringify(normalized));}catch{}
 return normalized;
}

export function matchGraphicsPreset(cfg){
 for(const preset of GRAPHICS_PRESETS){
  const v=preset.values;
  if(Math.abs(cfg.renderScale-v.renderScale)<1e-4&&
     Math.abs(cfg.fixedFoveation-v.fixedFoveation)<1e-4&&
     Math.abs(cfg.splatCutoff-v.splatCutoff)<1e-4&&
     cfg.msaa===v.msaa&&
     cfg.waterReflection===v.waterReflection&&
     cfg.actorFusion===v.actorFusion)return preset.id;
 }
 return null;
}

export function formatCutoffLabel(v){
 const n=Math.round((Number(v)||1/255)*255);
 return `${Math.max(1,n)}/255`;
}
