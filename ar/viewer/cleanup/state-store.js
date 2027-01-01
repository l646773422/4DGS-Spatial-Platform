/**
 * Clean-Room Per-Splat State Bitmask, Set-Operation Selection Engine,
 * Sparse Diff EditHistory (Undo/Redo), and 4D Time Scope Manager.
 *
 * State bitmask architecture inspired by SuperSplat (MIT) concepts;
 * Clean-Room standalone pure ESM implementation with zero external dependencies.
 *
 * Bitmask layout (Uint8Array, 1 byte per splat):
 *   Bit 0 (1): SELECTED — highlighted in viewport, target of Lock/Hide/Delete
 *   Bit 1 (2): LOCKED   — protected from selection changes, hiding, and deletion
 *   Bit 2 (4): HIDDEN   — culled in vertex shader with zero fragment cost, restorable
 *   Bit 3 (8): DELETED  — soft-deleted in vertex shader; physically stripped on Clean Export
 */

export const SPLAT_NONE = 0;
export const SPLAT_SELECTED = 1;
export const SPLAT_LOCKED = 2;
export const SPLAT_HIDDEN = 4;
export const SPLAT_DELETED = 8;
export const SPLAT_NON_SELECTABLE = SPLAT_LOCKED | SPLAT_HIDDEN | SPLAT_DELETED;

export const SELECTION_MODES = Object.freeze(['set', 'add', 'remove', 'intersect']);

/**
 * Returns true if a sparse diff toggles SPLAT_DELETED on at least one splat.
 */
export function diffTouchesDeleted(diff) {
  if (!diff || !diff.indices?.length) return false;
  const { prev, next } = diff;
  for (let i = 0; i < prev.length; i++) {
    if ((prev[i] & SPLAT_DELETED) !== (next[i] & SPLAT_DELETED)) return true;
  }
  return false;
}

/**
 * Evaluate whether an FTC1 4D splat is active inside a time window [tStart, tEnd].
 * A splat is active if its static marginal gate >= 0.5 or its temporal Gaussian
 * support [tCenter - 3*sigma, tCenter + 3*sigma] overlaps [tStart, tEnd].
 */
export function isFtcSplatInTimeWindow(timeCenter, timeSigma, timeGate, index, tStart, tEnd) {
  if (!timeCenter) return true;
  const gate = timeGate ? timeGate[index] : 0;
  if (gate >= 0.5) return true;
  const tc = timeCenter[index];
  const sig = timeSigma ? Math.max(0, timeSigma[index]) : 0;
  const radius = sig > 0 ? sig * 3.0 : 1e-4;
  return (tc + radius) >= tStart && (tc - radius) <= tEnd;
}

/**
 * Build a Uint8Array(count) mask (1 = in scope, 0 = outside scope) for FTC1 time windows.
 * Returns null when timeScope is 'all' or no temporal fields exist.
 */
export function buildFtcTimeMask(soa, timeScope) {
  if (!soa || !timeScope || timeScope.mode !== 'window' || !soa.timeCenter) return null;
  const count = soa.count;
  const tStart = Math.min(timeScope.tStart ?? 0, timeScope.tEnd ?? Infinity);
  const tEnd = Math.max(timeScope.tStart ?? 0, timeScope.tEnd ?? Infinity);
  const { timeCenter, timeSigma, timeGate } = soa;
  const mask = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (isFtcSplatInTimeWindow(timeCenter, timeSigma, timeGate, i, tStart, tEnd)) {
      mask[i] = 1;
    }
  }
  return mask;
}

/**
 * Build a clean sparse diff by comparing prev/next transitions collected during an edit.
 */
function buildSparseDiff(indicesBuf, prevBuf, nextBuf, length) {
  if (length <= 0) return null;
  return {
    indices: indicesBuf.slice(0, length),
    prev: prevBuf.slice(0, length),
    next: nextBuf.slice(0, length),
  };
}

/**
 * Per-frame (or single-clip) Uint8Array state container with fast cached counters
 * and dirty-row tracking for zero-rebuild GPU texSubImage2D uploads.
 */
export class SplatStateBuffer {
  constructor(count) {
    this.count = Math.max(0, count | 0);
    this.data = new Uint8Array(this.count);
    this.selected = 0;
    this.locked = 0;
    this.hidden = 0;
    this.deleted = 0;
    this.dirtyMinRow = 0;
    this.dirtyMaxRow = Math.max(0, Math.ceil(this.count / 1024) - 1);
    this.dirty = true;
  }

