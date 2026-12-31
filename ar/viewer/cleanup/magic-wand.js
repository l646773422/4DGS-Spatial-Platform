/**
 * 3D Spatial Flood Fill Magic Wand + One-Click Isolated Floating Island Cleanup
 * + CPU Screen-Space Ray Picker Fallback.
 *
 * Clean-Room standalone ESM implementation (zero external dependencies):
 *   - Flat Int32Array linked-list SpatialHashGrid (zero GC overhead, ~5 ms build for 400k splats)
 *   - 3D BFS Flood Fill with joint spatial radius / scale multiplier, CIE Lab color tolerance,
 *     and opacity tolerance, strictly respecting LOCKED | HIDDEN | DELETED & 4D timeScope
 *   - Linear-time connected-components pass for one-click isolated floating island detection
 *   - Pure-JS CPU ray/screen-space picker for Node.js tests and non-WebGL fallback
 */

import { SPLAT_NON_SELECTABLE } from './state-store.js';
import { rgbToLab, deltaE76 } from './eyedropper.js';

function nextPow2(v) {
  let p = 1;
  while (p < v) p <<= 1;
  return p;
}

/**
 * Compact flat-array 3D Spatial Hash Grid (zero per-cell JS object allocation).
 * Hash collisions are safely disambiguated by exact Euclidean distance checks.
 */
