const cohort = new URLSearchParams(location.search).get('bench');
const endpoint = new URL('./report', import.meta.url);

export function beginStartupBenchmark(method) {
  if (!cohort || !/^[a-z0-9-]{1,40}$/.test(cohort)) return null;
  const startedAt = new Date().toISOString();
  const runId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  let state = 'open';
  return {
    get open() { return state === 'open'; },
    async finish(outcome, metrics, { leaving = false } = {}) {
      if (state !== 'open') return false;
      state = 'sending';
      const body = JSON.stringify({ kind: 'ar-startup-benchmark-v1', cohort, runId, method,
        startedAt, createdAt: new Date().toISOString(), userAgent: navigator.userAgent, outcome, metrics });
      try {
        if (leaving && navigator.sendBeacon?.(endpoint, new Blob([body], { type: 'application/json' }))) {
          state = 'sent';
          return true;
        }
        const response = await fetch(endpoint, { method: 'POST', keepalive: true,
          headers: { 'Content-Type': 'application/json' }, body });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        state = 'sent';
        return true;
      } catch {
        state = 'failed';
        return false;
      }
    },
  };
}