  get active() {
    return this.count - this.hidden - this.deleted;
  }

  get surviving() {
    return this.count - this.deleted;
  }

  getCounts() {
    return {
      total: this.count,
      active: this.active,
      surviving: this.surviving,
      selected: this.selected,
      locked: this.locked,
      hidden: this.hidden,
      deleted: this.deleted,
    };
  }

  _adjustCounts(oldVal, newVal) {
    if (oldVal === newVal) return;
    const oldSel = oldVal & SPLAT_SELECTED;
    const newSel = newVal & SPLAT_SELECTED;
    if (oldSel !== newSel) this.selected += newSel ? 1 : -1;

    const oldLock = oldVal & SPLAT_LOCKED;
    const newLock = newVal & SPLAT_LOCKED;
    if (oldLock !== newLock) this.locked += newLock ? 1 : -1;

    const oldHid = oldVal & SPLAT_HIDDEN;
    const newHid = newVal & SPLAT_HIDDEN;
    if (oldHid !== newHid) this.hidden += newHid ? 1 : -1;

    const oldDel = oldVal & SPLAT_DELETED;
    const newDel = newVal & SPLAT_DELETED;
    if (oldDel !== newDel) this.deleted += newDel ? 1 : -1;
  }

  _markDirtyIndex(index) {
    const row = index >>> 10;
    if (!this.dirty) {
      this.dirty = true;
      this.dirtyMinRow = row;
      this.dirtyMaxRow = row;
    } else {
      if (row < this.dirtyMinRow) this.dirtyMinRow = row;
      if (row > this.dirtyMaxRow) this.dirtyMaxRow = row;
    }
  }

  clearDirty() {
    this.dirty = false;
    this.dirtyMinRow = 0;
    this.dirtyMaxRow = -1;
  }

  /**
   * Apply a sparse diff forward (undo=false) or backward (undo=true).
   */
  applyDiff(diff, undo = false) {
    if (!diff || !diff.indices.length) return;
    const { indices, prev, next } = diff;
    const src = undo ? prev : next;
    const data = this.data;
    let minRow = Infinity;
    let maxRow = -1;
    for (let k = 0; k < indices.length; k++) {
      const idx = indices[k];
      const oldVal = data[idx];
      const newVal = src[k];
      if (oldVal !== newVal) {
        data[idx] = newVal;
        this._adjustCounts(oldVal, newVal);
        const row = idx >>> 10;
        if (row < minRow) minRow = row;
        if (row > maxRow) maxRow = row;
      }
    }
    if (maxRow >= 0) {
      if (!this.dirty) {
        this.dirty = true;
        this.dirtyMinRow = minRow;
        this.dirtyMaxRow = maxRow;
      } else {
        if (minRow < this.dirtyMinRow) this.dirtyMinRow = minRow;
        if (maxRow > this.dirtyMaxRow) this.dirtyMaxRow = maxRow;
      }
    }
  }

