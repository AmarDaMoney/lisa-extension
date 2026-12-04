// Claude usage → LISA Gateway (opt-in: popup Settings → "Send my Claude usage to LISA Gateway").
// claude.ai shows the subscription's limits (5-hour session, weekly, weekly per model) in Settings → Usage,
// from its own /api/organizations/<org>/usage. While a claude.ai tab is open and visible, this reads that
// answer every 10 minutes (the same request the usage page makes) and hands the percentages to the service
// worker, which sends them to the gateway with the user's LISA key (content scripts can't: CORS).
// Nothing else leaves the page: no conversation text, no account details. Off unless the setting is on.
(function () {
  'use strict';
  if (window.top !== window || window.__lisaUsageReport) return;
  window.__lisaUsageReport = true;

  const EVERY_MS = 10 * 60 * 1000;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const KEY = /^(five_hour|seven_day)(_[a-z0-9]+){0,4}$/;
  let last = 0;
  let busy = false;

  async function orgId() {
    try {
      for (const c of document.cookie.split(';')) {
        const [k, v] = c.trim().split('=');
        if (k === 'lastActiveOrg' && UUID.test(v || '')) return v;
      }
    } catch (_) { /* fall through */ }
    try {
      const r = await fetch('/api/organizations', { credentials: 'include', headers: { Accept: 'application/json' } });
      const orgs = r.ok ? await r.json() : [];
      const org = Array.isArray(orgs) && orgs.find(o => o && UUID.test(o.uuid || ''));
      return org ? org.uuid : null;
    } catch (_) {
      return null;
    }
  }

  // { five_hour: {utilization: 12, resets_at: "…"}, seven_day: {…}, seven_day_opus: {…} | null, … }
  function limitsFrom(data) {
    const out = [];
    for (const [key, v] of Object.entries(data || {})) {
      if (!KEY.test(key) || !v || typeof v !== 'object') continue;
      const u = Number(v.utilization);
      if (!Number.isFinite(u) || u < 0) continue;
      out.push({ key, utilization: u, resets_at: typeof v.resets_at === 'string' ? v.resets_at : null });
    }
    return out.slice(0, 8);
  }

  async function check(force) {
    if (busy || (!force && document.visibilityState !== 'visible')) return;
    if (!force && Date.now() - last < EVERY_MS) return;
    busy = true;
    last = Date.now();
    try {
      const on = await chrome.runtime.sendMessage({ action: 'lisaUsageReportEnabled' });
      if (!on || !on.enabled) return;
      const org = await orgId();
      if (!org) { console.log('[LISA] Claude usage: no organization found'); return; }
      const r = await fetch('/api/organizations/' + org + '/usage', { credentials: 'include', headers: { Accept: 'application/json' } });
      if (!r.ok) { console.log('[LISA] Claude usage: HTTP ' + r.status); return; }
      const limits = limitsFrom(await r.json());
      if (!limits.length) { console.log('[LISA] Claude usage: no limits in the answer'); return; }
      const res = await chrome.runtime.sendMessage({ action: 'lisaClaudeUsage', limits });
      console.log('[LISA] Claude usage: ' + limits.map(l => l.key + ' ' + l.utilization + '%').join(', ') + ' → ' +
        (res && res.ok ? (res.skipped ? 'unchanged' : 'sent to LISA Gateway') : 'not sent (' + ((res && res.error) || '?') + ')'));
    } catch (_) {
      // Fail silently: never break the page (extension reloaded, offline…).
    } finally {
      busy = false;
    }
  }

  setTimeout(() => check(true), 8000);
  setInterval(() => check(false), 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(false); });
})();
