// Flatten Error before a Worker transfer, GL release or JSON snapshot drops its stack.
export function errorDetail(stage,error,depth=0){
 const detail={stage,name:String(error?.name||'Error'),message:String(error?.message??error)};
 if(error?.stack)detail.stack=String(error.stack);
 if(error?.context){
  try{detail.context=JSON.parse(JSON.stringify(error.context));}catch{detail.context={unavailable:true};}
 }
 if(error?.frameId!=null)detail.frameId=error.frameId;
 if(error?.cause!=null&&depth<5&&error.cause!==error)
  detail.cause=errorDetail(error.cause.stage??stage,error.cause,depth+1);
 return detail;
}

export function timestamp(){
 return {wallMs:Date.now(),nowMs:Math.round(performance.now()*100)/100};
}

export function releaseAll(steps,secondary){
 let first;
 for(const [stage,release] of steps){
  try{release();}catch(error){
   if(secondary)secondary(stage,error);
   else first??=error;
  }
 }
 if(first)throw first;
}