export class SpatialHashGrid {
  constructor(pos, count, cellSize) {
    const t0 = performance.now();
    this.pos = pos;
    this.count = count | 0;
    this.cellSize = Math.max(1e-4, Number(cellSize) || 0.05);
    this.invCell = 1 / this.cellSize;
    this.tableSize = nextPow2(Math.max(1024, Math.min(262144, this.count)));
    this.mask = this.tableSize - 1;
    this.head = new Int32Array(this.tableSize);
    this.head.fill(-1);
    this.next = new Int32Array(this.count);

    const inv = this.invCell;
    const mask = this.mask;
    const head = this.head;
    const next = this.next;
    for (let i = 0, p3 = 0; i < this.count; i++, p3 += 3) {
      const ix = Math.floor(pos[p3] * inv) | 0;
      const iy = Math.floor(pos[p3 + 1] * inv) | 0;
      const iz = Math.floor(pos[p3 + 2] * inv) | 0;
      const h = (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & mask;
      next[i] = head[h];
      head[h] = i;
    }
    this.buildMs = performance.now() - t0;
  }

  hashCell(ix, iy, iz) {
    return (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & this.mask;
  }
}

/**
 * 3D Flood Fill (Magic Wand) growing from `seedIndex` across spatially connected splats.
 *
 * Returns `{ indices: Uint32Array, count, hitLimit, elapsedMs, gridBuildMs }`.
 */
export function floodFillFromSeed(soa, stateData, seedIndex, opts = {}) {
  const t0 = performance.now();
  const count = soa?.count | 0;
  if (!(count > 0) || seedIndex < 0 || seedIndex >= count) {
    return { indices: new Uint32Array(0), count: 0, hitLimit: false, elapsedMs: 0, gridBuildMs: 0 };
  }
  if (stateData && (stateData[seedIndex] & SPLAT_NON_SELECTABLE)) {
    return { indices: new Uint32Array(0), count: 0, hitLimit: false, elapsedMs: 0, gridBuildMs: 0 };
  }
  const timeMask = opts.timeMask || null;
  if (timeMask && !timeMask[seedIndex]) {
    return { indices: new Uint32Array(0), count: 0, hitLimit: false, elapsedMs: 0, gridBuildMs: 0 };
  }

  const pos = opts.pos || soa.pos;
  const scale = soa.scale;
  const rgb = soa.rgb;
  const alpha = soa.alpha;

  const baseRadius = Math.max(1e-4, Number(opts.radius) || 0.06);
  const scaleMult = Math.max(0, Number(opts.scaleMultiplier) || 0);
  const maxSplats = Math.max(1, Math.min(count, Math.floor(Number(opts.maxSplats) || 150000)));
  const useColor = Boolean(opts.useColorTolerance);
  const colorTol = Math.max(0, Number(opts.colorTolerance) || 24);
  const useOpacity = Boolean(opts.useOpacityTolerance);
  const opacityTol = Math.max(0, Number(opts.opacityTolerance) || 0.25);

  const seedScale = scale
    ? Math.max(scale[seedIndex * 3], scale[seedIndex * 3 + 1], scale[seedIndex * 3 + 2])
    : 0;
  const effRadius = Math.max(baseRadius, seedScale * scaleMult);
  const effR2 = effRadius * effRadius;

  let grid = opts.grid || null;
  let gridBuildMs = 0;
  if (!grid || grid.pos !== pos || grid.count !== count || Math.abs(grid.cellSize - effRadius) > effRadius * 0.25) {
    grid = new SpatialHashGrid(pos, count, effRadius);
    gridBuildMs = grid.buildMs;
  }

  const seedLab = useColor
    ? rgbToLab(rgb[seedIndex * 3], rgb[seedIndex * 3 + 1], rgb[seedIndex * 3 + 2])
    : null;
  const seedAlpha = alpha[seedIndex];

  const visited = new Uint8Array(count);
  const queue = new Uint32Array(maxSplats);
  // Copy bucket head/next links so visited nodes can be unlinked in O(1),
  // eliminating O(k^2) re-scans inside dense spatial cells.
  const curHead = grid.head.slice();
  const curNext = grid.next.slice();
  let qHead = 0;
  let qTail = 0;
  let hitLimit = false;

  visited[seedIndex] = 1;
  queue[qTail++] = seedIndex;

  const invCell = grid.invCell;
  const mask = grid.mask;
  const stepSpan = Math.max(1, Math.ceil(effRadius * invCell));

  while (qHead < qTail) {
    const cur = queue[qHead++];
    const c3 = cur * 3;
    const cx = pos[c3], cy = pos[c3 + 1], cz = pos[c3 + 2];
    const gx = Math.floor(cx * invCell) | 0;
    const gy = Math.floor(cy * invCell) | 0;
    const gz = Math.floor(cz * invCell) | 0;

    for (let dz = -stepSpan; dz <= stepSpan; dz++) {
      for (let dy = -stepSpan; dy <= stepSpan; dy++) {
        for (let dx = -stepSpan; dx <= stepSpan; dx++) {
          const h = (Math.imul(gx + dx, 73856093) ^ Math.imul(gy + dy, 19349663) ^ Math.imul(gz + dz, 83492791)) & mask;
          let prev = -1;
          for (let nb = curHead[h]; nb !== -1;) {
            const nxt = curNext[nb];
            if (visited[nb] || (stateData && (stateData[nb] & SPLAT_NON_SELECTABLE)) || (timeMask && !timeMask[nb])) {
              if (prev === -1) curHead[h] = nxt; else curNext[prev] = nxt;
              nb = nxt;
              continue;
            }

            const n3 = nb * 3;
            const ddx = pos[n3] - cx;
            const ddy = pos[n3 + 1] - cy;
            const ddz = pos[n3 + 2] - cz;
            if (ddx * ddx + ddy * ddy + ddz * ddz > effR2) {
              prev = nb;
              nb = nxt;
              continue;
            }

            if (useOpacity && Math.abs(alpha[nb] - seedAlpha) > opacityTol) {
              // Seed-relative opacity check failed -> can never pass later either, unlink permanently!
              if (prev === -1) curHead[h] = nxt; else curNext[prev] = nxt;
              nb = nxt;
              continue;
            }
            if (useColor) {
              const nbLab = rgbToLab(rgb[n3], rgb[n3 + 1], rgb[n3 + 2]);
              if (deltaE76(seedLab, nbLab) > colorTol) {
                if (prev === -1) curHead[h] = nxt; else curNext[prev] = nxt;
                nb = nxt;
                continue;
              }
            }

            visited[nb] = 1;
            if (prev === -1) curHead[h] = nxt; else curNext[prev] = nxt;
            if (qTail >= maxSplats) {
              hitLimit = true;
              break;
            }
            queue[qTail++] = nb;
            nb = nxt;
          }
          if (hitLimit) break;
        }
        if (hitLimit) break;
      }
      if (hitLimit) break;
    }
    if (hitLimit) break;
  }

  return {
    indices: queue.slice(0, qTail),
    count: qTail,
    hitLimit,
    elapsedMs: performance.now() - t0,
    gridBuildMs,
    grid,
  };
}

/**
 * One-Click Isolated Floating Island Detection.
 *
 * Partitions all active, unlocked, in-time-scope splats into 3D connected components
 * under `connectRadius` and collects every small disconnected island with
 * `componentSize <= maxIslandSize` (never selecting the largest main subject component).
 */
export function findIsolatedIslands(soa, stateData, opts = {}) {
  const t0 = performance.now();
  const count = soa?.count | 0;
  if (!(count > 0)) {
    return { indices: new Uint32Array(0), islandCount: 0, totalIslandsPoints: 0, mainComponentSize: 0, componentCount: 0, elapsedMs: 0 };
  }

  const pos = opts.pos || soa.pos;
  const timeMask = opts.timeMask || null;
  const radius = Math.max(1e-4, Number(opts.radius) || 0.08);
  const r2 = radius * radius;
  const maxIslandRatio = Number(opts.maxIslandRatio) || 0;

  let eligibleCount = 0;
  for (let i = 0; i < count; i++) {
    if (stateData && (stateData[i] & SPLAT_NON_SELECTABLE)) continue;
    if (timeMask && !timeMask[i]) continue;
    eligibleCount++;
  }
  if (eligibleCount <= 1) {
    return { indices: new Uint32Array(0), islandCount: 0, totalIslandsPoints: 0, mainComponentSize: eligibleCount, componentCount: eligibleCount, elapsedMs: performance.now() - t0 };
  }

  const maxIslandSize = Math.max(
    1,
    Math.floor(
      opts.maxIslandSize != null
        ? Number(opts.maxIslandSize)
        : (maxIslandRatio > 0 ? eligibleCount * maxIslandRatio : 300)
    )
  );

  let grid = opts.grid || null;
  if (!grid || grid.pos !== pos || grid.count !== count || Math.abs(grid.cellSize - radius) > radius * 0.2) {
    grid = new SpatialHashGrid(pos, count, radius);
  }

  const invCell = grid.invCell;
  const curHead = grid.head.slice();
  const curNext = grid.next.slice();
  const mask = grid.mask;

  const visited = new Uint8Array(count);
  const queue = new Uint32Array(eligibleCount);
  const compOffsets = [];
  const compSizes = [];
  const allMembers = new Uint32Array(eligibleCount);
  let memberCursor = 0;
  let largestCompIdx = -1;
  let largestCompSize = 0;

  for (let i = 0; i < count; i++) {
    if (visited[i]) continue;
    if (stateData && (stateData[i] & SPLAT_NON_SELECTABLE)) continue;
    if (timeMask && !timeMask[i]) continue;

    let qHead = 0;
    let qTail = 0;
    visited[i] = 1;
    queue[qTail++] = i;

    while (qHead < qTail) {
      const cur = queue[qHead++];
      const c3 = cur * 3;
      const cx = pos[c3], cy = pos[c3 + 1], cz = pos[c3 + 2];
      const gx = Math.floor(cx * invCell) | 0;
      const gy = Math.floor(cy * invCell) | 0;
      const gz = Math.floor(cz * invCell) | 0;

      for (let dz = -1; dz <= 1; dz++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const h = (Math.imul(gx + dx, 73856093) ^ Math.imul(gy + dy, 19349663) ^ Math.imul(gz + dz, 83492791)) & mask;
            let prev = -1;
            for (let nb = curHead[h]; nb !== -1;) {
              const nxt = curNext[nb];
              if (visited[nb] || (stateData && (stateData[nb] & SPLAT_NON_SELECTABLE)) || (timeMask && !timeMask[nb])) {
                if (prev === -1) curHead[h] = nxt; else curNext[prev] = nxt;
                nb = nxt;
                continue;
              }
              const n3 = nb * 3;
              const ddx = pos[n3] - cx;
              const ddy = pos[n3 + 1] - cy;
              const ddz = pos[n3 + 2] - cz;
              if (ddx * ddx + ddy * ddy + ddz * ddz > r2) {
                prev = nb;
                nb = nxt;
                continue;
              }
              visited[nb] = 1;
              if (prev === -1) curHead[h] = nxt; else curNext[prev] = nxt;
              queue[qTail++] = nb;
              nb = nxt;
            }
          }
        }
      }
    }

    const compIdx = compSizes.length;
    compOffsets.push(memberCursor);
    compSizes.push(qTail);
    allMembers.set(queue.subarray(0, qTail), memberCursor);
    memberCursor += qTail;
    if (qTail > largestCompSize) {
      largestCompSize = qTail;
      largestCompIdx = compIdx;
    }
  }

