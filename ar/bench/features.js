// Only imported by Bench. Production players receive no overrides.
export const features = [
  ['floatAccum', '人物半浮点累加', '关会改变人物颜色，并停用动态缩放'],
  ['mip', 'Mip-Splatting', '自动跟随资产的抗锯齿标记'],
  ['shHalf', '球谐半精度纹理', 'FTC / 静态，需要 Float16Array 和 SH 数据'],
  ['plyHalf', 'v1 半精度属性', '关时使用 FP32，显存占用更高'],
  ['radix', 'FTC 三直方图排序', '关时用旧版三遍基数排序'],
  ['visibility', 'FTC 可见性快速筛选', '关时恢复逐点指数复核'],
  ['scatter', '静态排序直接写入', '关时使用中间索引表'],
  ['reuse', '静态排序复用', '跨帧及双眼共用'],
  ['handCache', '静态手部缓存', '内核双眼带手场景'],
  ['poseBuffers', '静态姿态缓冲复用', '矩阵与姿态数组'],
  ['poseUpload', '静态姿态局部上传', '关时每次重新分配纹理'],
  ['plyFast', '对齐 PLY 快速读取', '仅内核静态对齐文件'],
  ['appearance', 'v3 外观更新限频', '关时每帧刷新 GPU MLP 外观'],
  ['cadence', '请求 72 Hz', '仅头显稳帧档，关时使用系统默认'],
  ['adaptive', '人物动态分辨率', '仅头显稳帧档半浮点路线'],
  ['nearClamp', '近景大点平滑限幅', '限制近面超大屏占比高斯半径并平滑渐隐，默认关闭待真机验收'],
  ['pruneFloaters', '低透明与浮云点裁剪', '过滤极低透明度与巨型半透明浮云点，默认关闭待真机验收'],
  ['foveation', 'WebXR 固定注视点渲染', '经典 XR PICO 图层 0.5 固定注视点，默认关闭待真机验收'],
];
const OPT_IN_OFF = new Set(['nearClamp', 'pruneFloaters', 'foveation']);
export function profile(input = {}) {
  const result = {};
  for (const [key] of features) {
    const value = input[key];
    result[key] = value === false || value === 'off' ? false :
      value === true || value === 'on' ? true :
      key === 'mip' ? null : !OPT_IN_OFF.has(key);
  }
  return Object.freeze(result);
}
export function queryProfile(params) {
  return profile(Object.fromEntries(features.map(([key]) => [key, params.get(key)])));
}
export function overrides(config) {
  const defaults = profile();
  return Object.fromEntries(features.filter(([k]) => config[k] !== defaults[k])
    .map(([k]) => [k, config[k] ? 'on' : 'off']));
}
