import {add,dot,norm,scale,sub,unit} from '../../objects/hand-space.js';
import {direction,inverseRigid,point,translated} from '../../spatial/math.js';

export const CONSOLE_ID = 'dimension-console';
export const CONSOLE_ENTRY = {id: CONSOLE_ID, kind: 'console', name: '维度操作台'};
export const CONSOLE_HEIGHT = 0.92;
export const CONSOLE_TILT = (16 * Math.PI) / 180;
export const CONSOLE_DECK_LOCAL = [0, CONSOLE_HEIGHT, 0.015];
export const CONSOLE_DECK_RIGHT = [1, 0, 0];
export const CONSOLE_DECK_UP = [0, -Math.sin(CONSOLE_TILT), Math.cos(CONSOLE_TILT)];
export const CONSOLE_DECK_NORMAL = [0, Math.cos(CONSOLE_TILT), Math.sin(CONSOLE_TILT)];
export const CONSOLE_BUTTON_RADIUS = 0.078;
export const CONSOLE_BUTTON_REST = 0.036;
export const CONSOLE_BUTTON_TRAVEL = 0.026;
export const CONSOLE_COOLDOWN_MS = 900;

const clamp01 = v => Math.max(0, Math.min(1, v));
const valid = p => p?.length === 3 && p.every(Number.isFinite);

export function consolePose([x, y, z], viewer) {
 const yaw = Math.atan2(viewer[0] - x, viewer[2] - z);
 const sin = Math.sin(yaw), cos = Math.cos(yaw);
 const matrix = translated(x, y, z);
 matrix[0] = cos;
 matrix[2] = -sin;
 matrix[8] = sin;
 matrix[10] = cos;
 return matrix;
}

export function createConsole(id, fixedPose, {sizeScale = 1, onFloor = true} = {}) {
 return {
  id,
  kind: 'console',
  entry: CONSOLE_ENTRY,
  fixedPose,
  sizeScale,
  onFloor,
  press: 0,
  hover: 0,
  latched: false,
  cooldownUntil: -Infinity,
  pulseAt: -Infinity,
 };
}

export function adjustConsole(item, size, turn) {
 const prev = item.fixedPose;
 const yaw = Math.atan2(prev[8], prev[10]) + turn;
 const sin = Math.sin(yaw), cos = Math.cos(yaw);
 const next = translated(prev[12], prev[13], prev[14]);
 next[0] = next[10] = cos;
 next[8] = sin;
 next[2] = -sin;
 item.fixedPose = next;
 item.sizeScale = size;
 return item;
}

export function consoleButtonWorld(item) {
 const s = item.sizeScale ?? 1;
 const baseLocal = scale(CONSOLE_DECK_LOCAL, s);
 const centerLocal = add(baseLocal, scale(CONSOLE_DECK_NORMAL, CONSOLE_BUTTON_REST * s));
 return {
  base: point(item.fixedPose, baseLocal),
  center: point(item.fixedPose, centerLocal),
  normal: unit(direction(item.fixedPose, CONSOLE_DECK_NORMAL)),
  radius: CONSOLE_BUTTON_RADIUS * s,
 };
}

export function aimConsoleButton(ray, consoles) {
 if (!ray || !consoles?.length) return null;
 const dir = unit(ray.direction);
 let closest = null;
 for (const item of consoles) {
  const btn = consoleButtonWorld(item);
  const rEff = btn.radius * 1.28;
  const oc = sub(btn.center, ray.origin);
  const proj = dot(oc, dir);
  if (proj < -rEff || proj > 4.5) continue;
  const d2 = dot(oc, oc) - proj * proj;
  if (d2 > rEff * rEff) continue;
  const dist = Math.max(0.01, proj - Math.sqrt(Math.max(0, rEff * rEff - d2)));
  if (closest && dist >= closest.rayDistance) continue;
  closest = {
   consoleItem: item,
   hit: add(ray.origin, scale(dir, dist)),
   rayDistance: dist,
   buttonCenter: btn.center,
  };
 }
 return closest;
}

function handProbes(hand) {
 const j = hand?.joints;
 if (!j) return [];
 const out = [];
 if (valid(j[8])) out.push(j[8]);
 if (valid(j[12])) out.push(j[12]);
 if (valid(j[0]) && valid(j[5]) && valid(j[17])) {
  out.push(add(scale(j[0], 0.38), scale(add(j[5], j[17]), 0.31)));
 }
 return out;
}

export function updateConsoles(consoles, {leftHand, rightHand, time, elapsed = 16, allowed = true}) {
 if (!consoles?.length) return {triggered: null, active: false};
 const dt = Math.max(1, Math.min(100, Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 16));
 const probes = [...handProbes(leftHand), ...handProbes(rightHand)];
 let triggered = null;
 let active = false;

 for (const item of consoles) {
  const s = item.sizeScale ?? 1;
  const inv = inverseRigid(item.fixedPose);
  let targetHover = 0;
  let targetPress = 0;

  for (const worldPos of probes) {
   const p = scale(point(inv, worldPos), 1 / s);
   const rel = sub(p, CONSOLE_DECK_LOCAL);
   const along = dot(rel, CONSOLE_DECK_NORMAL);
   const perp = sub(rel, scale(CONSOLE_DECK_NORMAL, along));
   const radial = norm(perp);
   const gap = Math.hypot(Math.max(0, radial - CONSOLE_BUTTON_RADIUS * 1.15), Math.max(0, along - CONSOLE_BUTTON_REST));
   if (along >= -0.06 && along <= CONSOLE_BUTTON_REST + 0.18) {
    targetHover = Math.max(targetHover, 1 - clamp01(gap / 0.18));
   }
   if (radial <= CONSOLE_BUTTON_RADIUS * 1.28 && along >= -0.045 && along <= CONSOLE_BUTTON_REST + 0.015) {
    const depth = (CONSOLE_BUTTON_REST + 0.008 - along) / (CONSOLE_BUTTON_TRAVEL + 0.006);
    targetPress = Math.max(targetPress, clamp01(depth));
   }
  }

  const pressLerp = targetPress >= item.press ? Math.min(1, Math.max(0.75, dt / 18)) : clamp01(dt / 120);
  item.press += (targetPress - item.press) * pressLerp;
  item.hover += (targetHover - item.hover) * clamp01(dt / 90);

  if (targetPress < 0.2 && time >= item.cooldownUntil - CONSOLE_COOLDOWN_MS + 180) {
   item.latched = false;
  }

  if (allowed && !triggered && !item.latched && item.press >= 0.68 && time >= item.cooldownUntil) {
   item.latched = true;
   item.cooldownUntil = time + CONSOLE_COOLDOWN_MS;
   item.pulseAt = time;
   const btn = consoleButtonWorld(item);
   triggered = {consoleItem: item, origin: btn.center};
  }

  if (item.press > 0.15 || item.hover > 0.45) active = true;
 }

 return {triggered, active};
}
