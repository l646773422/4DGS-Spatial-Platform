// One variable changes per comparison. A is off and B is on (even for
// asset-driven Mip). The "five" option alternates AB, BA, AB, BA, AB.
import { profile } from './features.js';

// Temporary page identifier, never persisted on the client. Prevent accidental
// pairing across browser restarts or devices of the same model.
const pageId = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16)).join('-');

export const experiments = {
  handCache: 'static', scatter: 'static', reuse: 'static', poseUpload: 'static',
  poseBuffers: 'static', plyFast: 'static', shHalf: 'static',
  shHalfFtc: 'ftc', radix: 'ftc', visibility: 'ftc', floatAccum: 'ftc', mip: 'ftc',
  appearance: 'gsseq-v3', plyHalf: 'gsseq-v1',
  nearClamp: 'ftc', pruneFloaters: 'gsseq-v2',
};

// Same switch, different GPU allocation and checkpoint workload.
export const switchFor = feature => feature === 'shHalfFtc' ? 'shHalf' : feature;

export function trials({ feature, pairs = 1, batch, tag, durationScale = 1 }) {
  const names = feature === 'all' ? Object.keys(experiments) : [feature];
  const jobs = [];
  for (const key of names) {
    const pipeline = experiments[key];
    if (!Object.hasOwn(experiments, key)) throw new Error('未定义的对照项');
    const scenario = key === 'plyFast' ? 'micro-render-pass' : 'core-stereo';
    for (let pair = 1; pair <= pairs; pair++) {
      for (const side of pair % 2 ? ['A', 'B'] : ['B', 'A']) {
        jobs.push({
          tier: 'smoke', pipelines: [pipeline], scenarioFilter: pairs === 5 ? ['canary-anchor', scenario] : [scenario],
          seed: 42, durationScale, tag, autoReport: true, captureCheckpoints: true,
          features: profile({ [switchFor(key)]: side === 'B' }), alignFixture: key === 'plyFast',
          trial: { batch, feature: key, side, pair, pairs, pageId, plan: names },
        });
      }
    }
  }
  return jobs;
}