  /**
   * Unified selection set operation:
   *   mode: 'set' | 'add' | 'remove' | 'intersect'
   *   target:
   *     - Function (i) => boolean
   *     - Uint8Array(count) boolean mask (non-zero = hit)
   *     - Uint32Array / Array<number> of hit indices (Phase 2 Flood Fill / Eyedropper hook)
   *   timeMask: optional Uint8Array(count), non-zero = inside active 4D time window.
   *
   * Automatically protects LOCKED | HIDDEN | DELETED splats.
   * Returns sparse diff or null if no byte changed.
   */
  applySelection(target, mode = 'set', timeMask = null) {
    if (!SELECTION_MODES.includes(mode)) {
      throw new Error(`Unsupported selection mode: ${mode}`);
    }
    const n = this.count;
    const data = this.data;
    let hitMask = null;
    let isPredicate = false;
    let predicate = null;

    if (typeof target === 'function') {
      isPredicate = true;
      predicate = target;
    } else if (target instanceof Uint8Array && target.length === n) {
      hitMask = target;
    } else if (target && typeof target.length === 'number') {
      // Sparse index list (e.g. from Flood Fill or Eyedropper)
      if (mode === 'add' || mode === 'remove') {
        const cap = target.length;
        const idxBuf = new Uint32Array(cap);
        const prevBuf = new Uint8Array(cap);
        const nextBuf = new Uint8Array(cap);
        let changed = 0;
        const addBit = mode === 'add';
        for (let k = 0; k < target.length; k++) {
          const i = target[k];
          if (i < 0 || i >= n) continue;
          if (timeMask && !timeMask[i]) continue;
          const oldVal = data[i];
          if (oldVal & SPLAT_NON_SELECTABLE) continue;
          const newVal = addBit ? (oldVal | SPLAT_SELECTED) : (oldVal & ~SPLAT_SELECTED);
          if (newVal !== oldVal) {
            data[i] = newVal;
            this._adjustCounts(oldVal, newVal);
            this._markDirtyIndex(i);
            idxBuf[changed] = i;
            prevBuf[changed] = oldVal;
            nextBuf[changed] = newVal;
            changed++;
          }
        }
        return buildSparseDiff(idxBuf, prevBuf, nextBuf, changed);
      }
      hitMask = new Uint8Array(n);
      for (let k = 0; k < target.length; k++) {
        const i = target[k];
        if (i >= 0 && i < n) hitMask[i] = 1;
      }
    } else {
      throw new TypeError('applySelection requires a predicate function, Uint8Array mask, or index list');
    }

    // Single-pass transition using dynamically grown or count-bounded typed buffers
    const idxBuf = new Uint32Array(n);
    const prevBuf = new Uint8Array(n);
    const nextBuf = new Uint8Array(n);
    let changed = 0;

    if (mode === 'set') {
      for (let i = 0; i < n; i++) {
        const oldVal = data[i];
        if (oldVal & SPLAT_NON_SELECTABLE) continue;
        const inTime = !timeMask || timeMask[i] !== 0;
        const hit = inTime && (isPredicate ? Boolean(predicate(i)) : hitMask[i] !== 0);
        const newVal = hit ? (oldVal | SPLAT_SELECTED) : (oldVal & ~SPLAT_SELECTED);
        if (newVal !== oldVal) {
          data[i] = newVal;
          this._adjustCounts(oldVal, newVal);
          this._markDirtyIndex(i);
          idxBuf[changed] = i;
          prevBuf[changed] = oldVal;
          nextBuf[changed] = newVal;
          changed++;
        }
      }
    } else if (mode === 'add') {
      for (let i = 0; i < n; i++) {
        const oldVal = data[i];
        if ((oldVal & SPLAT_NON_SELECTABLE) || (oldVal & SPLAT_SELECTED)) continue;
        if (timeMask && !timeMask[i]) continue;
        const hit = isPredicate ? Boolean(predicate(i)) : hitMask[i] !== 0;
        if (!hit) continue;
        const newVal = oldVal | SPLAT_SELECTED;
        data[i] = newVal;
        this._adjustCounts(oldVal, newVal);
        this._markDirtyIndex(i);
        idxBuf[changed] = i;
        prevBuf[changed] = oldVal;
        nextBuf[changed] = newVal;
        changed++;
      }
    } else if (mode === 'remove') {
      for (let i = 0; i < n; i++) {
        const oldVal = data[i];
        if ((oldVal & SPLAT_NON_SELECTABLE) || !(oldVal & SPLAT_SELECTED)) continue;
        if (timeMask && !timeMask[i]) continue;
        const hit = isPredicate ? Boolean(predicate(i)) : hitMask[i] !== 0;
        if (!hit) continue;
        const newVal = oldVal & ~SPLAT_SELECTED;
        data[i] = newVal;
        this._adjustCounts(oldVal, newVal);
        this._markDirtyIndex(i);
        idxBuf[changed] = i;
        prevBuf[changed] = oldVal;
        nextBuf[changed] = newVal;
        changed++;
      }
    } else {
      // intersect: keep SELECTED only if already SELECTED AND hit (and in time scope)
      for (let i = 0; i < n; i++) {
        const oldVal = data[i];
        if ((oldVal & SPLAT_NON_SELECTABLE) || !(oldVal & SPLAT_SELECTED)) continue;
        const inTime = !timeMask || timeMask[i] !== 0;
        const hit = inTime && (isPredicate ? Boolean(predicate(i)) : hitMask[i] !== 0);
        if (hit) continue;
        const newVal = oldVal & ~SPLAT_SELECTED;
        data[i] = newVal;
        this._adjustCounts(oldVal, newVal);
        this._markDirtyIndex(i);
        idxBuf[changed] = i;
        prevBuf[changed] = oldVal;
        nextBuf[changed] = newVal;
        changed++;
      }
    }

    return buildSparseDiff(idxBuf, prevBuf, nextBuf, changed);
  }

