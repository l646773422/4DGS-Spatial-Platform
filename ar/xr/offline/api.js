// Only generated package pages carry this marker. Public and /4dgs/ APIs stay at the origin root.
export const offline = globalThis.document?.documentElement?.hasAttribute?.('data-offline') === true;
export const singleShow = offline && document.documentElement.dataset.shows === '1';

export function apiURL(path) {
 return offline ? new URL('../../../api/' + path, import.meta.url).href : '/api/' + path;
}

export function diagnosticField(key, value) {
 if (!offline) return value;
 if (/^(href|url|stack|filename|originalName|token|pathName|sourceUrl|localSequenceName)$/i.test(key)) return undefined;
 if (typeof value !== 'string') return value;
 return value.replace(/(?:https?|blob|file|content):[^\s]+/gi, '[本机]')
  .replace(/\/s\/[A-Za-z0-9_-]+[^\s]*/g, '[本机]')
  .replace(/[^\s]*\.(?:gsseq|ply|i3dv|pcm|ftc|png|jpe?g|webp)\b/gi, '[素材]');
}
