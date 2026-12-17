import * as T from '../../../vendor/three/build/three.module.min.js';
import {createBinding} from './intro-book-binding.js';
import {createCrown} from './intro-book-crown.js';
import {createGallery} from './intro-gallery.js';
import {createCard} from './intro-book-card.js';
export {BOOK_CARD,bookHit} from './intro-book-card.js';

const defaultColors=['#89edff','#bd9aff','#ffe3ac'];

// One root in room coordinates. Every moving transform is a function of the
// sampled opening, including when seeking, pausing or rendering another eye.
export function createBook(group){
 const root=new T.Group();
 root.name='Star folio';root.visible=false;
 group.add(root);
 const shared={clock:{value:0},fade:{value:1},gain:{value:1},
  ice:{value:new T.Color()},violet:{value:new T.Color()},gold:{value:new T.Color()}};
 const binding=createBinding(root,shared);
 const crown=createCrown(root,shared);
 const card=createCard(root,shared),gallery=createGallery(root,shared);
 let disposed=false;
 const palette=[shared.ice,shared.violet,shared.gold],previous=[];
 return {
  update(state){
   if(disposed)return;
   root.visible=state?.bookAlpha>.002;
   if(!root.visible)return;
   shared.fade.value=state.bookAlpha;
   shared.gain.value=state.gain??1;
   shared.clock.value=state.reducedMotion?0:state.time;
   for(let i=0;i<3;i++){
    const color=state.config?.colors?.[i]??defaultColors[i];
    if(color!==previous[i])palette[i].value.set(previous[i]=color);
   }
   const m=state.reducedMotion?1:Math.max(0,Math.min(1,state.matchCut??1));
   const arrive=1-Math.pow(1-m,3.0);
   const remain=1-arrive;
   const scale=.54+.46*arrive;
   root.scale.setScalar(scale);
   // Float calmly forward out of the parting nebula mist and come to a serene stop.
   root.position.set(.12*remain,.34*remain,-5.6*remain);
   root.rotation.set(-.12*remain,.36*remain,.04*remain);
   gallery(state);binding(state);crown(state);card(state);
  },
  // The standalone viewer owns this path. Inside StageSet all resources are
  // discoverable from root and released together by the scene inventory.
  dispose(){
   if(disposed)return;
   disposed=true;root.removeFromParent();
   const objects=new Set();
   root.traverse(o=>{
    if(o.isInstancedMesh)objects.add(o);
    if(o.geometry)objects.add(o.geometry);
    if(o.material){
     objects.add(o.material);
     for(const u of Object.values(o.material.uniforms))if(u.value?.isTexture)objects.add(u.value);
    }
   });
   for(const object of objects)object.dispose();
   root.clear();
  }
 };
}
