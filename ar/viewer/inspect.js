import {parseFrameHeader, SH_BAND_COEFFS} from '../sequence-format.js';

const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat('en-US', {maximumFractionDigits: 1});
const fmt = n => n == null ? '—' : number.format(n);
const rate = (bytes, fps) => (bytes * 8 * fps / 1e6).toFixed(2);
const budget = 150000;
const paths = ['curve', 'area', 'cursor', 'limit'];
const x = (i, n) => n === 1 ? 50 : 100 * i / (n - 1);

export function clearPanel() {
 for (const el of document.querySelectorAll('aside b, aside dd, #points, #codec, #range')) el.textContent = '—';
 for (const id of paths) $(id).removeAttribute('d');
 $('peak').disabled = $('marker').hidden = true;
 $('peak').textContent = '跳至峰值 ↗';
 $('budget').textContent = 'PICO · 3–15 万';
 $('budget').classList.remove('warn');
 $('actual').textContent = 'WebGL2';
}

export function sequenceInfo(seq, fps) {
 const n = seq.frames.length;
 let bytes = 0, peak = 0;
 for (const f of seq.frames) {
  bytes += f.byteLength;
  peak = Math.max(peak, f.byteLength);
 }
 $('codec').textContent = 'v' + seq.version + ' · ' + seq.codec;
 $('duration').textContent = n + ' 帧 / ' + (n / fps).toFixed(2) + ' s';
 $('size').textContent = (seq.totalBytes / 1048576).toFixed(2) + ' MiB';
 $('rates').textContent = rate(bytes / n, fps) + ' / ' + rate(peak, fps) + ' Mbit/s';
 $('range').textContent = n;
}

// Loose files and older containers may lack counts. Read only the necessary
// headers (and the occupancy mask for raw I3V1), outside the playback loop.
async function countFrame(seq, frame) {
 const {offset, byteLength, file} = frame;
 const read = (start, size) => (file ?? seq.reader).slice(offset + start, offset + start + size).arrayBuffer();
 const header = await read(0, Math.min(byteLength, seq.codec === 'ply' ? 16384 : 48));
 const info = parseFrameHeader(seq.codec, header, byteLength);
 if (info.anchorCount) frame.anchors = info.anchorCount;
 frame.points = info.count ?? info.expectedSurviving;
 if (frame.points == null) {
  // Each anchor has 59 floats followed (after all anchors) by 10 RGBA slots.
  const mask = new Float32Array(await read(16 + info.anchorCount * 59 * 4, info.anchorCount * 10 * 16));
  let count = 0;
  for (let j = 0; j < mask.length; j += 4) if (mask[j] > 0) count++;
  frame.points = count;
 }
}

export async function distribution(seq, signal) {
 const {frames} = seq, n = frames.length;
 for (const frame of frames) {
  if (frame.points != null) continue;
  signal.throwIfAborted();
  await countFrame(seq, frame);
 }
 signal.throwIfAborted();
 const sorted = frames.map(f => f.points).sort((a, b) => a - b);
 const max = sorted[n - 1], over = sorted.filter(p => p > budget).length;
 const stats = {
  min: sorted[0], max, over,
  median: (sorted[Math.floor(n / 2)] + sorted[Math.floor((n - 1) / 2)]) / 2,
  mean: sorted.reduce((a, b) => a + b) / n,
  p95: sorted[Math.ceil(n * .95) - 1],
 };
 for (const [key, value] of Object.entries(stats)) $(key).textContent = fmt(value);
 const peak = frames.findIndex(f => f.points === max);
 $('peak').textContent = '峰值 #' + (peak + 1) + ' ↗';
 $('peak').disabled = false;
 $('budget').textContent = over ? 'PICO · 峰值超 15 万' : max < 30000 ? 'PICO · 低于 3 万' : 'PICO · 峰值在 3–15 万内';
 $('budget').classList.toggle('warn', over > 0);
 // Keep small clips legible even when the budget is far above the plot.
 const ceiling = max < 30000 ? Math.max(1, max * 1.25) : Math.max(max, budget);
 const y = p => 98 - Math.min(p, ceiling) * 90 / ceiling;
 $('marker').textContent = ceiling < budget ? '↑ 15 万' : '15 万';
 const line = n === 1 ? 'M0 ' + y(max) + 'H100' :
  'M' + frames.map((f, i) => x(i, n).toFixed(4) + ' ' + y(f.points).toFixed(2)).join('L');
 $('curve').setAttribute('d', line);
 $('area').setAttribute('d', line + 'V100H0Z');
 $('limit').setAttribute('d', 'M0 ' + y(budget) + 'H100');
 $('marker').style.top = y(budget) + '%';
 $('marker').hidden = false;
 return peak;
}

function sampledBounds({sampledGeometry: samples, model}) {
 if (!samples?.length) return '—';
 const spans = [];
 for (let k = 0; k < 3; k++) {
  let min = Infinity, max = -Infinity;
  for (let j = 0; j < samples.length; j += 10) {
   if (samples[j + 6] < 1 / 255) continue;
   const v = model[k] * samples[j] + model[k + 4] * samples[j + 1] + model[k + 8] * samples[j + 2];
   min = Math.min(min, v);
   max = Math.max(max, v);
  }
  if (!Number.isFinite(max - min)) return '—';
  spans.push((max - min).toFixed(2));
 }
 return spans.join(' × ') + ' m';
}

export function frameInfo(seq, actor, frame, fps) {
 const m = actor.metrics, f = seq.frames[m.currentFrame];
 $('cursor').setAttribute('d', 'M' + x(m.currentFrame, seq.frames.length) + ' 0V100');
 $('index').textContent = m.currentFrame + 1;
 $('source').textContent = f.sourceFrame;
 $('points').textContent = fmt(f.points ?? frame.slot?.count ?? m.points);
 $('visible').textContent = fmt(m.points);
 $('anchors').textContent = fmt(m.anchors ?? f.anchors);
 $('bytes').textContent = fmt(f.byteLength) + ' B';
 $('bitrate').textContent = rate(f.byteLength, fps) + ' Mbit/s';
 $('sh').textContent = seq.version === 3 ? 'MLP / —' :
  'SH' + SH_BAND_COEFFS.indexOf(m.shCoeffs) + ' / ' + (frame.slot?.antialiased ? '开' : '关');
 $('calibration').textContent = (seq.actorCalibration ? '显式标定' : '首帧估算') +
  ' / ' + actor.config.referenceHeight.toFixed(3) + ' m';
 $('bounds').textContent = sampledBounds(frame);
}
