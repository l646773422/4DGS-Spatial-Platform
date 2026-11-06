const CONTENT_TYPES = new Set(['4dgs', 'cube']);
const CONTENT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function parseContentCatalog(data, catalogUrl) {
  const base = new URL(catalogUrl);
  if (!data || data.schemaVersion !== 1 || !Array.isArray(data.items) || !data.items.length) {
    throw new Error('内容清单格式不正确或为空。');
  }
  const ids = new Set();
  const items = data.items.map(item => {
    if (!item || typeof item.id !== 'string' || !CONTENT_ID.test(item.id) || ids.has(item.id)) throw new Error('内容 ID 缺失、重复或格式不正确。');
    if (!CONTENT_TYPES.has(item.type) || typeof item.name !== 'string' || !item.name.trim()) {
      throw new Error(`内容 ${item.id} 的类型或名称不正确。`);
    }
    ids.add(item.id);
    const normalized = {...item, id: item.id, type: item.type, name: item.name.trim()};
    if (item.type === '4dgs') {
      if (typeof item.config !== 'string' || !item.config) throw new Error(`内容 ${item.id} 缺少配置文件。`);
      if (!Number.isFinite(item.defaultHeight) || item.defaultHeight <= 0) throw new Error(`内容 ${item.id} 的默认高度不正确。`);
      const configUrl = new URL(item.config, base);
      if (configUrl.origin !== base.origin) throw new Error(`内容 ${item.id} 的配置必须来自同一站点。`);
      normalized.config = item.config;
      normalized.configUrl = configUrl.href;
      normalized.defaultHeight = item.defaultHeight;
    }
    return normalized;
  });
  if (!ids.has(data.defaultContent)) throw new Error('默认内容不在清单中。');
  return {schemaVersion: 1, defaultContent: data.defaultContent, items};
}

export function selectCatalogItem(catalog, requestedId) {
  const id = requestedId === 'human' || !requestedId ? catalog.defaultContent : requestedId;
  return catalog.items.find(item => item.id === id)
    || catalog.items.find(item => item.id === catalog.defaultContent);
}

export async function loadContentCatalog(fetchImpl = fetch) {
  const catalogUrl = new URL('./content/catalog.json', import.meta.url);
  const response = await fetchImpl(catalogUrl, {cache: 'no-cache'});
  if (!response.ok) throw new Error(`无法读取内容清单（HTTP ${response.status}）。`);
  return parseContentCatalog(await response.json(), catalogUrl);
}

export function validateActorConfig(config) {
  if (!config || typeof config.asset !== 'string' || !config.asset) throw new Error('内容配置缺少模型地址。');
  if (typeof config.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(config.sha256)) throw new Error('内容配置缺少有效 SHA-256。');
  if (!Number.isFinite(config.referenceHeight) || config.referenceHeight <= 0) throw new Error('内容标定高度必须为正数。');
  for (const name of ['pivot', 'sourceRight', 'sourceUp', 'sourceFront']) {
    if (!Array.isArray(config[name]) || config[name].length !== 3 || !config[name].every(Number.isFinite)) {
      throw new Error(`内容标定 ${name} 必须是三个有效数值。`);
    }
  }
  const axes = [config.sourceRight, config.sourceUp, config.sourceFront];
  const dot = (a, b) => a.reduce((sum, v, k) => sum + v * b[k], 0);
  for (let i = 0; i < 3; i++) for (let j = i; j < 3; j++) {
    if (Math.abs(dot(axes[i], axes[j]) - (i === j ? 1 : 0)) > .001) throw new Error('内容标定坐标轴必须正交且长度为 1。');
  }
  const [r, u, f] = axes, cross = [r[1]*u[2]-r[2]*u[1], r[2]*u[0]-r[0]*u[2], r[0]*u[1]-r[1]*u[0]];
  if (dot(cross, f) < .999) throw new Error('内容标定必须使用右手坐标系。');
  if (config.groundingTime !== undefined && (!Number.isFinite(config.groundingTime) || config.groundingTime < 0)) {
    throw new Error('内容参考动作时间必须是非负数。');
  }
  return config;
}
