// Travel and light envelopes are sampled by absolute time for seeking and stereo.
export const DURATION = 24.0;
export const VIEWER_Y = 1.55;
export const VIEWER_Z = 4.2;

export function clamp01(x) {
 return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

export function smoothstep(a, b, x) {
 const u = clamp01((x - a) / (b - a));
 return u * u * (3 - 2 * u);
}

export const PEAK_TIME = 4.1;

export function velocityAt(t) {
 if (t <= 1.40 || t >= 10.60) return 0;
 if (t < 2.65) return 10 * smoothstep(1.40, 2.65, t);
 if (t < PEAK_TIME) return 10 + 46 * smoothstep(2.65, PEAK_TIME, t);
 // Single continuous inertia coast-down from 56 m/s -> 0 m/s (no sudden brake after the stardust wave!)
 const brake = smoothstep(PEAK_TIME, 10.60, t);
 return 56 * Math.pow(1 - brake, 1.35);
}

// Integrate once at 50 ms intervals, then interpolate without frame history.
const SAMPLES = 480;
const DIST_LUT = new Float32Array(SAMPLES + 1);
{
 const dt = DURATION / SAMPLES;
 let acc = 0;
 for (let i = 1; i <= SAMPLES; i++) {
  const t0 = (i - 1) * dt;
  const t1 = i * dt;
  const tm = 0.5 * (t0 + t1);
  acc += (dt / 6) * (velocityAt(t0) + 4 * velocityAt(tm) + velocityAt(t1));
  DIST_LUT[i] = acc;
 }
}

export const TOTAL_TRAVEL = DIST_LUT[SAMPLES];

export function travelAt(t) {
 if (t <= 0) return 0;
 if (t >= DURATION) return TOTAL_TRAVEL;
 const f = (t / DURATION) * SAMPLES;
 const i = Math.min(SAMPLES - 1, Math.floor(f));
 const frac = f - i;
 return DIST_LUT[i] + (DIST_LUT[i + 1] - DIST_LUT[i]) * frac;
}

export function sampleTimeline(state, out = {}) {
 const standby = !!state.standby;
 const still = !!state.reducedMotion;
 const t = standby ? 0 : Math.max(0, Math.min(DURATION, state.time ?? 0));
 out.t = t;
 out.standby = standby;
 out.still = still;
 out.clock = still ? 0 : standby ? (state.standbyClock ?? 0) : t;
 out.speed = still ? 0 : velocityAt(t);
 out.speedNorm = out.speed / 56;
 out.travel = still ? 0 : travelAt(t);
 out.remain = still ? 0 : TOTAL_TRAVEL - out.travel;
 out.rush = still ? 0 : smoothstep(2.70, PEAK_TIME, t) * (1 - smoothstep(PEAK_TIME, 5.20, t));
 out.starDensity = standby ? 0.32 : 0.36 + 0.38 * out.rush;
 out.starsAlpha = standby ? 0.36 : smoothstep(1.4, 2.35, t) * (1 - smoothstep(8.50, 10.50, t));
 out.nebulaAlpha = smoothstep(1.45, 3.00, t) * (1 - smoothstep(8.60, 10.60, t));

 const fade = 1 - smoothstep(21.30, 22.15, t);
 // Keep delicate tiny accent stars softly twinkling through the post-rush glide AND dark cavern periphery
 out.accentStarsAlpha = standby ? 0.36 : smoothstep(1.25, 2.25, t) * (1 - 0.52 * smoothstep(9.20, 11.40, t)) * fade;
 out.grottoAlpha = smoothstep(8.10, 10.35, t) * fade;
 out.beamAlpha = smoothstep(8.75, 11.15, t) * fade;
 out.heroAlpha = smoothstep(9.85, 11.45, t) * (1 - smoothstep(17.90, 18.60, t));
 out.focus = smoothstep(18.15, 19.55, t);
 out.evaporation = smoothstep(21.00, 22.10, t);
 return out;
}