  _mutateAll(fn) {
    const n = this.count;
    const data = this.data;
    const idxBuf = new Uint32Array(n);
    const prevBuf = new Uint8Array(n);
    const nextBuf = new Uint8Array(n);
    let changed = 0;
    for (let i = 0; i < n; i++) {
      const oldVal = data[i];
      const newVal = fn(oldVal, i);
      if (newVal !== oldVal) {
        data[i] = newVal;
        this._adjustCounts(oldVal, newVal);
        this._markDirtyIndex(i);
        idxBuf[changed] = i;
        prevBuf[changed] = oldVal;
        nextBuf[changed] = newVal;
        changed++;
      }
    }
    return buildSparseDiff(idxBuf, prevBuf, nextBuf, changed);
  }

  selectAll(timeMask = null) {
    return this._mutateAll((v, i) => {
      if (v & SPLAT_NON_SELECTABLE) return v;
      if (timeMask && !timeMask[i]) return v;
      return v | SPLAT_SELECTED;
    });
  }

  clearSelection() {
    if (this.selected === 0) return null;
    return this._mutateAll(v => (v & SPLAT_SELECTED) ? (v & ~SPLAT_SELECTED) : v);
  }

  invertSelection(timeMask = null) {
    return this._mutateAll((v, i) => {
      if (v & SPLAT_NON_SELECTABLE) return v;
      if (timeMask && !timeMask[i]) return v;
      return v ^ SPLAT_SELECTED;
    });
  }

  lockSelected() {
    if (this.selected === 0) return null;
    return this._mutateAll(v => {
      if (!(v & SPLAT_SELECTED) || (v & (SPLAT_HIDDEN | SPLAT_DELETED))) return v;
      return (v & ~SPLAT_SELECTED) | SPLAT_LOCKED;
    });
  }

  unlockAll(timeMask = null) {
    if (this.locked === 0) return null;
    return this._mutateAll((v, i) => {
      if (!(v & SPLAT_LOCKED)) return v;
      if (timeMask && !timeMask[i]) return v;
      return v & ~SPLAT_LOCKED;
    });
  }

  hideSelected() {
    if (this.selected === 0) return null;
    return this._mutateAll(v => {
      if (!(v & SPLAT_SELECTED) || (v & (SPLAT_LOCKED | SPLAT_DELETED))) return v;
      return (v & ~SPLAT_SELECTED) | SPLAT_HIDDEN;
    });
  }

  unhideAll(timeMask = null) {
    if (this.hidden === 0) return null;
    return this._mutateAll((v, i) => {
      if (!(v & SPLAT_HIDDEN)) return v;
      if (timeMask && !timeMask[i]) return v;
      return v & ~SPLAT_HIDDEN;
    });
  }

  deleteSelected(timeMask = null) {
    if (this.selected === 0) return null;
    return this._mutateAll((v, i) => {
      if (!(v & SPLAT_SELECTED) || (v & SPLAT_LOCKED)) return v;
      if (timeMask && !timeMask[i]) return v;
      return (v & ~(SPLAT_SELECTED | SPLAT_HIDDEN)) | SPLAT_DELETED;
    });
  }

  /**
   * Delete every non-selected, non-locked, non-hidden, non-deleted splat in scope,
   * and clear SELECTED on the surviving points.
   */
  deleteUnselected(timeMask = null) {
    return this._mutateAll((v, i) => {
      if (v & (SPLAT_LOCKED | SPLAT_HIDDEN | SPLAT_DELETED)) return v;
      if (timeMask && !timeMask[i]) return v;
      if (v & SPLAT_SELECTED) return v & ~SPLAT_SELECTED;
      return v | SPLAT_DELETED;
    });
  }

