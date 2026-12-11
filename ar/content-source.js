import {AssetSource} from './asset-source.js';
import {LocalAssetSource} from './local-source.js';

class LocalSequenceSource{
 constructor(content){this.content=content;this.listeners=new Set();this.promise=Promise.resolve({sequence:content.localSequence});}
 subscribe(listener){this.listeners.add(listener);listener({stage:'config',state:'done',detail:`${this.content.localSequence.name} · ${this.content.localSequence.frames.length} 帧`});return()=>this.listeners.delete(listener);}
 abort(){this.listeners.clear();}
}

export function createContentSource(content,{fresh=false}={}){
 if(content.localSequence)return new LocalSequenceSource(content);
 return content.localFile?new LocalAssetSource(content):new AssetSource(content,fresh?{cache:'reload'}:{});
}
