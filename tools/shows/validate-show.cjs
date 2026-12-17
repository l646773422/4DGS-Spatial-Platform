'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const root=path.resolve(__dirname,'../..');
const load=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));

function catalog(){
 const content=path.join(root,'ar/content');
 const objects=load(path.join(content,'objects/catalog.json')).items;
 const actors=load(path.join(content,'catalog.json')).items.filter(a=>a.type==='4dgs');
 const optional=load(path.join(content,'optional-assets.manifest.json'));
 for(const item of optional.objects??[]){
  const file=path.join(content,'objects',item.resources.ply.path);
  if(!fs.existsSync(file))continue;
  const head=Buffer.alloc(4096),fd=fs.openSync(file,'r');
  try{fs.readSync(fd,head,0,head.length,0);}finally{fs.closeSync(fd);}
  objects.push({...item,splats:Number(/element vertex (\d+)/.exec(head.toString('ascii'))?.[1])});
 }
 for(const actor of optional.motions??[])if(fs.existsSync(path.join(content,actor.config)))actors.push(actor);
 const local=(kind,name)=>{
  const dir=path.join(root,'local-media',kind);
  if(!fs.existsSync(dir))return [];
  return fs.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isDirectory()).flatMap(d=>{
   const file=path.join(dir,d.name,name);
   return fs.existsSync(file)?[{...load(file),id:d.name}]:[];
  });
 };
 return {actors,objects,audio:local('audio','track.json'),images:local('images','image.json'),
  sequences:local('sequences','manifest.json')};
}

function lockedChanges(previous,next){
 const errors=[];
 for(const group of ['cast','tables','props','widgets','effects','timeline/acts','actionCues','curves/particleDensity','curves/lightIntensity']){
  const items=show=>group.split('/').reduce((parent,key)=>parent?.[key],show)??[];
  for(const [i,item] of items(previous).entries()){
   if(!item.locked)continue;
   const current=items(next).find(row=>row.id===item.id);
   if(!isDeepStrictEqual(item,current))errors.push({pointer:'/'+group+'/'+i,message:'locked item changed or removed: '+item.id});
  }
 }
 return errors;
}

async function main(args){
 const {validateShowBlueprint}=await import('../../ar/xr/show-blueprint.js');
 const option=args.indexOf('--catalog');
 const snapshot=option===-1?null:args.splice(option,2)[1];
 const index=args.indexOf('--against');
 const previous=index===-1?null:args.splice(index,2)[1];
 if(args.length!==1||index!==-1&&!previous||option!==-1&&!snapshot)
  throw Error('Usage: node tools/shows/validate-show.cjs <file> [--against <prev.json>] [--catalog <catalog.json>]');
 if(fs.statSync(args[0]).size>262144)throw Error('/ exceeds 256 KiB');
 const next=load(args[0]);
 const {errors,budget,warnings=[]}=validateShowBlueprint(next,snapshot?load(snapshot):catalog());
 if(previous&&errors.length===0){
  const before=load(previous);
  const prior=validateShowBlueprint(before);
  if(!prior.ok)throw Error('Invalid --against file '+JSON.stringify(prior.errors));
  errors.push(...lockedChanges(before,next));
 }
 for(const {pointer,message} of warnings)console.warn(pointer+' '+message);
 for(const {pointer,message} of errors)console.error((pointer||'/')+' '+message);
 if(budget)console.log(JSON.stringify({id:next.id,budget},null,2));
 if(errors.length||budget?.picoVerdict==='block')process.exitCode=1;
}

main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
