// One stardust wave, a glide into the grotto, and the inscription in the skylight.
import {makeCloudTexture, makeSparkleTexture} from './noise.js';
import {sampleTimeline} from './timeline.js';
import {createTunnel} from './tunnel.js';
import {createGrotto} from './grotto.js';
import {createInscription} from './title.js';

export function createOpeningVariant(group, {THREE, config}) {
 const root = new THREE.Group();
 root.name = 'Antigravity opening root';
 group.add(root);

 const textures = {
  cloud: makeCloudTexture(THREE, 256),
  sparkle: makeSparkleTexture(THREE, 128)
 };

 const tunnel = createTunnel(THREE, root, textures);
 const grotto = createGrotto(THREE, root, textures);

 const inscription = createInscription(THREE, root, textures.cloud, config);
 const tl = {};
 let disposed = false;

 return {
  update(state) {
   if (disposed || !state) return;
   sampleTimeline(state, tl);
   const gain = Math.max(0, Math.min(2, state.gain ?? 1));
   const lite = state.quality === 'lite';

   tunnel.update(tl, gain, lite);
   grotto.update(tl, gain, lite);
   inscription.update(tl, state.config, gain, lite);
  },
  dispose() {
   if (disposed) return;
   disposed = true;
   tunnel.dispose();
   grotto.dispose();
   inscription.dispose();
   textures.cloud.dispose();
   textures.sparkle.dispose();
   root.removeFromParent();
   root.clear();
  }
 };
}