  /**
   * Directly delete all splats matching a predicate (e.g. Crop Outside 3D Volume)
   * without touching LOCKED/HIDDEN/already-DELETED splats.
   */
  deleteWhere(predicate, timeMask = null) {
    return this._mutateAll((v, i) => {
      if (v & (SPLAT_LOCKED | SPLAT_HIDDEN | SPLAT_DELETED)) return v;
      if (timeMask && !timeMask[i]) return v;
      if (!predicate(i)) return v;
      return (v & ~SPLAT_SELECTED) | SPLAT_DELETED;
    });
  }

  resetAll() {
    if (this.selected === 0 && this.locked === 0 && this.hidden === 0 && this.deleted === 0) return null;
    return this._mutateAll(v => (v !== 0 ? 0 : 0));
  }
}

/**
 * Sparse incremental Undo/Redo stack supporting single-frame and multi-frame diffs.
 * Each entry stores ONLY the exact changed (index, prevByte, nextByte) tuples.
 */
export class EditHistory {
  constructor(maxEntries = 128) {
    this.maxEntries = Math.max(8, maxEntries | 0);
    this.undoStack = [];
    this.redoStack = [];
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  get undoDepth() {
    return this.undoStack.length;
  }

  get redoDepth() {
    return this.redoStack.length;
  }

  push(label, frameDiffs) {
    const map = frameDiffs instanceof Map ? frameDiffs : new Map(Object.entries(frameDiffs));
    let totalChanged = 0;
    for (const [k, d] of map.entries()) {
      if (!d || !d.indices.length) map.delete(k);
      else totalChanged += d.indices.length;
    }
    if (totalChanged === 0) return false;
    this.undoStack.push({ label: label || 'Edit', frameDiffs: map, totalChanged, at: Date.now() });
    if (this.undoStack.length > this.maxEntries) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
    return true;
  }

  undo(getStateBuffer) {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    for (const [frameKey, diff] of entry.frameDiffs.entries()) {
      const buf = getStateBuffer(frameKey);
      if (buf) buf.applyDiff(diff, true);
    }
    this.redoStack.push(entry);
    return entry;
  }

  redo(getStateBuffer) {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    for (const [frameKey, diff] of entry.frameDiffs.entries()) {
      const buf = getStateBuffer(frameKey);
      if (buf) buf.applyDiff(diff, false);
    }
    this.undoStack.push(entry);
    return entry;
  }

  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  memoryBytes() {
    let bytes = 0;
    const add = stack => {
      for (const e of stack) {
        for (const d of e.frameDiffs.values()) {
          bytes += d.indices.byteLength + d.prev.byteLength + d.next.byteLength;
        }
      }
    };
    add(this.undoStack);
    add(this.redoStack);
    return bytes;
  }
}

/**
 * Multi-frame & 4D Cleanup Session Store.
 * Manages per-frame lazy SplatStateBuffers, shared EditHistory, and 4D Time Scope.
 */
export class CleanupSessionStore {
  constructor() {
    this.frames = new Map(); // frameKey (number) -> SplatStateBuffer
    this.history = new EditHistory(128);
    this.deletionRevision = 0;
    this._mutationListeners = new Set();
    this.timeScope = {
      mode: 'all', // 'all' | 'window'
      startFrame: 0, // 0-based inclusive for multi-frame GSSEQ
      endFrame: 0,   // 0-based inclusive
      tStart: 0,     // seconds for FTC1
      tEnd: 1,       // seconds for FTC1
    };
  }

  onMutation(listener) {
    if (typeof listener !== 'function') return () => {};
    this._mutationListeners.add(listener);
    return () => { this._mutationListeners.delete(listener); };
  }

  _emitDeletionMutation(reason, frames = []) {
    this.deletionRevision++;
    const summary = this.totalDeletedAcrossFrames();
    const payload = {
      revision: this.deletionRevision,
      reason,
      frames,
      totalDeleted: summary.totalDeleted,
      editedFrames: summary.editedFrames,
    };
    for (const fn of this._mutationListeners) {
      try { fn(payload); } catch {}
    }
  }

  reset(frameCount = 1, duration = 1) {
    const hadDeletions = this.hasDeletions();
    this.frames.clear();
    this.history.clear();
    this.timeScope = {
      mode: 'all',
      startFrame: 0,
      endFrame: Math.max(0, (frameCount | 0) - 1),
      tStart: 0,
      tEnd: Math.max(0.01, Number(duration) || 1),
    };
    if (hadDeletions) {
      this._emitDeletionMutation('reset', []);
    }
  }

