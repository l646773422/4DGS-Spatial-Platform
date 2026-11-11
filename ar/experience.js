// Detect the session mode used by our passthrough player, not just the
// presence of navigator.xr (which may only support inline or VR sessions).
export async function chooseExperience({secure=globalThis.isSecureContext===true,xr,search='',timeoutMs=2000}={}){
 if(new URLSearchParams(search).get('experience')==='ar')return{mode:'ar',reason:'manual'};
 if(!secure)return{mode:'ar',reason:'insecure-context'};
 let timer;
 try{
  if(xr===undefined)xr=globalThis.navigator?.xr;
  if(typeof xr?.isSessionSupported!=='function')return{mode:'ar',reason:'webxr-unavailable'};
  const check=Promise.resolve().then(()=>xr.isSessionSupported('immersive-ar')).then(
   supported=>supported===true?{mode:'xr',reason:'immersive-ar-supported'}:{mode:'ar',reason:'immersive-ar-unavailable'},
   ()=>({mode:'ar',reason:'check-failed'})
  );
  const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve({mode:'ar',reason:'check-timeout'}),timeoutMs);});
  return await Promise.race([check,timeout]);
 }catch{return{mode:'ar',reason:'check-failed'};}
 finally{clearTimeout(timer);}
}

export function experienceUrl(current,mode){
 const source=new URL(current),target=new URL(mode==='xr'?'./xr/':'../',source);
 target.search=source.search;target.hash=source.hash;
 if(mode==='ar')target.searchParams.set('experience','ar');
 return target.href;
}
