// Use the pinned Three loader's own worker and constants. Only its local script URL changes.
import {KTX2Loader} from '../../ar/vendor/three/examples/jsm/loaders/KTX2Loader.js';

for(const field of ['EngineFormat','EngineType','TranscoderFormat','BasisFormat']){
 if(!KTX2Loader[field])throw Error('Unsupported Three loader: '+field);
 console.log('const _'+field+'='+JSON.stringify(KTX2Loader[field])+';');
}
console.log("importScripts('../../vendor/three/examples/jsm/libs/basis/basis_transcoder.js');");
console.log('('+KTX2Loader.BasisWorker.toString()+')();');
