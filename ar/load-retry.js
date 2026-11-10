export class LoadFailure extends Error{
 constructor(message,{stage='download',retryable=false,cause,retryAfterMs=0}={}){
  super(message,{cause});this.name='LoadFailure';Object.assign(this,{stage,retryable,retryAfterMs});
 }
}
export function waitForRetry(ms,signal){
 signal?.throwIfAborted();
 return new Promise((resolve,reject)=>{
  const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
  const abort=()=>{cleanup();reject(signal.reason);};
  const timer=setTimeout(()=>{cleanup();resolve();},ms);
  signal?.addEventListener('abort',abort,{once:true});
 });
}
