import assert from 'node:assert/strict';
import { InputOwnershipStack } from '../../ar/xr/premiere/input.js';

const identityViewer = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 1.6, 0, 1,
]);

function makeOpenHand(x, y, z, side = 'right', open = true) {
  const joints = Array.from({ length: 25 }, () => null);
  joints[0] = [x, y - 0.06, z]; // wrist
  joints[4] = [x - 0.04, y, z]; // thumb tip
  joints[5] = [x + (side === 'right' ? -0.03 : 0.03), y + 0.02, z]; // index knuckle
  joints[8] = [x + (open ? 0.04 : -0.035), y + 0.02, z]; // index tip (spread 0.08 if open, 0.005 if closed)
  joints[9] = [x, y + 0.02, z]; // middle knuckle
  joints[11] = [x, y + 0.06, z];
  joints[12] = [x, y + 0.09, z]; // middle tip
  joints[17] = [x + (side === 'right' ? 0.03 : -0.03), y + 0.01, z]; // pinky knuckle
  return {
    id: 1,
    kind: 'hand',
    handedness: side,
    joints,
    ray: { origin: [x, y, z], direction: [0, 0, -1] },
  };
}

function makeDock() {
  return { pose: null, expanded: false, focus: null, touched: 0, place() {} };
}

function runSequence(points, opts = {}) {
  const stack = new InputOwnershipStack(null);
  const dock = makeDock();
  const emitted = [];
  for (const [time, x, y, z, open = true] of points) {
    const frame = {
      time,
      spaceId: 'xr',
      visibility: 'visible',
      viewerMatrix: identityViewer,
      inputs: [makeOpenHand(x, y, z, opts.side || 'right', open)],
    };
    const view = stack.update(frame, {
      dock,
      performing: true,
      standby: false,
      allowActorSwap: opts.allowActorSwap ?? true,
      interactions: { allowWaveRipple: true, allowPalmMode: false, allowXrayLens: false, allowPropGrab: false },
    });
    for (const c of view.commands) emitted.push({ time, action: c.action });
  }
  return emitted;
}

// 1. Neutral open hand followed by brisk right-to-left slap (0.28m in 120ms = 2.3 m/s) fires once, return swing ignored by cooldown.
{
  const cmds = runSequence([
    [100, 0.20, 1.35, -0.45],
    [130, 0.20, 1.35, -0.45],
    [160, 0.13, 1.35, -0.45],
    [190, 0.05, 1.35, -0.45],
    [220, -0.04, 1.35, -0.45],
    [250, -0.12, 1.35, -0.45],
    // Immediate return swing during cooldown must NOT re-trigger
    [310, -0.04, 1.35, -0.45],
    [340, 0.05, 1.35, -0.45],
    [370, 0.15, 1.35, -0.45],
    [400, 0.24, 1.35, -0.45],
    // After 1400ms cooldown, left-to-right slap triggers again
    [1700, -0.20, 1.35, -0.45],
    [1730, -0.20, 1.35, -0.45],
    [1760, -0.12, 1.35, -0.45],
    [1790, -0.03, 1.35, -0.45],
    [1820, 0.06, 1.35, -0.45],
  ]);
  const swaps = cmds.filter(c => c.action === 'swap-actor');
  assert.equal(swaps.length, 2, `Expected 2 swap-actor events, got ${JSON.stringify(cmds)}`);
  assert.equal(cmds.filter(c => c.action === 'wave').length, 0, 'Slap should suppress concurrent wave ripple');
}

// 2. Vertical fast lift must NOT trigger swap-actor.
{
  const cmds = runSequence([
    [100, 0.0, 1.15, -0.45],
    [130, 0.0, 1.15, -0.45],
    [160, 0.01, 1.24, -0.45],
    [190, 0.02, 1.34, -0.45],
    [220, 0.03, 1.44, -0.45],
  ]);
  assert.equal(cmds.filter(c => c.action === 'swap-actor').length, 0);
}

// 3. Slow horizontal drift (< 1.35 m/s) must NOT trigger swap-actor.
{
  const cmds = runSequence([
    [100, -0.20, 1.35, -0.45],
    [150, -0.20, 1.35, -0.45],
    [200, -0.16, 1.35, -0.45],
    [250, -0.12, 1.35, -0.45],
    [300, -0.08, 1.35, -0.45],
    [350, -0.04, 1.35, -0.45],
    [400, 0.00, 1.35, -0.45],
  ]);
  assert.equal(cmds.filter(c => c.action === 'swap-actor').length, 0);
}

// 4. Closed hand (pinch/fist) swiping horizontally must NOT trigger swap-actor.
{
  const cmds = runSequence([
    [100, 0.20, 1.35, -0.45, true],
    [130, 0.20, 1.35, -0.45, false],
    [160, 0.12, 1.35, -0.45, false],
    [190, 0.03, 1.35, -0.45, false],
    [220, -0.06, 1.35, -0.45, false],
  ]);
  assert.equal(cmds.filter(c => c.action === 'swap-actor').length, 0);
}

// 5. Disabled allowActorSwap must NOT emit swap-actor.
{
  const cmds = runSequence([
    [100, 0.20, 1.35, -0.45],
    [130, 0.20, 1.35, -0.45],
    [160, 0.12, 1.35, -0.45],
    [190, 0.03, 1.35, -0.45],
    [220, -0.06, 1.35, -0.45],
  ], { allowActorSwap: false });
  assert.equal(cmds.filter(c => c.action === 'swap-actor').length, 0);
}

console.log('PASS: slap-swipe actor swap gesture detection, cooldown & false-trigger rejection');
