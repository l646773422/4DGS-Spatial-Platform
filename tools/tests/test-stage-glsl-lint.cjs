'use strict';
const assert=require('node:assert/strict');
const {readdirSync,readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const root=resolve(__dirname,'../../ar/xr/objects/stage');
const target=/^(?:snow|steppe|dunhuang|grotto-|natural-|sun-shadow|air-split|wind-field|display)/;
const edge='([+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?)';
const literal=new RegExp('smoothstep\\s*\\(\\s*'+edge+'\\s*,\\s*'+edge+'\\s*,','g');
function lint(source,file){
 for(const match of source.matchAll(literal)){
  const line=source.slice(0,match.index).split('\n').length;
  assert.ok(+match[1]<+match[2],file+':'+line+' '+match[0]);
 }
}
assert.throws(()=>lint('smoothstep(1., .3, x)','bad'),/bad:1/);
assert.throws(()=>lint('smoothstep(-1e-4,-.0001,x)','bad'),/bad:1/);
const files=readdirSync(root).filter(file=>target.test(file)&&file.endsWith('.js'));
assert.ok(files.length>=5);
for(const file of files)lint(readFileSync(resolve(root,file),'utf8'),file);
console.log('PASS · ordered literal smoothstep edges in '+files.length+' stage modules');
