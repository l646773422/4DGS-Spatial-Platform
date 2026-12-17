const GSEQ_MAGIC = 0x51455347; // 'GSEQ' little-endian
const MAX_GSEQ_HEADER_BYTES = 16 * 1048576;
const FRAME_PATTERN = /frame[_-]?(\d+)/gi;
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export function extractFrameNumber(pathOrName) {
  if (!pathOrName || typeof pathOrName !== 'string') return null;
  const norm = pathOrName.replace(/\\/g, '/');
  let match;
  let lastFrameMatch = null;
  FRAME_PATTERN.lastIndex = 0;
  while ((match = FRAME_PATTERN.exec(norm)) !== null) {
    lastFrameMatch = Number(match[1]);
  }
  if (Number.isSafeInteger(lastFrameMatch)) return lastFrameMatch;

  const parts = norm.split('/').filter(Boolean);
  const fileName = parts.at(-1) || '';
  const stem = fileName.replace(/\.[^.]+$/, '');
  const stemNums = stem.match(/\d+/g);
  if (stemNums?.length) return Number(stemNums.at(-1));

  for (let i = parts.length - 2; i >= 0; i--) {
    const dirNums = parts[i].match(/\d+/g);
    if (dirNums?.length) return Number(dirNums.at(-1));
  }
  return null;
}

