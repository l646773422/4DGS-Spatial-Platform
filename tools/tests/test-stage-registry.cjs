'use strict';
const assert=require('node:assert/strict');
const {readFileSync,existsSync}=require('node:fs');
const {resolve}=require('node:path');
const {execFileSync}=require('node:child_process');
const root=resolve(__dirname,'../..');
const read=file=>readFileSync(resolve(root,file),'utf8');
const json=file=>JSON.parse(read(file));
const keys=(file,pattern)=>[...read(file).match(pattern)[1].matchAll(/['"]([a-z]+-[a-z0-9-]+)['"]\s*:/g)].map(m=>m[1]);
(async()=>{
 const {STAGES,stageCover,deriveBlueprint,validateShowBlueprint}=await import('../../ar/xr/show-blueprint.js');
 const {STAGE_IDS}=await import('../../ar/xr/objects/scene-preset.js');
 const {BUILDERS}=await import('../../ar/xr/objects/stage/stage-set.js');
 const expected=Object.keys(STAGES).sort();
 const triptych=['snowfield-sunrise','steppe-horizon','dunhuang-grotto'];
 const featured=read('ar/xr/premiere/app.js').match(/const FEATURED=\[([^;]+)\];/)[1];
 for(const id of triptych){
  assert.ok(expected.includes(id),id);
  assert.ok(featured.includes("'"+id+"'"),id+' missing in foyer');
  assert.ok(existsSync(resolve(root,'ar/xr/review',id+'.jpg')),id+' missing cover');
 }
 const check=(name,items)=>assert.deepEqual(items.slice().sort(),expected,name);
 assert.throws(()=>check('missing',expected.slice(1)),assert.AssertionError);
 assert.throws(()=>check('duplicate',[...expected,expected[0]]),assert.AssertionError);
 check('show-defaults',Object.keys(json('ar/xr/show-defaults.json').stages));
 check('schema',json('ar/xr/show-blueprint.schema.json').$defs.stageId.enum);
 check('scene-preset',STAGE_IDS.slice(2));
 check('stage-set',Object.keys(BUILDERS));
 check('catalog',json('ar/content/stages/catalog.json').items.map(s=>s.id));
 check('review',keys('ar/xr/review/app.js',/const collection=\{([^;]+)\};/));
 const snow='snow-sunrise-16k';
 assert.ok(featured.includes("'"+snow+"'"));
 assert.ok(existsSync(new URL(stageCover(snow))),'missing shared snow cover');
 const v2MotorStages=keys('tools/stages/publish-v2.py',/MOTORS=\{([^}]+)\}/);
 const coverStages=keys('tools/stages/covers.cjs',/const params=\{([^;]+)\};/);
 for(const id of coverStages)assert.ok(expected.includes(id),'unknown cover stage '+id);
 for(const id of v2MotorStages){
  assert.ok(expected.includes(id),'unknown motor stage '+id);
  assert.ok(coverStages.includes(id),'v2 motor stage missing in covers.cjs: '+id);
 }
 assert.ok(coverStages.includes('neon-arena'),'neon-arena missing in covers.cjs');
 for(const id of expected)assert.ok(existsSync(new URL(stageCover(id))),id+' missing cover');
 const stages=JSON.parse(execFileSync(process.env.PYTHON||'python',['-c',
  'import runpy,sys,json;sys.path.insert(0,"tools"); print(json.dumps(sorted(runpy.run_path("tools/build/package-ar.py")["STAGE_IDS"])))'],{cwd:root}));
 check('package-ar',stages);
 for(const id of expected){
  assert.equal(typeof await BUILDERS[id](),'function',id);
  const show=deriveBlueprint(json('ar/content/stages/'+id+'/show.json'));
  assert.deepEqual(validateShowBlueprint(show).errors,[]);
  if(triptych.includes(id)){
   assert.equal(show.entryMode,'first-light');
   assert.ok(show.timeline.continuous&&show.opening.startMode==='interactive'&&!show.opening.enabled);
   assert.ok(show.effects.every(e=>!e.enabled));
   assert.ok(existsSync(resolve(root,'tools/stages/sources',id,'assets.lock.json')));
  }
 }
 console.log('PASS · stage registries, loaded builders and blueprints',expected);
})().catch(e=>{console.error(e);process.exitCode=1;});