  let islandCount = 0;
  let totalIslandsPoints = 0;
  for (let c = 0; c < compSizes.length; c++) {
    if (c === largestCompIdx) continue;
    if (compSizes[c] <= maxIslandSize) {
      islandCount++;
      totalIslandsPoints += compSizes[c];
    }
  }

  const indices = new Uint32Array(totalIslandsPoints);
  let outPos = 0;
  for (let c = 0; c < compSizes.length; c++) {
    if (c === largestCompIdx) continue;
    const sz = compSizes[c];
    if (sz <= maxIslandSize) {
      const start = compOffsets[c];
      indices.set(allMembers.subarray(start, start + sz), outPos);
      outPos += sz;
    }
  }

  return {
    indices,
    islandCount,
    totalIslandsPoints,
    mainComponentSize: largestCompSize,
    componentCount: compSizes.length,
    elapsedMs: performance.now() - t0,
    grid,
  };
}

/**
 * Pure-JS CPU screen-space ray/cone splat picker fallback (for Node.js unit tests
 * or non-WebGL fallback). Finds front-most visible splat within `pickRadiusPx` of click.
 */
export function pickSplatByRayCpu(pos, scale, alpha, stateData, count, mvp, viewW, viewH, clickX, clickY, {
  pickRadiusPx = 10,
  minAlpha = 0.02,
} = {}) {
  if (!(count > 0) || !(viewW > 0) || !(viewH > 0)) return -1;
  const m0 = mvp[0], m1 = mvp[1], m2 = mvp[2], m3 = mvp[3];
  const m4 = mvp[4], m5 = mvp[5], m6 = mvp[6], m7 = mvp[7];
  const m8 = mvp[8], m9 = mvp[9], m10 = mvp[10], m11 = mvp[11];
  const m12 = mvp[12], m13 = mvp[13], m14 = mvp[14], m15 = mvp[15];
  const halfW = viewW * 0.5;
  const halfH = viewH * 0.5;
  const focalPx = Math.max(viewW, viewH) * 0.8;

  let bestIdx = -1;
  let bestZ = Infinity;

  for (let i = 0, p3 = 0; i < count; i++, p3 += 3) {
    if (stateData && (stateData[i] & 12)) continue; // skip HIDDEN | DELETED
    if (alpha && alpha[i] < minAlpha) continue;
    const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
    const cw = m3 * x + m7 * y + m11 * z + m15;
    if (!(cw > 1e-5)) continue;
    const cz = m2 * x + m6 * y + m10 * z + m14;
    if (cz < -cw || cz > cw) continue;
    const invW = 1 / cw;
    const ndcZ = cz * invW;
    if (ndcZ >= bestZ) continue;
    const sx = ((m0 * x + m4 * y + m8 * z + m12) * invW + 1) * halfW;
    const sy = (1 - (m1 * x + m5 * y + m9 * z + m13) * invW) * halfH;
    const sMax = scale ? Math.max(scale[p3], scale[p3 + 1], scale[p3 + 2]) : 0;
    const hitR = Math.max(pickRadiusPx, Math.min(48, (sMax * focalPx) * invW));
    const dx = sx - clickX;
    const dy = sy - clickY;
    if (dx * dx + dy * dy <= hitR * hitR) {
      bestZ = ndcZ;
      bestIdx = i;
    }
  }
  return bestIdx;
}
