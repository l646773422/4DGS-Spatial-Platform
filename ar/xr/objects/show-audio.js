// Procedural WebAudio sound design for the four-stage snap, statue hold, portals and X-Ray lens.
// Zero external asset dependencies; gracefully becomes a no-op when WebAudio is unavailable.

const VACUUM_SEC = 0.05;

function createNoiseBuffer(ctx, seconds = 1.2) {
 const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
 const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
 const data = buffer.getChannelData(0);
 for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
 return buffer;
}

export class ShowAudio {
 constructor() {
  this.ctx = null;
  this.master = null;
  this.noise = null;
  this.charge = null;
  this.ambience = null;
  this._muted = false;
  this.track = null;
  this.trackVoice = null;
  this.pendingTrack = null;
 }

 get muted() { return this._muted; }

 set muted(value) {
  this._muted = !!value;
  if (this.master) this.master.gain.value = this._muted ? 0 : 0.85;
  if (this._muted) {
   this.pauseTrack();
   this.stopCharge(true);
   this.stopAmbience(true);
  }
 }

 ensureContext() {
  if (this.ctx && this.ctx.state !== 'closed') return this.ctx;
  const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Ctor) return null;
  this.ctx = this.contextOptions ? new Ctor(this.contextOptions) : new Ctor();
  this.master = this.ctx.createGain();
  this.master.gain.value = this.muted ? 0 : 0.85;
  this.master.connect(this.ctx.destination);
  this.noise = createNoiseBuffer(this.ctx);
  return this.ctx;
 }

 // Call synchronously in the same user gesture as requestSession. The XR
 // request must not await the audio promise.
 async unlock() {
  if (this.muted) return false;
  try {
   const ctx = this.ensureContext();
   if (!ctx) return false;
   if (ctx.state !== 'running') await ctx.resume();
   return this.ctx === ctx && this.ready;
  } catch {
   return false;
  }
 }

 get ready() {
  return !this.muted && this.ctx?.state === 'running';
 }

 // offset is the track position at show time zero, in seconds. Negative
 // offsets leave a silent lead-in. Decoding does not require an unlocked ctx.
 async loadTrack(source, {signal, offset = 0, loop = true, gain = 1} = {}) {
  signal?.throwIfAborted();
  if (!Number.isFinite(offset) || !Number.isFinite(gain) || gain < 0) throw new TypeError('Invalid score settings');
  const ctx = this.ensureContext();
  if (!ctx) throw new Error('WebAudio unavailable');
  this.pendingTrack?.abort();
  const job = this.pendingTrack = new AbortController();
  const abort = () => job.abort();
  signal?.addEventListener('abort', abort, {once: true});
  try {
   let buffer = source;
   if (typeof buffer?.getChannelData !== 'function') {
    let bytes;
    if (source instanceof ArrayBuffer) bytes = source.slice(0);
    else if (ArrayBuffer.isView(source)) bytes = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
    else if (source instanceof Blob) bytes = await source.arrayBuffer();
    else {
     const response = await fetch(source, {signal: job.signal});
     if (!response.ok) throw new Error('Score download failed (' + response.status + ')');
     bytes = await response.arrayBuffer();
    }
    job.signal.throwIfAborted();
    buffer = await ctx.decodeAudioData(bytes);
   }
   job.signal.throwIfAborted();
   if (!(buffer.duration > 0)) throw new Error('Empty score');
   this.pauseTrack();
   this.track = {buffer, offset, loop, gain};
   return buffer.duration;
  } finally {
   signal?.removeEventListener('abort', abort);
   if (this.pendingTrack === job) this.pendingTrack = null;
  }
 }

 clearTrack() {
  this.pendingTrack?.abort();
  this.pendingTrack = null;
  this.pauseTrack();
  this.track = null;
 }

 pauseTrack() {
  const voice = this.trackVoice;
  if (!voice) return;
  this.trackVoice = null;
  const now = this.ctx.currentTime;
  voice.volume.gain.cancelScheduledValues(now);
  voice.volume.gain.setValueAtTime(voice.volume.gain.value, now);
  voice.volume.gain.linearRampToValueAtTime(0, now + 0.006);
  voice.source.stop(now + 0.007);
 }

 outputTime(displayTime) {
  const ctx = this.ctx;
  const stamp = ctx.getOutputTimestamp?.();
  const now = ctx.currentTime;
  if (stamp && stamp.performanceTime > 0) {
   const dt = displayTime - stamp.performanceTime / 1000;
   const aligned = stamp.contextTime + dt;
   // Ignore uninitialised or stale stamps just after a device change/resume.
   if (Math.abs(dt) < 0.5 && aligned >= now - 0.5 && aligned <= now + 0.1) return aligned;
  }
  return now - (ctx.outputLatency || 0) - (ctx.baseLatency || 0);
 }

 // Advance only from the output device's clock while a score is live. A
 // reverse scrub is intentionally silent, since Web Audio cannot seek a
 // playing buffer backwards with negative playbackRate on every browser.
 syncTrack(time, rate, displayTime, track = this.track) {
  if (!track || !this.ready || rate <= 0 || !track.gain ||
      (!track.loop && time + track.offset >= track.buffer.duration)) {
   this.pauseTrack();
   return null;
  }
  const ctx = this.ctx;
  if (this.trackVoice?.rate !== rate || this.trackVoice?.source.buffer !== track.buffer) {
   this.pauseTrack();
   const source = ctx.createBufferSource();
   source.buffer = track.buffer;
   source.loop = track.loop;
   if (track.loopEnd) source.loopEnd = track.loopEnd;
   source.playbackRate.value = rate;
   const analyser = ctx.createAnalyser();
   analyser.fftSize = 4096;
   analyser.smoothingTimeConstant = 0;
   const volume = ctx.createGain();
   const at = ctx.currentTime;
   const position = time + track.offset;
   const when = at + Math.max(0, -position) / rate;
   volume.gain.setValueAtTime(0, when);
   volume.gain.linearRampToValueAtTime(track.gain, when + 0.006);
   source.connect(analyser);
   analyser.connect(volume);
   volume.connect(this.musicBus ?? this.master);
   source.onended = () => {
    source.disconnect();
    analyser.disconnect();
    volume.disconnect();
   };
   source.start(when, Math.max(0, position) % (track.loopEnd || track.buffer.duration));
   this.trackVoice = {source, analyser, volume, at, time, rate};
  }
  const voice = this.trackVoice;
  return voice.time + Math.max(0, this.outputTime(displayTime) - voice.at) * rate;
 }

 updateListener(viewerMatrix) {
  if (!this.ready || !viewerMatrix) return;
  const listener = this.ctx.listener;
  if (!listener) return;
  const [x, y, z] = viewerMatrix.slice(12, 15);
  const fx = -viewerMatrix[8], fy = -viewerMatrix[9], fz = -viewerMatrix[10];
  const ux = viewerMatrix[4], uy = viewerMatrix[5], uz = viewerMatrix[6];
  const now = this.ctx.currentTime;
  if (listener.positionX) {
   listener.positionX.setTargetAtTime(x, now, 0.02);
   listener.positionY.setTargetAtTime(y, now, 0.02);
   listener.positionZ.setTargetAtTime(z, now, 0.02);
   listener.forwardX.setTargetAtTime(fx, now, 0.02);
   listener.forwardY.setTargetAtTime(fy, now, 0.02);
   listener.forwardZ.setTargetAtTime(fz, now, 0.02);
   listener.upX.setTargetAtTime(ux, now, 0.02);
   listener.upY.setTargetAtTime(uy, now, 0.02);
   listener.upZ.setTargetAtTime(uz, now, 0.02);
  } else if (listener.setPosition) {
   listener.setPosition(x, y, z);
   listener.setOrientation?.(fx, fy, fz, ux, uy, uz);
  }
 }

 spatialOutput(position) {
  if (!position || !this.ctx?.createPanner) return this.master;
  try {
   const panner = this.ctx.createPanner();
   panner.panningModel = 'equalpower';
   panner.distanceModel = 'inverse';
   panner.refDistance = 0.8;
   panner.maxDistance = 12;
   panner.rolloffFactor = 0.9;
   const [x, y, z] = position;
   if (panner.positionX) {
    panner.positionX.value = x;
    panner.positionY.value = y;
    panner.positionZ.value = z;
   } else if (panner.setPosition) {
    panner.setPosition(x, y, z);
   }
   panner.connect(this.master);
   return panner;
  } catch {
   return this.master;
  }
 }

 ensureChargeVoice() {
  if (this.charge || !this.ready) return this.charge;
  const ctx = this.ctx, now = ctx.currentTime;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, now);
  gain.connect(this.master);

  const osc = ctx.createOscillator();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(220, now);

  const harmonic = ctx.createOscillator();
  harmonic.type = 'sine';
  harmonic.frequency.setValueAtTime(330, now);

  const oscGain = ctx.createGain();
  oscGain.gain.setValueAtTime(0.55, now);
  osc.connect(oscGain);
  harmonic.connect(oscGain);
  oscGain.connect(gain);

  const air = ctx.createBufferSource();
  air.buffer = this.noise;
  air.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(520, now);
  filter.Q.setValueAtTime(3.2, now);
  const airGain = ctx.createGain();
  airGain.gain.setValueAtTime(0.0001, now);
  air.connect(filter);
  filter.connect(airGain);
  airGain.connect(gain);

  osc.start(now);
  harmonic.start(now);
  air.start(now);
  this.charge = { gain, osc, harmonic, filter, air, airGain };
  return this.charge;
 }

 stopCharge(immediate = false) {
  const voice = this.charge;
  if (!voice || !this.ctx) return;
  this.charge = null;
  const now = this.ctx.currentTime;
  const fade = immediate ? 0.008 : 0.045;
  try {
   voice.gain.gain.cancelScheduledValues(now);
   voice.gain.gain.setValueAtTime(Math.max(0.0001, voice.gain.gain.value), now);
   voice.gain.gain.exponentialRampToValueAtTime(0.0001, now + fade);
   voice.osc.stop(now + fade + 0.01);
   voice.harmonic.stop(now + fade + 0.01);
   voice.air.stop(now + fade + 0.01);
  } catch {}
 }

 // Stage 1 (Anticipation) & Stage 2 (Ready / Vacuum hold).
 updateSnapCharge(feedback) {
  if (!this.ready) return;
  if (!feedback || (feedback.phase !== 'charging' && feedback.phase !== 'ready')) {
   this.stopCharge(feedback?.phase === 'released');
   return;
  }
  const voice = this.ensureChargeVoice();
  if (!voice) return;
  const now = this.ctx.currentTime;
  const p = Math.max(0, Math.min(1, feedback.progress ?? 0));
  if (feedback.phase === 'charging') {
   voice.osc.frequency.setTargetAtTime(220 + p * 440, now, 0.035);
   voice.harmonic.frequency.setTargetAtTime((220 + p * 440) * 1.5, now, 0.035);
   voice.filter.frequency.setTargetAtTime(480 + p * 2400, now, 0.035);
   voice.airGain.gain.setTargetAtTime(0.06 + p * 0.22, now, 0.035);
   voice.gain.gain.setTargetAtTime(0.04 + p * 0.14, now, 0.035);
  } else {
   // Ready: drop air rush into a tight, resonant golden breath hold.
   voice.osc.frequency.setTargetAtTime(660, now, 0.03);
   voice.harmonic.frequency.setTargetAtTime(990, now, 0.03);
   voice.airGain.gain.setTargetAtTime(0.005, now, 0.02);
   voice.gain.gain.setTargetAtTime(0.075, now, 0.03);
  }
 }

 // Stage 2->3->4: immediate crisp snap transient -> 50ms vacuum -> sub-drop + crystalline burst.
 playSnapImpact({ origin = null, target = null, kind = 'summon' } = {}) {
  if (!this.ready) return;
  // Cut charge voice instantly to open the 50ms silence vacuum.
  this.stopCharge(true);
  const ctx = this.ctx, now = ctx.currentTime;
  const out = this.spatialOutput(target ?? origin);

  // Instantaneous tactile finger-snap click (0ms latency causal cue).
  const click = ctx.createBufferSource();
  click.buffer = this.noise;
  const clickFilter = ctx.createBiquadFilter();
  clickFilter.type = 'bandpass';
  clickFilter.frequency.setValueAtTime(2600, now);
  clickFilter.Q.setValueAtTime(1.8, now);
  const clickGain = ctx.createGain();
  clickGain.gain.setValueAtTime(0.28, now);
  clickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);
  click.connect(clickFilter);
  clickFilter.connect(clickGain);
  clickGain.connect(this.master);
  click.start(now);
  click.stop(now + 0.028);

  // Main impact lands right after the 50ms vacuum gap for maximum contrast.
  const hit = now + VACUUM_SEC;
  const sub = ctx.createOscillator();
  sub.type = 'sine';
  sub.frequency.setValueAtTime(kind === 'awaken' ? 165 : 138, hit);
  sub.frequency.exponentialRampToValueAtTime(34, hit + 0.48);
  const subGain = ctx.createGain();
  subGain.gain.setValueAtTime(0.0001, now);
  subGain.gain.setValueAtTime(kind === 'awaken' ? 0.56 : 0.42, hit);
  subGain.gain.exponentialRampToValueAtTime(0.0001, hit + 0.56);
  sub.connect(subGain);
  subGain.connect(out);
  sub.start(hit);
  sub.stop(hit + 0.6);

  // Shimmer chord (brighter triad for statue awakening, cooler for exit).
  const freqs = kind === 'awaken' ? [523.25, 659.25, 783.99, 1046.5] :
   kind === 'exit' ? [440, 392, 329.63] : [440, 554.37, 659.25];
  freqs.forEach((freq, i) => {
   const osc = ctx.createOscillator();
   osc.type = i % 2 === 0 ? 'triangle' : 'sine';
   osc.frequency.setValueAtTime(freq, hit);
   osc.frequency.exponentialRampToValueAtTime(freq * (kind === 'exit' ? 0.86 : 1.03), hit + 0.65);
   const gain = ctx.createGain();
   gain.gain.setValueAtTime(0.0001, now);
   gain.gain.setValueAtTime(0.11 / freqs.length * 2.4, hit);
   gain.gain.exponentialRampToValueAtTime(0.0001, hit + 0.72);
   osc.connect(gain);
   gain.connect(out);
   osc.start(hit);
   osc.stop(hit + 0.75);
  });

  // Air shockwave tail.
  const burst = ctx.createBufferSource();
  burst.buffer = this.noise;
  const burstFilter = ctx.createBiquadFilter();
  burstFilter.type = 'lowpass';
  burstFilter.frequency.setValueAtTime(4200, hit);
  burstFilter.frequency.exponentialRampToValueAtTime(240, hit + 0.42);
  const burstGain = ctx.createGain();
  burstGain.gain.setValueAtTime(0.0001, now);
  burstGain.gain.setValueAtTime(0.24, hit);
  burstGain.gain.exponentialRampToValueAtTime(0.0001, hit + 0.45);
  burst.connect(burstFilter);
  burstFilter.connect(burstGain);
  burstGain.connect(out);
  burst.start(hit);
  burst.stop(hit + 0.48);
 }

 playStatueHold(position = null) {
  if (!this.ready) return;
  const ctx = this.ctx, now = ctx.currentTime;
  const out = this.spatialOutput(position);
  for (const [freq, delay] of [[587.33, 0], [880, 0.09]]) {
   const osc = ctx.createOscillator();
   osc.type = 'sine';
   osc.frequency.setValueAtTime(freq, now + delay);
   const gain = ctx.createGain();
   gain.gain.setValueAtTime(0.0001, now);
   gain.gain.setValueAtTime(0.09, now + delay);
   gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.85);
   osc.connect(gain);
   gain.connect(out);
   osc.start(now + delay);
   osc.stop(now + delay + 0.9);
  }
 }

 playPortalWarp(position = null, accent = 'b') {
  if (!this.ready) return;
  const ctx = this.ctx, now = ctx.currentTime;
  const out = this.spatialOutput(position);
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  const start = accent === 'a' ? 280 : 340;
  const peak = accent === 'a' ? 860 : 1040;
  osc.frequency.setValueAtTime(start, now);
  osc.frequency.exponentialRampToValueAtTime(peak, now + 0.11);
  osc.frequency.exponentialRampToValueAtTime(start * 1.25, now + 0.32);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.22, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
  osc.connect(gain);
  gain.connect(out);
  osc.start(now);
  osc.stop(now + 0.36);

  const whoosh = ctx.createBufferSource();
  whoosh.buffer = this.noise;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(600, now);
  filter.frequency.exponentialRampToValueAtTime(2200, now + 0.14);
  filter.Q.setValueAtTime(2.5, now);
  const wGain = ctx.createGain();
  wGain.gain.setValueAtTime(0.14, now);
  wGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
  whoosh.connect(filter);
  filter.connect(wGain);
  wGain.connect(out);
  whoosh.start(now);
  whoosh.stop(now + 0.26);
 }

 playLensToggle(active) {
  if (!this.ready) return;
  const ctx = this.ctx, now = ctx.currentTime;
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(active ? 520 : 760, now);
  osc.frequency.exponentialRampToValueAtTime(active ? 980 : 420, now + 0.12);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.08, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
  osc.connect(gain);
  gain.connect(this.master);
  osc.start(now);
  osc.stop(now + 0.16);
 }

 playDimensionRift({ origin = null, entering = true } = {}) {
  if (!this.ready) return;
  const ctx = this.ctx, now = ctx.currentTime;
  const out = this.spatialOutput(origin);

  const air = ctx.createBufferSource();
  air.buffer = this.noise;
  air.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.Q.setValueAtTime(1.6, now);
  filter.frequency.setValueAtTime(entering ? 180 : 1900, now);
  filter.frequency.exponentialRampToValueAtTime(entering ? 1950 : 160, now + 1.15);
  const airGain = ctx.createGain();
  airGain.gain.setValueAtTime(0.0001, now);
  airGain.gain.linearRampToValueAtTime(0.18, now + 0.14);
  airGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.25);
  air.connect(filter);
  filter.connect(airGain);
  airGain.connect(out);
  air.start(now);
  air.stop(now + 1.3);

  const chord = entering ? [220, 329.63, 493.88, 659.25] : [493.88, 329.63, 220];
  chord.forEach((freq, i) => {
   const osc = ctx.createOscillator();
   osc.type = i === 0 ? 'triangle' : 'sine';
   osc.frequency.setValueAtTime(freq, now + 0.04 * i);
   osc.frequency.exponentialRampToValueAtTime(freq * (entering ? 1.06 : 0.82), now + 1.28);
   const gain = ctx.createGain();
   gain.gain.setValueAtTime(0.0001, now);
   gain.gain.linearRampToValueAtTime(0.065 / chord.length * 2.2, now + 0.16 + 0.04 * i);
   gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.35);
   osc.connect(gain);
   gain.connect(out);
   osc.start(now + 0.04 * i);
   osc.stop(now + 1.38);
  });
 }

 playConsolePress(position = null, enteringVr = true) {
  if (!this.ready) return;
  const ctx = this.ctx, now = ctx.currentTime;
  const out = this.spatialOutput(position);

  const click = ctx.createBufferSource();
  click.buffer = this.noise;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(1900, now);
  filter.Q.setValueAtTime(2.4, now);
  const cGain = ctx.createGain();
  cGain.gain.setValueAtTime(0.24, now);
  cGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);
  click.connect(filter);
  filter.connect(cGain);
  cGain.connect(out);
  click.start(now);
  click.stop(now + 0.04);

  const thump = ctx.createOscillator();
  thump.type = 'sine';
  thump.frequency.setValueAtTime(140, now);
  thump.frequency.exponentialRampToValueAtTime(52, now + 0.09);
  const tGain = ctx.createGain();
  tGain.gain.setValueAtTime(0.28, now);
  tGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
  thump.connect(tGain);
  tGain.connect(out);
  thump.start(now);
  thump.stop(now + 0.12);

  const notes = enteringVr ? [523.25, 783.99] : [659.25, 440];
  notes.forEach((freq, i) => {
   const t0 = now + 0.035 + i * 0.055;
   const osc = ctx.createOscillator();
   osc.type = 'triangle';
   osc.frequency.setValueAtTime(freq, t0);
   const g = ctx.createGain();
   g.gain.setValueAtTime(0.0001, now);
   g.gain.setValueAtTime(0.11, t0);
   g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.24);
   osc.connect(g);
   g.connect(out);
   osc.start(t0);
   osc.stop(t0 + 0.26);
  });
 }

 playRealityRip(position = null, enteringVr = true) {
  if (!this.ready) return;
  const ctx = this.ctx, now = ctx.currentTime;
  const out = this.spatialOutput(position);

  const tear = ctx.createBufferSource();
  tear.buffer = this.noise;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.setValueAtTime(1.8, now);
  bp.frequency.setValueAtTime(enteringVr ? 540 : 2100, now);
  bp.frequency.exponentialRampToValueAtTime(enteringVr ? 3200 : 420, now + 0.22);
  const tGain = ctx.createGain();
  tGain.gain.setValueAtTime(0.26, now);
  tGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
  tear.connect(bp);
  bp.connect(tGain);
  tGain.connect(out);
  tear.start(now);
  tear.stop(now + 0.27);

  const swell = ctx.createOscillator();
  swell.type = 'sine';
  swell.frequency.setValueAtTime(enteringVr ? 293.66 : 493.88, now + 0.02);
  swell.frequency.exponentialRampToValueAtTime(enteringVr ? 587.33 : 246.94, now + 0.34);
  const sGain = ctx.createGain();
  sGain.gain.setValueAtTime(0.0001, now);
  sGain.gain.linearRampToValueAtTime(0.16, now + 0.08);
  sGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);
  swell.connect(sGain);
  sGain.connect(out);
  swell.start(now + 0.02);
  swell.stop(now + 0.4);
 }

 stopAmbience(immediate = false) {
  const voice = this.ambience;
  if (!voice || !this.ctx) return;
  this.ambience = null;
  const now = this.ctx.currentTime;
  const fade = immediate ? 0.02 : 0.35;
  try {
   voice.gain.gain.cancelScheduledValues(now);
   voice.gain.gain.setValueAtTime(Math.max(0.0001, voice.gain.gain.value), now);
   voice.gain.gain.exponentialRampToValueAtTime(0.0001, now + fade);
   voice.padA.stop(now + fade + 0.03);
   voice.padB.stop(now + fade + 0.03);
   voice.air.stop(now + fade + 0.03);
  } catch {}
 }

 updateEnvironmentAmbience(profile, level = 0) {
  if (!this.ready) return;
  const clamped = Math.max(0, Math.min(1, level ?? 0));
  if (!profile || profile === 'none' || clamped <= 0.005) {
   if (this.ambience) this.stopAmbience(false);
   return;
  }
  const presets = {
   starlight: { padA: 110, padB: 164.81, filter: 420, air: 0.03, pad: 0.038 },
   lakeside: { padA: 130.81, padB: 196.0, filter: 680, air: 0.045, pad: 0.032 },
   mountain: { padA: 146.83, padB: 220.0, filter: 920, air: 0.06, pad: 0.026 },
   hall: { padA: 98.0, padB: 146.83, filter: 360, air: 0.018, pad: 0.044 },
  };
  const cfg = presets[profile] ?? presets.starlight;
  if (!this.ambience || this.ambience.profile !== profile) {
   if (this.ambience) this.stopAmbience(true);
   const ctx = this.ctx, now = ctx.currentTime;
   const gain = ctx.createGain();
   gain.gain.setValueAtTime(0.0001, now);
   gain.connect(this.master);

   const padA = ctx.createOscillator();
   padA.type = 'sine';
   padA.frequency.setValueAtTime(cfg.padA, now);
   const padB = ctx.createOscillator();
   padB.type = 'triangle';
   padB.frequency.setValueAtTime(cfg.padB, now);
   const padGain = ctx.createGain();
   padGain.gain.setValueAtTime(cfg.pad, now);
   padA.connect(padGain);
   padB.connect(padGain);
   padGain.connect(gain);

   const air = ctx.createBufferSource();
   air.buffer = this.noise;
   air.loop = true;
   const filter = ctx.createBiquadFilter();
   filter.type = 'lowpass';
   filter.frequency.setValueAtTime(cfg.filter, now);
   const airGain = ctx.createGain();
   airGain.gain.setValueAtTime(cfg.air, now);
   air.connect(filter);
   filter.connect(airGain);
   airGain.connect(gain);

   padA.start(now);
   padB.start(now);
   air.start(now);
   this.ambience = { profile, gain, padA, padB, air };
  }
  const now = this.ctx.currentTime;
  this.ambience.gain.gain.setTargetAtTime(Math.max(0.0001, clamped), now, 0.08);
 }

 dispose() {
  this.clearTrack();
  this.stopCharge(true);
  this.stopAmbience(true);
  if (this.ctx && this.ctx.state !== 'closed') {
   this.ctx.close().catch(() => {});
  }
  this.ctx = null;
  this.master = null;
  this.noise = null;
 }
}