function computeFrameStep(frames) {
  const diffs = [];
  for (let i = 1; i < frames.length; i++) {
    const diff = frames[i].sourceFrame - frames[i - 1].sourceFrame;
    if (Number.isFinite(diff) && diff > 0) diffs.push(diff);
  }
  if (!diffs.length) return 1;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

export async function inspectGsseqFile(file, { fpsOverride = null, signal } = {}) {
  if (!file || file.size < 16) {
    throw new Error('序列文件无效或为空。');
  }
  signal?.throwIfAborted();
  const prefix = await file.slice(0, 8).arrayBuffer();
  signal?.throwIfAborted();
  const view = new DataView(prefix);
  if (prefix.byteLength !== 8 || view.getUint32(0, true) !== GSEQ_MAGIC) {
    throw new Error('文件不是有效的 .gsseq 序列包。');
  }
  const headerLen = view.getUint32(4, true);
  if (!Number.isSafeInteger(headerLen) || headerLen < 4 || headerLen > MAX_GSEQ_HEADER_BYTES || 8 + headerLen > file.size) {
    throw new Error('.gsseq 文件头长度无效或文件已截断。');
  }
  const rawHeader = await file.slice(8, 8 + headerLen).arrayBuffer();
  signal?.throwIfAborted();
  let header;
  try {
    header = JSON.parse(new TextDecoder().decode(rawHeader));
  } catch {
    throw new Error('.gsseq 文件头 JSON 解析失败。');
  }
  const supported = (
    (header?.version === 1 && header.codec === 'ply') ||
    (header?.version === 2 && header.codec === 'sog-quantized') ||
    (header?.version === 3 && header.codec === 'i3dv-anchor') ||
    (header?.version === 4 && header.codec === 'chunk-4dv')
  );
  if (!supported || !Array.isArray(header.frames) || !header.frames.length) {
    throw new Error('不支持的 .gsseq 版本或缺少帧列表。');
  }
  const compression = header.compression || 'none';
  if (compression !== 'none') {
    throw new Error(`不支持的 .gsseq 压缩方式: ${compression}`);
  }
  const dataStart = 8 + headerLen;
  const frames = header.frames.map((entry, index) => {
    const offset = entry?.offset;
    const byteLength = entry?.byteLength;
    if (!Number.isSafeInteger(offset) || offset < dataStart || !Number.isSafeInteger(byteLength) || byteLength <= 32 || offset + byteLength > file.size) {
      throw new Error(`.gsseq 第 ${index + 1} 帧偏移或长度越界。`);
    }
    const sourceFrame = Number.isFinite(entry.sourceFrame) ? entry.sourceFrame : index;
    return {
      index,
      sourceFrame,
      codec: header.codec,
      file,
      offset,
      byteLength,
      anchors: Number.isSafeInteger(entry.anchors) ? entry.anchors : null,
      points: Number.isSafeInteger(entry.points) ? entry.points : null,
      name: `frame ${sourceFrame}`,
    };
  });

  const fps = Number.isFinite(fpsOverride) && fpsOverride > 0
    ? fpsOverride
    : (Number.isFinite(header.fps) && header.fps > 0 ? header.fps : 25);
  const name = typeof header.name === 'string' && header.name.trim()
    ? header.name.trim()
    : file.name.replace(/\.(gsseq|gseq)$/i, '');
  const maxSlots = Number.isSafeInteger(header.maxSlots) && header.maxSlots >= 1
    ? header.maxSlots
    : (header.codec === 'i3dv-anchor' ? 10 : undefined);

  // A stamped local clip carries its own metric calibration. Full payload
  // integrity is checked by actor_contract.py without buffering a clip in XR.
  const actorCalibration = header.actorCalibration;
  if (actorCalibration !== undefined) {
    const { validateActorConfig } = await import('./content.js');
    validateActorConfig(actorCalibration);
    const m = actorCalibration.actorContract;
    const duration = frames.length / m?.fps;
    if (!m || m.codec !== header.codec || m.version !== header.version ||
        m.fps !== (header.fps ?? 25) || actorCalibration.digestScope !== 'payload' ||
        actorCalibration.groundingTime >= duration || m.loop[1] > duration + 1e-6 ||
        actorCalibration.footContacts?.at(-1)?.time > duration ||
        frames.some(f => f.anchors > m.peakAnchors || f.points > m.peakSplats)) {
      throw new Error('舞者标定与 .gsseq 序列信息不匹配。');
    }
  }
  const sourceFrames = frames.map(f => f.sourceFrame);
  return {
    kind: 'gsseq',
    ...(actorCalibration ? { actorCalibration } : {}),
    version: header.version,
    codec: header.codec,
    compression,
    name,
    fps,
    ...(maxSlots ? { maxSlots } : {}),
    totalBytes: file.size,
    minSourceFrame: Math.min(...sourceFrames),
    maxSourceFrame: Math.max(...sourceFrames),
    frameStep: computeFrameStep(frames),
    frames,
  };
}

function deriveSequenceName(entries) {
  const firstRel = entries[0]?.rel || '';
  const segments = firstRel.replace(/\\/g, '/').split('/').filter(Boolean);
  if (segments.length >= 2) return segments[0];
  const fileName = entries[0]?.file?.name || 'local-3dgs';
  return fileName.replace(/\.ply$/i, '');
}

export async function inspectLocalPlySequence(fileList, { fps = 25 } = {}) {
  const files = Array.from(fileList || []).filter(Boolean);
  const validFps = Number.isFinite(fps) && fps > 0 ? fps : 25;
  if (!files.length) {
    throw new Error('未选择任何文件。');
  }

  if (files.length === 1) {
    const single = files[0];
    let isGsseq = /\.(gsseq|gseq)$/i.test(single.name || '');
    if (!isGsseq && single.size >= 16) {
      const head = await single.slice(0, 4).arrayBuffer();
      if (head.byteLength === 4 && new DataView(head).getUint32(0, true) === GSEQ_MAGIC) {
        isGsseq = true;
      }
    }
    if (isGsseq) {
      return inspectGsseqFile(single, { fpsOverride: null });
    }
  }

  const plyEntries = [];
  const i3dvEntries = [];
  for (const file of files) {
    if (!(file.size > 32)) continue;
    const rel = file.webkitRelativePath || file.name;
    if (/\.ply$/i.test(file.name || '')) {
      plyEntries.push({
        file,
        rel,
        extracted: extractFrameNumber(rel),
      });
    } else if (/\.i3dv$/i.test(file.name || '')) {
      i3dvEntries.push({
        file,
        rel,
        extracted: extractFrameNumber(rel),
      });
    }
  }

  const isAnchorFiles = !plyEntries.length && i3dvEntries.length > 0;
  const selectedEntries = isAnchorFiles ? i3dvEntries : plyEntries;

  if (!selectedEntries.length) {
    for (const file of files) {
      if (!(file.size >= 16)) continue;
      let isGsseq = /\.(gsseq|gseq)$/i.test(file.name || '');
      if (!isGsseq) {
        const head = await file.slice(0, 4).arrayBuffer();
        if (head.byteLength === 4 && new DataView(head).getUint32(0, true) === GSEQ_MAGIC) {
          isGsseq = true;
        }
      }
      if (isGsseq) return inspectGsseqFile(file, { fpsOverride: null });
    }
    throw new Error('未找到可播放的 .ply、.i3dv 或 .gsseq 文件。');
  }

  selectedEntries.sort((a, b) => {
    const aHas = Number.isFinite(a.extracted);
    const bHas = Number.isFinite(b.extracted);
    if (aHas && bHas && a.extracted !== b.extracted) return a.extracted - b.extracted;
    if (aHas !== bHas) return aHas ? -1 : 1;
    return collator.compare(a.rel, b.rel);
  });

  let totalBytes = 0;
  const codec = isAnchorFiles ? 'i3dv-anchor' : 'ply';
  const frames = selectedEntries.map((entry, index) => {
    totalBytes += entry.file.size;
    return {
      index,
      sourceFrame: Number.isFinite(entry.extracted) ? entry.extracted : index,
      codec,
      file: entry.file,
      offset: 0,
      byteLength: entry.file.size,
      points: null,
      name: entry.rel,
    };
  });

  const sourceFrames = frames.map(f => f.sourceFrame);
  return {
    kind: isAnchorFiles ? 'i3dv-files' : 'ply-files',
    version: isAnchorFiles ? 3 : 1,
    codec,
    ...(isAnchorFiles ? { maxSlots: 10 } : {}),
    name: deriveSequenceName(selectedEntries).replace(/\.i3dv$/i, ''),
    fps: validFps,
    totalBytes,
    minSourceFrame: Math.min(...sourceFrames),
    maxSourceFrame: Math.max(...sourceFrames),
    frameStep: computeFrameStep(frames),
    frames,
  };
}

export function describeSequence(seq) {
  if (!seq || !Array.isArray(seq.frames) || !seq.frames.length) return '';
  const count = seq.frames.length;
  const duration = (count / (seq.fps || 25)).toFixed(2);
  const mib = (seq.totalBytes / 1048576).toFixed(1);
  let rangeNote = '';
  if (count > 1 && Number.isFinite(seq.minSourceFrame) && Number.isFinite(seq.maxSourceFrame)) {
    const stepNote = seq.frameStep > 1 ? `，步长 ${seq.frameStep}` : '';
    rangeNote = `（${seq.minSourceFrame}–${seq.maxSourceFrame}${stepNote}）`;
  } else if (Number.isFinite(seq.minSourceFrame)) {
    rangeNote = `（帧 ${seq.minSourceFrame}）`;
  }
  return `${seq.name} · ${count} 帧${rangeNote} · ${seq.fps} fps · ${duration}s · ${mib} MiB`;
}
