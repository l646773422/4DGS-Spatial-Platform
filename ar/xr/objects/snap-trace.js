const JOINT_INDICES = [0, 4, 8, 9, 11, 12];
const MAX_DURATION_MS = 9000;
const MAX_FRAMES = 580; // Keep the JSON report within the server's 64 KiB limit.
const MAX_JOINT_OFFSET_MM = 1000;

function isPoint(point) {
  return Array.isArray(point) && point.length === 3 &&
    Number.isFinite(point[0]) && Number.isFinite(point[1]) && Number.isFinite(point[2]);
}

function relativeJoint(point, wrist) {
  if (!isPoint(point)) return [null, null, null];

  const offsets = point.map((coordinate, axis) => (coordinate - wrist[axis]) * 1000);
  if (offsets.some(offset => Math.abs(offset) > MAX_JOINT_OFFSET_MM)) {
    return [null, null, null];
  }
  return offsets.map(offset => Math.round(offset) || 0);
}

export class SnapTrace {
  #kind;
  #mode;
  #startTime = null;
  #lastTime = -Infinity;
  samples = [];

  constructor(kind, mode = 'quick') {
    this.#kind = kind === 'other' ? 'other' : 'snap';
    this.#mode = mode === 'charge' ? 'charge' : 'quick';
  }

  push(frame, detected) {
    if (this.samples.length >= MAX_FRAMES) return;
    const time = frame?.time;
    if (!Number.isFinite(time) || time < this.#lastTime || !Array.isArray(frame.inputs)) return;
    this.#lastTime = time;

    const joints = frame.inputs.find(input =>
      input?.kind === 'hand' && input.handedness === 'left' && isPoint(input.joints?.[0])
    )?.joints;
    if (this.#startTime === null) {
      if (!joints) return;
      this.#startTime = time;
    }

    const elapsed = time - this.#startTime;
    if (elapsed > MAX_DURATION_MS) return;
    const positions = joints ? JOINT_INDICES.flatMap(index => relativeJoint(joints[index], joints[0])) : null;
    this.samples.push([Math.round(elapsed), positions, Boolean(detected)]);
  }

  report() {
    return {
      type: 'xr-snap-trace',
      version: 1,
      kind: this.#kind,
      mode: this.#mode,
      handedness: 'left',
      jointIndices: [...JOINT_INDICES],
      units: {time: 'ms', positions: 'wrist-relative mm'},
      samples: this.samples,
    };
  }
}
