import {AssetSource} from './asset-source.js';
import {LocalAssetSource} from './local-source.js';

export function createContentSource(content,{fresh=false}={}){
 return content.localFile?new LocalAssetSource(content):new AssetSource(content,fresh?{cache:'reload'}:{});
}