  setTimeScope(patch) {
    Object.assign(this.timeScope, patch);
  }

  isFrameInScope(frameIndex) {
    if (this.timeScope.mode !== 'window') return true;
    const lo = Math.min(this.timeScope.startFrame, this.timeScope.endFrame);
    const hi = Math.max(this.timeScope.startFrame, this.timeScope.endFrame);
    return frameIndex >= lo && frameIndex <= hi;
  }

  getTargetFrameRange(totalFrames) {
    const last = Math.max(0, totalFrames - 1);
    if (this.timeScope.mode !== 'window') return [0, last];
    const lo = Math.max(0, Math.min(last, Math.min(this.timeScope.startFrame, this.timeScope.endFrame) | 0));
    const hi = Math.max(lo, Math.min(last, Math.max(this.timeScope.startFrame, this.timeScope.endFrame) | 0));
    return [lo, hi];
  }

  ensureFrame(frameKey, count) {
    const existing = this.frames.get(frameKey);
    if (existing && existing.count === count) return existing;
    const buf = new SplatStateBuffer(count);
    this.frames.set(frameKey, buf);
    return buf;
  }

  getFrame(frameKey) {
    return this.frames.get(frameKey) || null;
  }

  /**
   * Read-only fast-path state accessor: returns the frame's Uint8Array bitmask
   * only when at least one splat is marked SPLAT_DELETED; otherwise returns null
   * so downstream merge/export pipelines stay on their zero-overhead fast path.
   */
  getFrameState(frameIndex) {
    const buf = this.frames.get(frameIndex);
    return buf && buf.deleted > 0 ? buf.data : null;
  }

  hasDeletions() {
    for (const buf of this.frames.values()) {
      if (buf.deleted > 0) return true;
    }
    return false;
  }

  getDeletedCount(frameIndex) {
    return this.frames.get(frameIndex)?.deleted || 0;
  }

  getTotalDeletedFrames() {
    let editedFrames = 0;
    for (const buf of this.frames.values()) {
      if (buf.deleted > 0) editedFrames++;
    }
    return editedFrames;
  }

  commitFrameDiff(label, frameKey, diff) {
    if (!diff || !diff.indices.length) return false;
    const map = new Map();
    map.set(frameKey, diff);
    const pushed = this.history.push(label, map);
    if (pushed && diffTouchesDeleted(diff)) {
      this._emitDeletionMutation(label || 'edit', [frameKey]);
    }
    return pushed;
  }

  commitMultiFrameDiffs(label, frameDiffsMap) {
    const map = frameDiffsMap instanceof Map ? frameDiffsMap : new Map(Object.entries(frameDiffsMap));
    const deletedFrames = [];
    for (const [k, d] of map.entries()) {
      if (diffTouchesDeleted(d)) deletedFrames.push(k);
    }
    const pushed = this.history.push(label, map);
    if (pushed && deletedFrames.length > 0) {
      this._emitDeletionMutation(label || 'multi-edit', deletedFrames);
    }
    return pushed;
  }

  undo() {
    const entry = this.history.undo(key => this.frames.get(key));
    if (entry) {
      const deletedFrames = [];
      for (const [k, d] of entry.frameDiffs.entries()) {
        if (diffTouchesDeleted(d)) deletedFrames.push(k);
      }
      if (deletedFrames.length > 0) {
        this._emitDeletionMutation('undo', deletedFrames);
      }
    }
    return entry;
  }

  redo() {
    const entry = this.history.redo(key => this.frames.get(key));
    if (entry) {
      const deletedFrames = [];
      for (const [k, d] of entry.frameDiffs.entries()) {
        if (diffTouchesDeleted(d)) deletedFrames.push(k);
      }
      if (deletedFrames.length > 0) {
        this._emitDeletionMutation('redo', deletedFrames);
      }
    }
    return entry;
  }

  totalDeletedAcrossFrames() {
    let total = 0;
    let editedFrames = 0;
    for (const buf of this.frames.values()) {
      if (buf.deleted > 0) {
        total += buf.deleted;
        editedFrames++;
      }
    }
    return { totalDeleted: total, editedFrames };
  }
}
