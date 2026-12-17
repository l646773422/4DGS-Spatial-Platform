'use strict';
const {existsSync}=require('node:fs');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'../..');
const locations=[path.join(root,'dist')];
if(process.env.STAGE_TOOLS_DIR)locations.unshift(path.dirname(process.env.STAGE_TOOLS_DIR));
if(existsSync(path.join(root,'.git'))){
 const git=execFileSync('git',['rev-parse','--path-format=absolute','--git-common-dir'],{cwd:root,encoding:'utf8'}).trim();
 locations.push(path.resolve(git,'../dist'));
}
function locate(file){
 return locations.map(dir=>path.join(dir,file)).find(existsSync);
}
process.env.PLAYWRIGHT_MODULE??=locate('object-deps/playwright/package')||'playwright';
const chrome='C:/Program Files/Google/Chrome/Application/chrome.exe';
if(existsSync(chrome))process.env.CHROME_EXECUTABLE??=chrome;
module.exports={locate,root};
