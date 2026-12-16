const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname, '../..');

(async()=>{
 const {parseContentCatalog,selectCatalogItem,validateActorConfig}=await import('../../ar/content.js');
 const source=JSON.parse(fs.readFileSync(path.join(root,'ar/content/catalog.json'),'utf8'));
 const config=JSON.parse(fs.readFileSync(path.join(root,'ar/content/id01/config.json'),'utf8'));
 for(const [catalogUrl,expectedConfig,expectedAsset] of [
  ['https://shepherdboy.cn/4dgs/content/catalog.json','/4dgs/content/id01/config.json','/4dgs/content/id01/model.ftc'],
  ['https://shepherdboy.cn/ar/content/catalog.json','/ar/content/id01/config.json','/ar/content/id01/model.ftc'],
  ['https://example.com/content/catalog.json','/content/id01/config.json','/content/id01/model.ftc'],
 ]){
  const catalog=parseContentCatalog(source,catalogUrl),item=selectCatalogItem(catalog,'human');
  assert.equal(item.id,'id01');assert.equal(new URL(item.configUrl).pathname,expectedConfig);
  assert.equal(new URL(config.asset,item.configUrl).pathname,expectedAsset);
  assert.equal(selectCatalogItem(catalog,'cube').type,'cube');
  assert.equal(selectCatalogItem(catalog,'missing').id,catalog.defaultContent);
 }
 assert.throws(()=>parseContentCatalog({...source,defaultContent:'missing'},'https://example.com/content/catalog.json'),/默认内容/);
 assert.throws(()=>parseContentCatalog({...source,items:[...source.items,source.items[0]]},'https://example.com/content/catalog.json'),/重复/);
 assert.throws(()=>parseContentCatalog({...source,items:[{...source.items[0],config:'https://cdn.example.com/config.json'}]},'https://example.com/content/catalog.json'),/同一站点/);
 assert.throws(()=>parseContentCatalog({...source,defaultContent:undefined,items:[{...source.items[0],id:undefined}]},'https://example.com/content/catalog.json'),/ID/);
 assert.equal(validateActorConfig(config),config);
 assert.throws(()=>validateActorConfig({...config,sha256:''}),/SHA-256/);
 assert.throws(()=>validateActorConfig({...config,referenceHeight:0}),/标定高度/);
 assert.throws(()=>validateActorConfig({...config,pivot:[0,NaN,0]}),/pivot/);
 assert.throws(()=>validateActorConfig({...config,sourceUp:config.sourceRight}),/正交/);
 assert.throws(()=>validateActorConfig({...config,sourceFront:config.sourceFront.map(x=>-x)}),/右手/);
 assert.throws(()=>validateActorConfig({...config,groundingTime:-1}),/参考动作/);
 console.log('Content catalog and relocatable asset URLs: PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
