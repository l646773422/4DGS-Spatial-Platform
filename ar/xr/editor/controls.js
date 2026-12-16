const field=(obj,path)=>path.split('.').reduce((v,key)=>v?.[key],obj);
const setField=(obj,path,v)=>{
 const keys=path.split('.'),key=keys.pop();
 for(const k of keys)obj=obj[k]??=k==='decorMotion'?{floatAmp:0,spinSpeed:0}:{};
 obj[key]=v;
};
function node(tag,cls,...children){
 const el=document.createElement(tag);
 el.className=cls;
 el.append(...children.flat().filter(c=>c!=null));
 return el;
}
const div=(cls,...args)=>node('div',cls,...args);
const span=(cls,...args)=>node('span',cls,...args);
const valueText=value=>span('insp-val',value);
function button(title,handler,id='',cls='btn'){
 const el=node('button',cls,title);
 if(id)el.id=id;
 el.onclick=handler;
 return el;
}
function setA11y(el,label){
 el.setAttribute('aria-label',label);
 return el;
}
function badge(text,kind=''){return span('tag '+kind,text);}
function row(label,...rest){return div('insp-row',span('insp-label',label),...rest);}
function card(title,...rows){
 return node('fieldset','insp-card',div('insp-card-title',span('',title)),...rows);
}
function note(text,warn=false){return div('callout'+(warn?' warn':''),text);}
function rawTime(text){
 if(!text.trim())throw Error('时间不能为空');
 return Number.isFinite(Number(text))?Number(text):text.trim();
}

export {field,setField,node,div,span,valueText,button,setA11y,badge,row,card,note,rawTime};
