// LISA Extension - Popup Logic
// v0.53.0 - LISA Suite: Check with Inference Shield, one credit balance across the suite

class LISAPopup {
  constructor() {
    this.currentConversation = null;
    this.compressedData = null;
    this.userTier = 'free';
    this.isPayg = false;
    this.usageStats = {
      exportsToday: 0,
      importsToday: 0,
      compressToday: 0,
      lastResetDate: null,
      lifetimeFreePool: 100
    };
    this.init();
  }

  async init() {
    await this.loadUserTier();
    await this.loadUsageStats();
    this.setupUI();
    await this.detectPlatform();
    this.setupEventListeners();
    this.setupPageActions();
    this.startPendingExport();
    this.loadSnapshots();
    this.checkForUpdates();
    this.checkWhatsNew();
    this.loadCreditBalance();
    this.showNewsletterIfEligible();

  }


  
  async checkWhatsNew() {
    try {
      const result = await chrome.storage.local.get(['showWhatsNew', 'updatedToVersion', 'changelog']);
      if (result.showWhatsNew) {
        this.showWhatsNewModal(result.updatedToVersion, result.changelog || []);
        // Clear the flag so it only shows once
        chrome.storage.local.remove(['showWhatsNew', 'updatedToVersion', 'changelog']);
      }
    } catch (error) {
      console.debug('[LISA] What\'s new check skipped:', error.message);
    }
  }
  
  showWhatsNewModal(version, changelog) {
    const overlay = document.createElement('div');
    overlay.id = 'whats-new-overlay';
    overlay.innerHTML = `
      <div style="position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.5); z-index: 9999; display: flex; align-items: center; justify-content: center;">
        <div style="background: white; border-radius: 12px; padding: 24px; max-width: 320px; box-shadow: 0 10px 40px rgba(0,0,0,0.2);">
          <div style="text-align: center; margin-bottom: 16px;">
            <span style="font-size: 32px;">🎉</span>
            <h2 style="margin: 8px 0 4px; font-size: 18px; color: #1a1a1a;">Updated to v${version}!</h2>
            <p style="color: #666; font-size: 12px; margin: 0;">Thanks for using LISA</p>
          </div>
          <div style="background: #f5f5f5; border-radius: 8px; padding: 12px; margin-bottom: 16px;">
            <p style="font-weight: 600; font-size: 13px; margin: 0 0 8px; color: #333;">What's new:</p>
            <ul class="whats-new-list" style="margin: 0; padding-left: 18px; font-size: 12px; color: #555;"></ul>
          </div>
          <button id="close-whats-new" style="width: 100%; padding: 10px; background: linear-gradient(135deg, #3b82f6, #8b5cf6); color: white; border: none; border-radius: 8px; font-size: 14px; font-weight: 500; cursor: pointer;">
            Got it!
          </button>
        </div>
      </div>
    `;
    
    const list = overlay.querySelector('.whats-new-list');
    for (const item of changelog) {
      const li = document.createElement('li');
      li.style.marginBottom = '4px';
      li.textContent = item;
      list.appendChild(li);
    }
    document.body.appendChild(overlay);
    
    document.getElementById('close-whats-new').addEventListener('click', () => {
      overlay.remove();
    });
  }
  
  async checkForUpdates() {
    try {
      const currentVersion = chrome.runtime.getManifest().version;
      const response = await fetch(`${LISA_API_ORIGIN}/api/version`);
      if (!response.ok) return;
      
      const data = await response.json();
      const latestVersion = data.version;
      
      // Compare numerically: as strings, "0.53.10" < "0.53.9"
      const newer = (a, b) => {
        const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
        for (let i = 0; i < Math.max(x.length, y.length); i++) {
          if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
        }
        return false;
      };
      if (latestVersion && newer(latestVersion, currentVersion)) {
        const { dismissedUpdate } = await chrome.storage.local.get('dismissedUpdate');
        if (dismissedUpdate !== latestVersion) {
          this.showUpdateBanner(latestVersion, data.changelog);
        }
      }
    } catch (error) {
      // Silently fail - don't block popup functionality
      console.debug('[LISA] Version check skipped:', error.message);
    }
  }
  
  showUpdateBanner(version, changelog) {
    const banner = document.createElement('div');
    banner.id = 'update-banner';
    banner.innerHTML = `
      <div style="background: linear-gradient(135deg, #3b82f6, #8b5cf6); color: white; padding: 10px 15px; border-radius: 8px; margin-bottom: 12px; font-size: 13px;">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <span>🚀 <strong>v${version}</strong> available!</span>
          <button id="dismiss-update" style="background: none; border: none; color: white; cursor: pointer; font-size: 16px;">×</button>
        </div>
        <div style="margin-top: 6px; font-size: 11px; opacity: 0.9;">
          Chrome will auto-update soon, or update manually in Extensions.
        </div>
      </div>
    `;
    
    const container = document.querySelector('.container') || document.body.firstElementChild;
    container.insertBefore(banner, container.firstChild);
    
    document.getElementById('dismiss-update').addEventListener('click', () => {
      banner.remove();
      // Remember dismissal for this version
      chrome.storage.local.set({ dismissedUpdate: version });
    });
  }

  async loadUsageStats() {
    try {
      const result = await chrome.storage.sync.get(['usageStats']);
      if (result.usageStats) {
        this.usageStats = result.usageStats;
        // Migrate existing users: give them the welcome pool if they don't have it
        if (this.usageStats.lifetimeFreePool === undefined) {
          this.usageStats.lifetimeFreePool = 100;
        }
        
        const now = new Date();
        const lastReset = this.usageStats.lastResetDate ? new Date(this.usageStats.lastResetDate) : null;
        
        if (!lastReset || this.isNewDay(lastReset, now)) {
          this.usageStats.exportsToday = 0;
          this.usageStats.importsToday = 0;
          this.usageStats.compressToday = 0;
          this.usageStats.lastResetDate = now.toISOString();
          await chrome.storage.sync.set({ usageStats: this.usageStats });
        }
      } else {
        this.usageStats = {
          exportsToday: 0,
          importsToday: 0,
          compressToday: 0,
          lastResetDate: new Date().toISOString(),
          lifetimeFreePool: 100
        };
        await chrome.storage.sync.set({ usageStats: this.usageStats });
      }
    } catch (error) {
      console.error('[LISA] Error loading usage stats:', error);
    }
  }

  isNewDay(lastDate, currentDate) {
    const daysSinceReset = Math.floor((currentDate - lastDate) / (1000 * 60 * 60 * 24));
    return daysSinceReset >= 1;
  }

  async updateUsageStats(type, limitCheck) {
    // Local actions are no longer counted (see checkUsageLimits).
  }

  // What a /api/validate-license answer means. Single source of truth for
  // validateLicenseKey() and loadUserTier(): a valid key is Premium unless
  // the server says its tier is 'free' (a free license, or a PAYG key with
  // no credits left); PAYG keys are flagged so actions get metered.
  _tierFromLicenseResponse(data) {
    const valid = !!data && data.valid === true;
    return {
      userTier: valid && data.tier !== 'free' ? 'premium' : 'free',
      isPayg: valid && data.payg === true
    };
  }

  // Credentials the backend accepts for credits: the Google access token
  // itself (the server verifies it with Google and checks it was issued to
  // this extension) or a license key. Self-declared ids (X-Google-Id /
  // X-Identifier) are rejected, since anyone could claim anyone's id.
  // preferLicense: a PAYG key's credits are what it spends, so use the key.
  async _creditAuthHeaders({ preferLicense = false } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    const { licenseKey } = await chrome.storage.sync.get(['licenseKey']);
    if (preferLicense && licenseKey) {
      headers['X-License-Key'] = licenseKey;
      return headers;
    }
    const token = await new Promise((resolve) => {
      try {
        chrome.identity.getAuthToken({ interactive: false }, (t) => resolve(t || null));
      } catch (_) {
        resolve(null);
      }
    });
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
      return headers;
    }
    if (licenseKey) {
      headers['X-License-Key'] = licenseKey;
      return headers;
    }
    return null;
  }

  // Charges 1 PAYG credit to the stored license key. The key (not a Google
  // identity) is the right identifier: the server resolves it to the email
  // its credits are stored under. True only if the server confirms it.
  async _chargePaygCredit() {
    try {
      const { licenseKey } = await chrome.storage.sync.get(['licenseKey']);
      if (!licenseKey) return false;
      const resp = await fetch(`${LISA_API_ORIGIN}/api/credits/deduct`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-License-Key': licenseKey },
        body: JSON.stringify({ source: 'extension' })
      });
      if (!resp.ok) return false;
      const data = await resp.json();
      return data.success === true;
    } catch (e) {
      console.debug('[LISA] PAYG credit charge failed:', e);
      return false;
    }
  }

  async checkUsageLimits(type) {
    // Everything that runs in the browser is free and unlimited (Amar, 2026-10-25):
    // no welcome pool, no daily cap, no credit per action. Credits pay only for AI
    // (AI Compress, LISA Nexus, Inference Shield), charged by the backend itself.
    return { allowed: true };
  }

  async loadUserTier() {
    try {
      const storage = await chrome.storage.sync.get(['userTier', 'licenseKey', 'isPayg']);
      // Server-side verification (H-2 fix)
      if (storage.licenseKey) {
        try {
          const resp = await fetch(`${LISA_API_ORIGIN}/api/validate-license`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: storage.licenseKey })
          });
          if (resp.ok) {
            const t = this._tierFromLicenseResponse(await resp.json());
            this.userTier = t.userTier;
            this.isPayg = t.isPayg;
            await chrome.storage.sync.set({ userTier: this.userTier, isPayg: this.isPayg });
          } else if (resp.status === 401 || resp.status === 403) {
            // Key no longer valid — don't keep a stale Premium status.
            this.userTier = 'free';
            this.isPayg = false;
            await chrome.storage.sync.set({ userTier: 'free', isPayg: false });
          } else {
            this.userTier = storage.userTier || 'free';
            this.isPayg = storage.isPayg === true;
          }
        } catch (e) {
          this.userTier = storage.userTier || 'free';
          this.isPayg = storage.isPayg === true;
        }
      } else {
        this.userTier = 'free';
        this.isPayg = false;
      }
      
      const tierBadge = document.getElementById('userTier');
      tierBadge.textContent = this.userTier === 'premium' ? 'Premium' : 'Free';
      if (this.userTier === 'premium') {
        tierBadge.classList.add('premium');
      }
      // Gate AI tabs — premium only
      const tabAI = document.getElementById('tabAI');
      if (tabAI && this.userTier !== 'premium') {
        tabAI.style.display = 'none';
      }
      const libTabAI = document.getElementById('libTabCompressed');
      if (libTabAI && this.userTier !== 'premium') {
        libTabAI.style.display = 'none';
      }
    } catch (error) {
      console.error('[LISA] Error loading user tier:', error);
    }
  }

  setupUI() {
    const upgradeBtn = document.getElementById('upgradeBtn');
    if (this.userTier === 'premium') {
      upgradeBtn.style.display = 'none';
      const goPremiumBtn = document.getElementById('settingsSubscribeBtn');
      if (goPremiumBtn) goPremiumBtn.style.display = 'none';
      const upgradeHeader = document.getElementById('upgradeHeader');
      if (upgradeHeader) upgradeHeader.innerHTML = '✅ Your context is secure';
      const upgradeDesc = document.querySelector('#freeUpgradeSection .settings-desc');
      if (upgradeDesc) upgradeDesc.textContent = 'Every conversation kept, every device synced, nothing capped.';
    } else {
      upgradeBtn.style.display = 'inline-block';
      const goPremiumBtnShow = document.getElementById('settingsSubscribeBtn');
      if (goPremiumBtnShow) goPremiumBtnShow.style.display = 'inline-block';
      const upgradeHeaderFree = document.getElementById('upgradeHeader');
      if (upgradeHeaderFree) upgradeHeaderFree.innerHTML = '🚀 Never lose a thread';
      const upgradeDescFree = document.querySelector('#freeUpgradeSection .settings-desc');
      if (upgradeDescFree) upgradeDescFree.textContent = 'Keep every conversation across every device — with nothing capped.';
    }
  }

  async detectPlatform() {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = tabs[0];
      
      if (!tab || !tab.url) {
        this.updatePlatformStatus('No active tab', false);
        return;
      }

      const url = tab.url;
      let platform = null;
      let isSupported = true;

      if (url.startsWith('chrome://') || url.startsWith('chrome-extension://')) {
        this.updatePlatformStatus('Chrome internal page (not supported)', false);
        return;
      }

      if (url.includes('claude.ai')) {
        platform = 'Claude';
      } else if (url.includes('chatgpt.com')) {
        platform = 'ChatGPT';
      } else if (url.includes('gemini.google.com')) {
        platform = 'Gemini';
      } else if (url.includes('grok.com')) {
        platform = 'Grok';
      } else if (url.includes('chat.mistral.ai')) {
        platform = 'Mistral AI';
      } else if (url.includes('chat.deepseek.com')) {
        platform = 'DeepSeek';
      } else if (/copilot\.(microsoft\.)?com/.test(url)) {
        platform = 'Microsoft Copilot';
      } else if (url.includes('perplexity.ai')) {
        platform = 'Perplexity';
      } else if (url.includes('poe.com')) {
        platform = 'Poe';
      } else if (url.includes('huggingface.co')) {
        platform = 'HuggingChat';
      } else if (url.includes('meta.ai')) {
        platform = 'Meta AI';
      } else {
        platform = 'Web Page (Universal)';
      }

      this.updatePlatformStatus(`✅ ${platform} detected`, true);
      this.showSiteEnableBanner(url);
      document.getElementById('extractBtn').disabled = false;
      this.activeTabId = tab.id;
      this.activeTabUrl = tab.url;
      this.showPageActions = platform !== 'Web Page (Universal)';

      // Quick language detection from page sample
      this.detectLanguageFromPage(tab.id);
    } catch (error) {
      console.error('[LISA] Platform detection error:', error);
      this.updatePlatformStatus('Error detecting platform', false);
    }
  }

  // "On this page": the floating button's actions, run in the page by the button's
  // own code (content script). Open by default when the user hid the button.
  async setupPageActions() {
    const section = document.getElementById('pageActions');
    if (!section || !this.showPageActions || !this.activeTabId) return;
    // Shown only while the floating button is hidden: then its actions live here.
    // (Wired either way: hiding the button from this popup reveals the section.)
    let hidden = false;
    try { hidden = !!(await chrome.storage.sync.get(['hideFloatingButton'])).hideFloatingButton; } catch (_) {}
    section.style.display = hidden ? 'block' : 'none';
    section.open = hidden;
    const status = document.getElementById('pageActionStatus');
    const say = (text) => { status.textContent = text; };
    const ask = async (msg) => {
      try {
        return await chrome.tabs.sendMessage(this.activeTabId, { action: 'lisaPageAction', ...msg });
      } catch (_) {
        return { ok: false, error: 'Reload the page, then try again.' };
      }
    };
    section.querySelectorAll('[data-page-action]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const which = btn.dataset.pageAction;
        say('');
        if (which === 'checkpoint') {
          const r = await ask({ which: 'checkpoint-prompt' });
          if (!r || !r.prompt) return say((r && r.error) || 'Could not get the checkpoint request.');
          try {
            await navigator.clipboard.writeText(r.prompt);
            say('Checkpoint request copied: paste it in the chat (Ctrl+V) and send. LISA keeps the reply.');
          } catch (_) {
            say('Could not copy to the clipboard.');
          }
          return;
        }
        if (which === 'handoff') return this.showHandoffTargets(ask, say);
        const r = await ask({ which });
        if (!r || !r.ok) return say((r && r.error) || 'That did not work on this page.');
        // Panels open on the page: close the popup so they can be used.
        if (which === 'pick' || which === 'inference-shield') window.close();
        else if (which === 'star-last') say(r.starred ? '⭐ The last AI reply will be kept word for word.' : 'Star removed.');
        else say('Saving… the file downloads from the page.');
      });
    });
  }

  async showHandoffTargets(ask, say) {
    const box = document.getElementById('handoffTargets');
    if (box.style.display === 'grid') { box.style.display = 'none'; return; }
    const r = await ask({ which: 'handoff-targets' });
    if (!r || !r.ok) return say((r && r.error) || 'Handoff is not available on this page.');
    const names = {
      claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini', grok: 'Grok', deepseek: 'DeepSeek',
      mistral: 'Mistral', copilot: 'Copilot', perplexity: 'Perplexity', huggingchat: 'HuggingChat',
      metaai: 'Meta AI', poe: 'Poe', claudecode: 'Claude Code'
    };
    const targets = [{ platform: r.current, url: r.currentUrl, label: `${names[r.current] || r.current} (fresh session)` }]
      .concat((r.targets || []).map(t => ({ ...t, label: names[t.platform] || t.platform })));
    const label = document.createElement('div');
    label.className = 'targets-label';
    label.textContent = 'Hand off to:';
    box.replaceChildren(label);
    targets.filter(t => t.url).forEach(t => {
      const b = document.createElement('button');
      b.textContent = t.label;
      b.addEventListener('click', async () => {
        say('Opening the new tab…');
        const res = await ask({ which: 'handoff', platform: t.platform, url: t.url });
        if (!res || !res.ok) return say((res && res.error) || 'Handoff did not start.');
        window.close();
      });
      box.appendChild(b);
    });
    box.style.display = 'grid';
  }

  // "Export & compress…" in the floating button opened the popup: start the export.
  async startPendingExport() {
    try {
      const { lisaPendingExport: p } = await chrome.storage.session.get('lisaPendingExport');
      if (!p) return;
      await chrome.storage.session.remove('lisaPendingExport');
      if (p.tabId === this.activeTabId && Date.now() - p.at < 60000 &&
          !document.getElementById('extractBtn').disabled) {
        this.extractConversation();
      }
    } catch (_) { /* no session storage: nothing pending */ }
  }

  // ---- 0.53.7: AI sites are enabled one at a time (optional host permissions) ----
  // Granting happens here (a click in the popup or the welcome page: Chrome asks only after one). The
  // service worker registers the site's scripts and adds LISA to its open tabs (permissions.onAdded), so
  // it works even when Chrome's prompt closes the popup.
  async siteGranted(site) {
    for (const o of site.origins) {
      try { if (await chrome.permissions.contains({ origins: [o] })) return true; } catch (_) {}
    }
    return false;
  }

  siteName(site) {
    return site.label.replace(/ \(.*\)$/, '');
  }

  async enableSite(site) {
    try {
      return await chrome.permissions.request({ origins: site.origins });
    } catch (e) {
      console.debug('[LISA] Site permission request failed:', e && e.message);
      return false;
    }
  }

  async showSiteEnableBanner(url) {
    const banner = document.getElementById('siteEnableBanner');
    if (!banner || typeof lisaSiteForUrl !== 'function') return;
    const id = lisaSiteForUrl(url);
    const site = id && lisaSite(id);
    if (!site || await this.siteGranted(site)) { banner.style.display = 'none'; return this.showReenableBanner(); }
    const name = this.siteName(site);
    const text = document.getElementById('siteEnableText');
    const btn = document.getElementById('siteEnableBtn');
    text.textContent = `LISA isn't enabled on ${name} yet. Enable it to get the floating button, Handoff and ☆ there.`;
    btn.textContent = `Enable LISA on ${name}`;
    btn.disabled = false;
    btn.onclick = async () => {
      btn.disabled = true;
      const ok = await this.enableSite(site);
      if (ok) {
        text.textContent = `✅ LISA is on ${name} now. If the LISA button doesn't appear, reload the page.`;
        btn.style.display = 'none';
      } else {
        text.textContent = `Not enabled. You can enable ${name} any time: Settings → AI sites.`;
        btn.disabled = false;
      }
    };
    banner.style.display = 'block';
  }

  // Once, after the update to 0.53.7: the sites Chrome dropped (HuggingChat, Meta AI, Poe) are offered back.
  async showReenableBanner() {
    const banner = document.getElementById('siteEnableBanner');
    let lost = [];
    try { lost = (await chrome.storage.local.get(['lisaReenableSites'])).lisaReenableSites || []; } catch (_) {}
    const sites = [];
    for (const id of lost) {
      const site = lisaSite(id);
      if (site && !(await this.siteGranted(site))) sites.push(site);
    }
    if (!sites.length) {
      if (lost.length) chrome.storage.local.remove('lisaReenableSites');
      return;
    }
    const names = sites.map((s) => this.siteName(s)).join(', ');
    const text = document.getElementById('siteEnableText');
    const btn = document.getElementById('siteEnableBtn');
    text.textContent = `LISA now asks Chrome for each AI site. Do you use ${names}? Enable LISA there once to keep it.`;
    btn.textContent = 'Enable them';
    const later = document.createElement('button');
    later.className = 'btn site-enable-later';
    later.textContent = "I don't use them";
    later.onclick = () => {
      chrome.storage.local.remove('lisaReenableSites');
      banner.style.display = 'none';
    };
    btn.after(later);
    btn.onclick = async () => {
      btn.disabled = true;
      let ok = false;
      try { ok = await chrome.permissions.request({ origins: sites.flatMap((s) => s.origins) }); } catch (_) {}
      if (ok) {
        chrome.storage.local.remove('lisaReenableSites');
        text.textContent = `✅ LISA is on ${names} again.`;
        btn.style.display = 'none';
        later.remove();
      } else {
        btn.disabled = false;
      }
    };
    banner.style.display = 'block';
  }

  async loadSiteList() {
    const list = document.getElementById('siteList');
    if (!list || typeof LISA_SITES === 'undefined') return;
    const rows = [];
    for (const site of LISA_SITES) {
      const on = await this.siteGranted(site);
      const row = document.createElement('div');
      row.className = 'site-row';
      const label = document.createElement('span');
      label.textContent = site.label;
      const state = document.createElement('span');
      state.className = 'site-state' + (on ? ' on' : '');
      state.textContent = on ? 'enabled' : 'not enabled';
      label.appendChild(state);
      const btn = document.createElement('button');
      btn.className = on ? 'remove' : 'enable';
      btn.textContent = on ? 'Remove' : 'Enable';
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        if (on) {
          try { await chrome.permissions.remove({ origins: site.origins }); } catch (_) {}
        } else {
          await this.enableSite(site);
        }
        this.loadSiteList();
      });
      row.append(label, btn);
      rows.push(row);
    }
    list.replaceChildren(...rows);
  }

  updatePlatformStatus(message, isActive) {
    const status = document.getElementById('platformStatus');
    status.textContent = message;
    status.className = isActive ? 'status active' : 'status';
  }
  
  showLanguageIndicator(lang) {
    const langFlags = {
      'en': 'EN',
      'fr': 'FR', 
      'es': 'ES',
      'ar': 'AR',
      'de': 'DE',
      'zh': 'ZH',
      'arabic': 'AR',
      'chinese': 'ZH',
      'japanese': 'JP',
      'korean': 'KR',
      'cyrillic': 'RU',
      'hebrew': 'HE',
      'ja': 'JP',
      'ko': 'KR',
      'ru': 'RU',
      'he': 'HE'
    };
    
    const indicator = document.getElementById('languageIndicator');
    if (indicator && lang) {
      indicator.textContent = langFlags[lang] || lang.toUpperCase();
      indicator.style.display = 'inline-flex';
    }
  }
  
  async detectLanguageFromPage(tabId) {
    try {
      // Optional feature, and only universal-parser.js answers it — one quick
      // try, no retries (retries re-inject content scripts and used to stack
      // up three 10s timeouts on supported platforms like Claude).
      const response = await this.sendMessageToTab(tabId, { action: 'samplePageText' }, 2000, 0);
      if (response && response.text) {
        const lang = this.detectLanguage(response.text);
        this.showLanguageIndicator(lang);
      }
    } catch (error) {
      // Silently fail - language detection is optional
      console.debug('[LISA] Language detection skipped:', error.message);
    }
  }
  
  detectLanguage(text) {
    if (!text || text.length < 10) return 'en';
    const sample = text.substring(0, 500).toLowerCase();
    
    // Non-Latin scripts — unambiguous
    if (/[\u0600-\u06FF]/.test(sample)) return 'ar';
    if (/[\u4E00-\u9FFF]/.test(sample)) return 'zh';
    if (/[\u3040-\u309F\u30A0-\u30FF]/.test(sample)) return 'ja';
    if (/[\uAC00-\uD7AF]/.test(sample)) return 'ko';
    if (/[\u0400-\u04FF]/.test(sample)) return 'ru';
    if (/[\u0590-\u05FF]/.test(sample)) return 'he';
    
    // Latin languages — score ALL, pick highest
    // Use unique words that don't overlap between languages
    const scores = {
      fr: (sample.match(/\b(les|des|est|sont|avec|dans|pour|cette|nous|vous|mais|aussi|une|faire|comme|très)\b/g) || []).length,
      es: (sample.match(/\b(los|las|una|son|pero|como|más|tiene|puede|hay|esta|esto|también|porque|desde|cuando)\b/g) || []).length,
      de: (sample.match(/\b(der|die|das|ein|eine|ist|sind|haben|nicht|auch|wenn|oder|aber|wird|kann|nach|über|sehr)\b/g) || []).length
    };
    
    // Find the highest scoring language
    const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
    if (best[1] >= 3) return best[0];
    
    return 'en';
  }

  setupEventListeners() {
    // Capture Methods Accordion Toggle
    const captureToggle = document.getElementById('captureMethodsToggle');
    const captureContent = document.getElementById('captureMethodsContent');
    if (captureToggle && captureContent) {
      captureToggle.addEventListener('click', () => {
        captureToggle.classList.toggle('active');
        captureContent.classList.toggle('expanded');
      });
    }

    // Floating button toggle
    const toggleBtn = document.getElementById('toggleFloatBtn');
    chrome.storage.sync.get(['hideFloatingButton'], (result) => {
      toggleBtn.textContent = result.hideFloatingButton
        ? '💾 Show Floating Button'
        : '💾 Hide Floating Button';
    });
    toggleBtn.addEventListener('click', async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) {
        try {
          const resp = await chrome.tabs.sendMessage(tab.id, { action: 'toggleFloatingButton' });
          toggleBtn.textContent = resp.visible
            ? '💾 Hide Floating Button'
            : '💾 Show Floating Button';
          // Hidden: its actions are here. Shown: they are on the page.
          const pageActions = document.getElementById('pageActions');
          if (pageActions && this.showPageActions && this.activeTabId) {
            if (resp.visible) pageActions.style.display = 'none';
            else { pageActions.style.display = 'block'; pageActions.open = true; }
          }
        } catch (e) {
          toggleBtn.textContent = '❌ Refresh page first';
        }
      }
    });

    // Extract conversation
    document.getElementById('extractBtn').addEventListener('click', () => {
      this.extractConversation();
    });

    // Compress
    document.getElementById('compressBtn').addEventListener('click', () => {
      this.compressConversation();
    });
    // Compress tab switching
    document.getElementById('tabLocal').addEventListener('click', () => {
      document.getElementById('tabLocal').style.background = 'rgba(255,255,255,0.1)';
      document.getElementById('tabLocal').style.color = '#fff';
      document.getElementById('tabAI').style.background = 'transparent';
      document.getElementById('tabAI').style.color = 'rgba(255,255,255,0.5)';
      document.getElementById('panelLocal').style.display = 'block';
      document.getElementById('panelAI').style.display = 'none';
    });
    document.getElementById('tabAI').addEventListener('click', () => {
      if (this.userTier !== 'premium') {
        this.openUpgradeModal();
        return;
      }
      document.getElementById('tabAI').style.background = 'linear-gradient(135deg, #6366f1, #8b5cf6)';
      document.getElementById('tabAI').style.color = '#fff';
      document.getElementById('tabLocal').style.background = 'transparent';
      document.getElementById('tabLocal').style.color = 'rgba(255,255,255,0.5)';
      document.getElementById('panelAI').style.display = 'block';
      document.getElementById('panelLocal').style.display = 'none';
      this.fetchAIUsage();
    });
    document.getElementById('aiCompressGoBtn').addEventListener('click', () => {
      this.aiCompressConversation();
    });

    // Generate hash (premium)
    document.getElementById('generateHashBtn').addEventListener('click', () => {
      this.generateHash();
    });

    // Copy hash
    document.getElementById('copyHashBtn').addEventListener('click', () => {
      this.copyHash();
    });
    document.getElementById('saveToLibraryBtn').addEventListener('click', () => {
      this.saveToLibrary();
    });
    // Library filter tabs
    // Library filter tabs — three tabs
    const libTabs = {
      all: { el: document.getElementById('libTabAll'), bg: 'rgba(74,222,128,0.15)', border: 'rgba(74,222,128,0.4)', color: '#4ade80' },
      compressed: { el: document.getElementById('libTabCompressed'), bg: 'rgba(99,102,241,0.15)', border: 'rgba(99,102,241,0.4)', color: '#818cf8' }
    };
    const activateLibTab = (key) => {
      this._libFilter = key;
      for (const [k, t] of Object.entries(libTabs)) {
        if (k === key) {
          t.el.style.background = t.bg;
          t.el.style.borderColor = t.border;
          t.el.style.color = t.color;
        } else {
          t.el.style.background = 'transparent';
          t.el.style.borderColor = 'rgba(255,255,255,0.15)';
          t.el.style.color = 'rgba(226,232,240,0.6)';
        }
      }
      this.applyLibFilter();
    };
    libTabs.all.el.addEventListener('click', () => activateLibTab('all'));
    libTabs.compressed.el.addEventListener('click', () => activateLibTab('compressed'));

    // Download
    document.getElementById('downloadBtn').addEventListener('click', () => {
      this.downloadJSON();
    });

    // Copy suggested prompt
    document.getElementById('copyPromptBtn').addEventListener('click', () => {
      this.copyPrompt();
    });
    
    // Copy all prompt buttons (including alternatives)
    document.querySelectorAll('.copy-alt').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const code = e.target.closest('.prompt-box').querySelector('code');
        if (code) {
          this.copyText(code.textContent, e.target);
        }
      });
    });

    // Help modal
    document.getElementById('helpLink').addEventListener('click', (e) => {
      e.preventDefault();
      this.openHelpModal();
    });

    document.getElementById('closeHelpBtn').addEventListener('click', () => {
      this.closeHelpModal();
    });

    document.getElementById('gotItBtn').addEventListener('click', () => {
      this.closeHelpModal();
    });

    // Close modal on overlay click
    document.getElementById('helpModal').addEventListener('click', (e) => {
      if (e.target.id === 'helpModal') {
        this.closeHelpModal();
      }
    });

    // Upgrade Modal
    document.getElementById('upgradeBtn').addEventListener('click', () => {
      this.openUpgradeModal();
    });

    document.getElementById('closeUpgradeBtn').addEventListener('click', () => {
      this.closeUpgradeModal();
    });

    document.getElementById('subscribeMonthlyBtn').addEventListener('click', () => {
      this.openStripeCheckout('month');
    });

    document.getElementById('subscribeAnnualBtn').addEventListener('click', () => {
      this.openStripeCheckout('annual');
    });

    // PAYG credit bundle buttons
    document.getElementById('buyCreditsStarterBtn').addEventListener('click', () => {
      this.openCreditCheckout('starter');
    });
    document.getElementById('buyCreditsPopularBtn').addEventListener('click', () => {
      this.openCreditCheckout('popular');
    });
    document.getElementById('buyCreditsPropupBtn').addEventListener('click', () => {
      this.openCreditCheckout('pro_topup');
    });

    // Credit balance badge click → open upgrade modal
    const creditBadge = document.getElementById('creditBalance');
    if (creditBadge) {
      creditBadge.addEventListener('click', () => this.openUpgradeModal());
    }

    document.getElementById('learnMoreAppBtn').addEventListener('click', () => {
      this.openAppPage();
    });

    // Close upgrade modal on overlay click
    document.getElementById('upgradeModal').addEventListener('click', (e) => {
      if (e.target.id === 'upgradeModal') {
        this.closeUpgradeModal();
      }
    });

    // Settings Modal
    document.getElementById('settingsLink').addEventListener('click', (e) => {
      e.preventDefault();
      this.openSettingsModal();
    });

    document.getElementById('closeSettingsBtn').addEventListener('click', () => {
      this.closeSettingsModal();
    });

    document.getElementById('validateKeyBtn').addEventListener('click', () => {
      this.validateLicenseKey();
    });
    document.getElementById('settingsSubscribeBtn').addEventListener('click', () => {
      window.open(`${LISA_APP_ORIGIN}/pricing`, '_blank');
    });

    document.getElementById('settingsOpenAppBtn').addEventListener('click', () => {
      this.openAppPage();
    });

    document.getElementById('resetDataBtn').addEventListener('click', () => {
      this.resetExtensionData();
    });

    // Close settings modal on overlay click
    document.getElementById('settingsModal').addEventListener('click', (e) => {
      if (e.target.id === 'settingsModal') {
        this.closeSettingsModal();
      }
    });

    // Enter key to validate license
    document.getElementById('licenseKeyInput').addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        this.validateLicenseKey();
      }
    });

    // Links
    document.getElementById('rateLink').addEventListener('click', (e) => {
      e.preventDefault();
      chrome.tabs.create({ url: 'https://chromewebstore.google.com/detail/lisa-core-ai-memory-libra/dmgnookddagimdcggdlbjmaobmoofhbj/reviews' });
    });
    document.getElementById('feedbackLink').addEventListener('click', (e) => {
      e.preventDefault();
      this.showFeedbackPanel();
    });
    document.getElementById('feedbackBack').addEventListener('click', () => {
      this.hideFeedbackPanel();
    });
    document.getElementById('feedbackSend').addEventListener('click', () => {
      this.submitFeedback();
    });
    // Newsletter signup
    const newsletterBtn = document.getElementById('newsletterBtn');
    if (newsletterBtn) {
      newsletterBtn.addEventListener('click', async () => {
        const email = document.getElementById('newsletterEmail').value.trim();
        const msg = document.getElementById('newsletterMsg');
        if (!email || !email.includes('@')) {
          msg.textContent = 'Please enter a valid email.';
          msg.style.color = '#f87171';
          msg.style.display = 'block';
          return;
        }
        newsletterBtn.disabled = true;
        newsletterBtn.textContent = '...';
        try {
          const resp = await fetch(`${LISA_API_ORIGIN}/api/newsletter/subscribe`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, source: 'popup' })
          });
          const data = await resp.json();
          if (data.success) {
            msg.textContent = '✅ You are on the list!';
            msg.style.color = 'var(--success-color)';
            document.getElementById('newsletterEmail').value = '';
            setTimeout(() => {
              const nlSec = document.getElementById('newsletterSection'); if (nlSec) nlSec.style.display = 'none';
              chrome.storage.local.set({ newsletterSubscribed: true });
            }, 3000);
          } else {
            msg.textContent = 'Something went wrong. Try again.';
            msg.style.color = '#f87171';
            newsletterBtn.disabled = false;
            newsletterBtn.textContent = 'Notify me';
          }
          msg.style.display = 'block';
        } catch (e) {
          msg.textContent = 'Something went wrong. Try again.';
          msg.style.color = '#f87171';
          newsletterBtn.disabled = false;
          newsletterBtn.textContent = 'Notify me';
          msg.style.display = 'block';
        }
      });
    }

    // How to Use collapsible toggle
    document.getElementById('howToToggle').addEventListener('click', () => {
      const content = document.getElementById('howToContent');
      const arrow = document.querySelector('.toggle-arrow');
      if (content.style.display === 'none') {
        content.style.display = 'block';
        arrow.textContent = '▲';
      } else {
        content.style.display = 'none';
        arrow.textContent = '▼';
      }
    });
  }

  copyPrompt() {
    const code = document.getElementById('suggestedPrompt');
    const prompt = code ? code.textContent : "Read this and continue our conversation";
    this.copyText(prompt, document.getElementById('copyPromptBtn'));
  }
  
  copyText(text, btn) {
    navigator.clipboard.writeText(text).then(() => {
      if (btn) {
        const originalText = btn.textContent;
        btn.textContent = '✅';
        setTimeout(() => {
          btn.textContent = originalText;
        }, 1500);
      }
    }).catch(err => {
      console.error('[LISA] Copy failed:', err);
      this.showError('Failed to copy');
    });
  }

  openHelpModal() {
    document.getElementById('helpModal').style.display = 'flex';
  }

  closeHelpModal() {
    document.getElementById('helpModal').style.display = 'none';
  }

  showLoading(message = 'Processing...') {
    document.getElementById('loadingText').textContent = message;
    document.getElementById('loadingOverlay').style.display = 'flex';
  }
  openUpgradeModal() {
    document.getElementById('upgradeModal').style.display = 'flex';
  }

  closeUpgradeModal() {
    document.getElementById('upgradeModal').style.display = 'none';
  }

  hideLoading() {
    document.getElementById('loadingOverlay').style.display = 'none';
  }

  showError(message) {
    this.hideLoading();
    // Update status to show error
    const status = document.getElementById('platformStatus');
    const originalText = status.textContent;
    const originalClass = status.className;
    
    status.textContent = `❌ ${message}`;
    status.className = 'status error';
    
    setTimeout(() => {
      status.textContent = originalText;
      status.className = originalClass;
    }, 3000);
  }

  showUpgradePrompt(feature, description) {
    this.hideLoading();
    const status = document.getElementById('platformStatus');
    const originalText = status.textContent;
    const originalClass = status.className;
    
    this.openUpgradeModal();
    status.className = 'status warning';
    
    setTimeout(() => {
      status.textContent = originalText;
      status.className = originalClass;
    }, 5000);
  }

  // Send message with timeout and retry
  async sendMessageToTab(tabId, message, timeout = 10000, retries = 2) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const response = await this.sendMessageWithTimeout(tabId, message, timeout);
        return response;
      } catch (error) {
        console.warn(`[LISA] Attempt ${attempt + 1} failed:`, error.message);
        
        if (attempt < retries) {
          // Try to inject content script and retry
          await this.injectContentScript(tabId);
          await new Promise(resolve => setTimeout(resolve, 500));
        } else {
          throw error;
        }
      }
    }
  }

  sendMessageWithTimeout(tabId, message, timeout) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Request timed out - try refreshing the page'));
      }, timeout);
      
      chrome.tabs.sendMessage(tabId, message, (response) => {
        clearTimeout(timer);
        
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else if (!response) {
          reject(new Error('No response from page'));
        } else {
          resolve(response);
        }
      });
    });
  }

  async injectContentScript(tabId) {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const url = tab.url || '';
      
      let scriptFile = 'src/content/universal-parser.js';
      
      if (url.includes('claude.ai')) scriptFile = 'src/content/claude-parser.js';
      else if (url.includes('chatgpt.com')) scriptFile = 'src/content/chatgpt-parser.js';
      else if (url.includes('gemini.google.com')) scriptFile = 'src/content/gemini-parser.js';
      else if (url.includes('x.com')) scriptFile = 'src/content/grok-parser.js';
      else if (url.includes('chat.mistral.ai')) scriptFile = 'src/content/mistral-parser.js';
      else if (url.includes('chat.deepseek.com')) scriptFile = 'src/content/deepseek-parser.js';
      else if (/copilot\.(microsoft\.)?com/.test(url)) scriptFile = 'src/content/copilot-parser.js';
      else if (url.includes('perplexity.ai')) scriptFile = 'src/content/perplexity-parser.js';
      else if (url.includes('poe.com')) scriptFile = 'src/content/poe-parser.js';
      else if (url.includes('huggingface.co')) scriptFile = 'src/content/huggingchat-parser.js';
      else if (url.includes('meta.ai')) scriptFile = 'src/content/metaai-parser.js';
      
      await chrome.scripting.executeScript({
        target: { tabId: tabId },
        files: [scriptFile]
      });
      
      console.debug('[LISA] Content script injected:', scriptFile);
    } catch (error) {
      console.error('[LISA] Failed to inject content script:', error);
    }
  }

  async extractConversation() {
    this.showLoading('Extracting conversation (long conversations may take a minute)...');


    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = tabs[0];

      if (!tab || !tab.id) {
        throw new Error('No active tab found');
      }

      // Check if we can access the tab
      if (tab.url?.startsWith('chrome://') || tab.url?.startsWith('chrome-extension://')) {
        throw new Error('Cannot access Chrome internal pages');
      }

      // Sweep can take 60-90s on long ChatGPT conversations (virtualized scrolling)
      const response = await this.sendMessageToTab(tab.id, { action: 'extractViaLisaV' }, 600000, 0);

      if (response.success && response.data) {
        this.currentConversation = response.data;

        // Local disambiguation (Tier 1 — offline, no API cost)
        if (typeof LocalDisambiguator !== 'undefined' && response.data.messages) {
          try {
            const allText = response.data.messages.map(m => m.content || '').join('\n');
            const result = LocalDisambiguator.disambiguate(allText);
            // Coref text rewrite disabled — compromise heuristics scramble message boundaries.
            // NER extraction kept for popup UI display.
            if (result.stats.resolved) {
              console.debug('[LISA] Local disambiguation (NER only, coref rewrite disabled):', result.stats);
            }
            response.data.localEntities = result.entities;
            response.data.disambigStats = result.stats;
          } catch (e) {
            console.warn('[LISA] Local disambiguation skipped:', e.message);
          }
        }

        // Semantic enrichment (anchors, actions, flow metrics)
        if (typeof SemanticAnalyzer !== 'undefined') {
          try {
            const enriched = SemanticAnalyzer.analyze(response.data);
            if (enriched && enriched.session_metadata && enriched.session_metadata.enriched) {
              Object.assign(response.data, enriched);
              console.debug('[LISA] Semantic enrichment applied:',
                Object.keys(enriched.semantic_anchors || {}).length, 'anchors,',
                Object.keys(enriched.action_vectors || {}).length, 'actions');
            }
          } catch (e) {
            console.warn('[LISA] Semantic enrichment skipped:', e.message);
          }
        }

        // Update UI
        document.getElementById('messageCount').textContent = response.data.messageCount || 0;
        document.getElementById('detectedPlatform').textContent = response.data.platform || 'Unknown';
        document.getElementById('extractedInfo').style.display = 'block';
        document.getElementById('compressSection').style.display = 'block';

        // Detect language from extracted content
        const sampleText = (response.data.messages || []).map(m => m.content || '').join(' ').substring(0, 500);
        this.showLanguageIndicator(this.detectLanguage(sampleText));

        this.hideLoading();
        
        // Show helpful message if provided
        if (response.data.userMessage) {
          setTimeout(() => {
            this.updatePlatformStatus(response.data.userMessage, true);
          }, 500);
        }
      } else {
        throw new Error(response.error || 'No content found on this page');
      }
    } catch (error) {
      console.error('[LISA] Extraction error:', error);
      this.showError(error.message || 'Failed to extract. Try refreshing the page.');
    }
  }

  // Fetches the stored checkpoint chain (if any) for a conversation, for
  // buildLeanExport's checkpointHistory option — direct chrome.storage.local
  // access from the popup context, same pattern already used elsewhere in
  // this file (no service-worker round trip needed). Defaults to the
  // currently loaded live conversation's id; pass one explicitly for a
  // saved snapshot instead (derive it from the snapshot's stored url via
  // getConversationIdFromUrl, since a snapshot has no live conversationId
  // of its own — see downloadSnapshot/injectSnapshotAsMarkdown/etc).
  // Returns [] rather than throwing if there's no conversationId or
  // nothing stored yet.
  // Messages starred in the floating button's "Choose messages" (lisaStarKey fingerprints).
  async _getStarredKeys(conversationId = (this.activeTabUrl && getConversationIdFromUrl(this.activeTabUrl)?.id) || this.currentConversation?.conversationId) {
    if (!conversationId) return [];
    try {
      const key = `lisa-stars-${conversationId}`;
      const result = await chrome.storage.local.get(key);
      return Array.isArray(result[key]) ? result[key] : [];
    } catch (_) {
      return [];
    }
  }

  async _getCheckpointHistory(conversationId = this.currentConversation?.conversationId) {
    if (!conversationId) return [];
    try {
      const key = `lisa-acm-checkpoint-${conversationId}`;
      const result = await chrome.storage.local.get(key);
      return result[key]?.history || [];
    } catch (_) {
      return [];
    }
  }

  async compressConversation() {
    if (!this.currentConversation) {
      this.showError('Please extract a conversation first');
      return;
    }
    const limitCheck = await this.checkUsageLimits('compress');
    if (!limitCheck.allowed) {
      this.showError(limitCheck.message);
      this.openUpgradeModal();
      return;
    }

    this.showLoading('Compressing to LISA format...');

    try {
      const response = await chrome.runtime.sendMessage({
        action: 'compress',
        data: this.currentConversation
      });

      if (response.success) {
        this.compressedData = response.compressed;

        // Merge popup enrichment into compressed output
        const conv = this.currentConversation || {};
        if (conv.semantic_anchors) this.compressedData.semantic_anchors = conv.semantic_anchors;
        if (conv.action_vectors) this.compressedData.action_vectors = conv.action_vectors;
        if (conv.flow_metrics) this.compressedData.flow_metrics = conv.flow_metrics;
        if (conv.reconstruction_protocol) this.compressedData.reconstruction_protocol = conv.reconstruction_protocol;
        if (conv.localEntities) this.compressedData.localEntities = conv.localEntities;
        if (conv.disambigStats) this.compressedData.disambigStats = conv.disambigStats;
        if (conv.session_metadata?.enriched) {
          this.compressedData.session_metadata = this.compressedData.session_metadata || {};
          Object.assign(this.compressedData.session_metadata, conv.session_metadata);
        }

          // Calculate semantic enrichment metrics
          const tokens = this.compressedData.semanticTokens || [];
          let entityCount = 0;
          let conceptCount = 0;
          let relationshipCount = 0;
          for (const token of tokens) {
            const t = token.tokens || {};
            entityCount += (t.entities || []).reduce((sum, e) => sum + (e.values || []).length, 0);
            conceptCount += (t.concepts || []).length;
            relationshipCount += (t.relationships || []).length;
          }
          
          document.getElementById('analyzedCount').textContent = tokens.length;
          document.getElementById('entityCount').textContent = entityCount;
          document.getElementById('conceptCount').textContent = conceptCount;
          document.getElementById('relationshipCount').textContent = relationshipCount;

          // Estimate token savings.
          // "Raw" must mean the conversation as the user experienced it —
          // not whatever LISA-V's own processing pipeline happens to carry
          // (e.g. tool_use/tool_result artifacts get folded into message
          // content there, which can inflate this well past what a human
          // would call "the conversation", even with zero code/DOM
          // involved). ACM's monitor already computes a clean estimate
          // straight from the platform's own API response with no such
          // transformation — defer to that when it's available and its
          // message count agrees with what we're about to compress, so
          // the comparison is honest. Falls back to the old chars-based
          // estimate (now matching ACM's own 3.5 chars/token constant,
          // instead of a different divisor that made the two numbers
          // disagree even before the deeper cause above) when ACM isn't
          // running for this platform/page.
          const rawMsgs = (this.currentConversation && this.currentConversation.messages) || [];
          let rawTokenEstimate = null;
          try {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab && tab.id) {
              const acmStatus = await this.sendMessageToTab(tab.id, { action: 'acm_getMonitorStatus' }, 3000, 0);
              if (acmStatus && acmStatus.messageCount === rawMsgs.length && acmStatus.tokenEstimate > 0) {
                rawTokenEstimate = acmStatus.tokenEstimate;
              }
            }
          } catch (_) { /* ACM not available on this page — fall through */ }

          if (rawTokenEstimate == null) {
            let totalOriginalChars = 0;
            for (const m of rawMsgs) {
              totalOriginalChars += (typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content || '').length);
            }
            rawTokenEstimate = Math.round(totalOriginalChars / 3.5);
          }
          
          // Enriched: the semantic structure is pre-parsed, so receiving AI
          // only needs to read the structured metadata, not re-parse raw text
          // Estimate: entities + concepts + relationships as pre-computed tokens
          // that replace expensive NLP inference on the raw text
          const preComputedWork = entityCount + conceptCount + relationshipCount;
          // Measure what the user actually downloads (lean export), not the full compressedData
          const checkpointHistory = await this._getCheckpointHistory();
          const _lean = buildLeanExport(this.compressedData, (this.currentConversation && this.currentConversation.messages) || [], { checkpointHistory, starredKeys: await this._getStarredKeys() });
          // ?? '' — a short conversation gets buildLeanExport's verbatim payload,
          // which has no anchor/semantic_anchors; JSON.stringify(undefined) is
          // undefined, and .length on it crashed the whole compress.
          const _len = v => JSON.stringify(v ?? '').length;
          const enrichedTokenEstimate = Math.round((_len(_lean.messages) + _len(_lean.anchor) + _len(_lean.semantic_anchors) + _len(_lean.session_metadata)) / 4);
          // Inference reduction = pre-resolved signals (entities + concepts + relationships)
          // Each signal replaces ~3 tokens of AI inference work (entity resolution, disambiguation, etc.)
          // Clamped to 5-95% to stay honest
          const inferenceReduction = rawTokenEstimate > 0
            ? Math.min(95, Math.max(5, Math.round(preComputedWork * 3 / rawTokenEstimate * 100)))
            : 0;
          
          const rawTokensSaved = Math.max(0, rawTokenEstimate - enrichedTokenEstimate);
          const rawTokensSavedPct = rawTokenEstimate > 0 ? Math.round(rawTokensSaved / rawTokenEstimate * 100) : 0;

          document.getElementById('rawTokens').textContent = rawTokenEstimate.toLocaleString();
          document.getElementById('enrichedTokens').textContent = enrichedTokenEstimate.toLocaleString();
          document.getElementById('rawTokensSaved').textContent = rawTokensSaved.toLocaleString() + ' (' + rawTokensSavedPct + '%)';
          document.getElementById('tokensSaved').textContent = '~' + inferenceReduction + '% inference pre-resolved';
          document.getElementById('inferenceSavedRow').style.display = '';
          document.getElementById('compressionInfo').style.display = 'block';
        document.getElementById('downloadSection').style.display = 'block';

        // Show hashing section (visible for all, but only works for premium)
        document.getElementById('hashingSection').style.display = 'block';
        
        // Show language indicator
        this.showLanguageIndicator(this.compressedData.session_metadata?.language);

        await this.updateUsageStats('compress', limitCheck);
        this.setupUI(); // Refresh button texts with new count


        this.hideLoading();
      } else {
        throw new Error(response.error || 'Compression failed');
      }
    } catch (error) {
      console.error('[LISA] Compression error:', error);
      this.showError('Compression failed: ' + error.message);
    }
  }

  async fetchAIUsage() {
    try {
      const storage = await chrome.storage.sync.get(['licenseKey']);
      const licenseKey = storage.licenseKey || '';
      if (!licenseKey) return;
      const resp = await fetch(`${LISA_API_ORIGIN}/api/usage`, {
        headers: { 'X-License-Key': licenseKey }
      });
      if (!resp.ok) return;
      const data = await resp.json();
      const counter = document.getElementById('aiUsageCounter');
      if (counter && data.usage) {
        const remaining = data.usage.remaining ?? (data.usage.limit - data.usage.today);
        counter.textContent = remaining + '/' + data.usage.limit + ' AI compressions remaining today';
      }
    } catch (e) {
      console.debug('[LISA] Failed to fetch AI usage:', e);
    }
  }

  async aiCompressConversation() {
    if (!this.currentConversation) {
      this.showError('Please extract a conversation first');
      return;
    }
    const provider = document.getElementById('aiProviderSelect').value;
    const numAnchors = parseInt(document.getElementById('aiAnchorSelect').value);
    this.showLoading('AI compressing with ' + provider.charAt(0).toUpperCase() + provider.slice(1) + ' — may take a minute...');
    // Show simulated progress bar
    document.getElementById('loadingProgress').style.display = 'block';
    const progressBar = document.getElementById('loadingProgressBar');
    const progressText = document.getElementById('loadingProgressText');
    let progress = 0;
    const progressInterval = setInterval(() => {
      if (progress < 90) {
        progress += Math.random() * 8 + 2;
        if (progress > 90) progress = 90;
        progressBar.style.width = Math.round(progress) + '%';
        progressText.textContent = Math.round(progress) + '%';
        if (progress > 30) document.getElementById('loadingText').textContent = 'Analyzing semantic structure...';
        if (progress > 60) document.getElementById('loadingText').textContent = 'Extracting anchors & action items...';
        if (progress > 80) document.getElementById('loadingText').textContent = 'Finalizing compression...';
      }
    }, 800);

    try {
      // Build the conversation text from extracted messages
      const messages = this.currentConversation.messages || [];
      const conversationText = messages.map(m => {
        const role = (m.role || 'assistant').charAt(0).toUpperCase() + (m.role || 'assistant').slice(1);
        return role + ': ' + (m.content || m.v || '');
      }).join('\n\n');

      if (conversationText.length < 100) {
        this.showError('Conversation too short for AI compression (min 100 characters)');
        return;
      }
      // Warn about very long conversations
      const charCount = conversationText.length;
      const estTokens = Math.round(charCount / 3.5);
      if (charCount > 500000) {
        this.showError('Conversation too long for AI compression (' + charCount.toLocaleString() + ' chars, ~' + estTokens.toLocaleString() + ' tokens). Try a shorter conversation.');
        clearInterval(progressInterval);
        document.getElementById('loadingProgress').style.display = 'none';
        this.hideLoading();
        return;
      }
      if (charCount > 200000) {
        document.getElementById('loadingText').textContent = 'Large conversation (' + Math.round(charCount/1000) + 'k chars) — this may take a few minutes...';
      }

      // Get license key
      const storage = await chrome.storage.sync.get(['licenseKey']);
      const licenseKey = storage.licenseKey || '';
      if (!licenseKey) {
        this.showError('License key required for AI Compress. Enter it in Settings.');
        return;
      }

      const controller = new AbortController();
      const fetchTimeout = setTimeout(() => controller.abort(), 240000); // 4 minutes
      const response = await fetch(`${LISA_API_ORIGIN}/api/compress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-License-Key': licenseKey
        },
        body: JSON.stringify({
          conversation: conversationText,
          provider: provider,
          num_anchors: numAnchors
        }),
        signal: controller.signal
      });
      clearTimeout(fetchTimeout);

      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        if (err.detail?.error_code === 'LICENSE_REQUIRED') {
          this.showError('Valid license key required for AI Compress.');
        } else if (err.detail?.error_code === 'INSUFFICIENT_CREDITS') {
          clearInterval(progressInterval);
          document.getElementById('loadingProgress').style.display = 'none';
          this.showError(err.detail.message || 'Not enough credits for AI Compress. Top up to continue.');
          this.loadCreditBalance();
        } else if (err.detail?.error_code === 'DAILY_LIMIT_EXCEEDED') {
          clearInterval(progressInterval);
          document.getElementById('loadingProgress').style.display = 'none';
          this.showError('Daily compression limit reached. Try again tomorrow.');
        } else {
          clearInterval(progressInterval);
          document.getElementById('loadingProgress').style.display = 'none';
          this.showError(err.detail?.error || err.detail || 'AI compression failed');
        }
        return;
      }

      const data = await response.json();
      if (data.success && data.token) {
        // Map backend token structure to match download expectations
        const aiToken = data.token;
        const conv = this.currentConversation || {};
        aiToken.metadata = aiToken.metadata || {
          platform: conv.platform || aiToken.session_metadata?.platform || 'Unknown',
          title: conv.title || aiToken.session_metadata?.session_id || 'AI Compressed Conversation',
          originalUrl: conv.url || '',
          url: conv.url || '',
          messageCount: conv.messageCount || aiToken.session_metadata?.anchor_count || 0
        };
        aiToken.semanticTokens = aiToken.semanticTokens || [];
        this.compressedData = aiToken;
        this.compressedData._aiCompressed = true;
        this.loadCreditBalance(); // PAYG: the server just charged for this

        // Merge popup enrichment into AI compressed output
        const convEnrich = this.currentConversation || {};
        if (convEnrich.semantic_anchors && !this.compressedData.semantic_anchors) {
          const leanAnchors = {};
          for (const [k, v] of Object.entries(convEnrich.semantic_anchors)) {
            const { content, ...rest } = v;
            leanAnchors[k] = rest;
          }
          this.compressedData.semantic_anchors = leanAnchors;
        }
        if (convEnrich.action_vectors && !this.compressedData.action_vectors) this.compressedData.action_vectors = convEnrich.action_vectors;
        if (convEnrich.flow_metrics) this.compressedData.flow_metrics = convEnrich.flow_metrics;
        if (convEnrich.reconstruction_protocol) this.compressedData.reconstruction_protocol = convEnrich.reconstruction_protocol;
        if (convEnrich.localEntities) this.compressedData.localEntities = convEnrich.localEntities;
        if (convEnrich.disambigStats) this.compressedData.disambigStats = convEnrich.disambigStats;

        // Show compression results from AI token metadata
        const meta = aiToken.session_metadata || {};
        const anchors = aiToken.semantic_anchors || {};
        const actions = aiToken.action_vectors || {};
        const anchorCount = Object.keys(anchors).length;
        const actionCount = Object.keys(actions).length;
        const ratio = (data.stats && data.stats.compression_ratio) || meta.compression_ratio || ((Math.round(conversationText.length / 5)) / Math.max(Math.round(JSON.stringify(aiToken).length / 5), 1)).toFixed(1) + ':1';

        document.getElementById('analyzedCount').textContent = messages.length + ' messages';
        document.getElementById('entityCount').textContent = anchorCount + ' anchors';
        document.getElementById('conceptCount').textContent = actionCount + ' action items';
        document.getElementById('relationshipCount').textContent = ratio + ' compression';
        // Use real tiktoken counts from backend when available, fallback to estimate
        const backendStats = data.stats || {};
        const rawTokens = backendStats.original_tokens || Math.round(conversationText.length / 3.5);
        // Show JSON token estimate — what actually gets injected
        const compressed = this.compressedData;
        const rawMsgs = this.currentConversation?.messages || [];
        const lean = buildLeanExport(compressed, rawMsgs);
        const jsonText = JSON.stringify(lean, null, 2);
        const mdTokens = Math.round(jsonText.length / 3.5);
        const isExact = !!backendStats.original_tokens;
        document.getElementById('rawTokens').textContent = (isExact ? '' : '~') + rawTokens.toLocaleString();
        document.getElementById('enrichedTokens').textContent = '~' + mdTokens.toLocaleString();
        const saved = Math.max(0, rawTokens - mdTokens);
        const savePct = rawTokens > 0 ? Math.round(saved / rawTokens * 100) : 0;
        // This mode has no separate inference-cost-saved computation (that
        // metric is specific to the free-tier local semanticTokens path) —
        // was previously mislabeled into that slot; belongs in "Tokens saved".
        // Hide the row outright rather than leaving it unset: compressionInfo
        // is the same shared block local Compress uses, so running AI
        // Compress right after a local Compress left that row showing the
        // stale local-run value underneath the fresh AI numbers.
        document.getElementById('rawTokensSaved').textContent = '~' + saved.toLocaleString() + ' (' + savePct + '%)';
        document.getElementById('inferenceSavedRow').style.display = 'none';
        document.getElementById('compressionInfo').style.display = 'block';
        document.getElementById('downloadSection').style.display = 'block';
        document.getElementById('hashingSection').style.display = 'block';
        const aiOpts = document.getElementById('aiCompressOptions'); if (aiOpts) aiOpts.style.display = 'none';
        clearInterval(progressInterval);
        progressBar.style.width = '100%';
        progressText.textContent = '100%';
        setTimeout(() => {
          document.getElementById('loadingProgress').style.display = 'none';
          progressBar.style.width = '0%';
          this.hideLoading();
          // Show usage info
          const usage = data.usage || {};
          let statusMsg = 'AI compression complete (' + provider + ')';
          if (usage.today != null && usage.limit) {
            statusMsg += ' — ' + (usage.limit - usage.today) + '/' + usage.limit + ' remaining today';
          }
          if (usage.credit_balance != null) {
            statusMsg += ' — ' + usage.credit_balance + ' credits left';
          }
          this.updatePlatformStatus(statusMsg, true);
          // Update AI usage counter from response
          const counter = document.getElementById('aiUsageCounter');
          if (counter && usage.today != null && usage.limit) {
            const remaining = usage.limit - usage.today;
            counter.textContent = remaining + '/' + usage.limit + ' AI compressions remaining today';
          }
          if (usage.low_balance_warning) {
            setTimeout(() => this.showError(usage.low_balance_warning), 2000);
          }
          this.loadCreditBalance();
        }, 500);
      } else {
        clearInterval(progressInterval);
        document.getElementById('loadingProgress').style.display = 'none';
        this.showError(data.error || 'AI compression failed');
      }
    } catch (error) {
      clearInterval(progressInterval);
      document.getElementById('loadingProgress').style.display = 'none';
      console.error('[LISA] AI compression error:', error);
      if (error.name === 'AbortError') {
        this.showError('AI compression timed out — conversation may be too long. Try fewer anchors or a shorter conversation.');
      } else {
        this.showError('AI compression failed: ' + (error.message || 'Network error'));
      }
    }
  }

  async generateHash() {
    if (!this.compressedData) {
      this.showError('Please compress a conversation first');
      return;
    }

    if (this.userTier !== 'premium') {
      this.showUpgradePrompt('LISA Hash', 'Get verified, tamper-proof output with cryptographic integrity');
      return;
    }

    this.showLoading('Generating LISA Hash...');

    try {
      const response = await chrome.runtime.sendMessage({
        action: 'generateHash',
        data: this.compressedData
      });

      if (response.success) {
        document.getElementById('hashValue').textContent = response.hashData.hash;
        document.getElementById('hashInfo').style.display = 'block';
        this.compressedData.lisaHash = response.hashData;
        this.hideLoading();
      } else {
        throw new Error(response.error || 'Hash generation failed');
      }
    } catch (error) {
      console.error('[LISA] Hash generation error:', error);
      this.showError('Hash generation failed');
    }
  }

  copyHash() {
    const hashValue = document.getElementById('hashValue').textContent;
    navigator.clipboard.writeText(hashValue).then(() => {
      const btn = document.getElementById('copyHashBtn');
      const originalText = btn.textContent;
      btn.textContent = '✓ Copied!';
      setTimeout(() => {
        btn.textContent = originalText;
      }, 2000);
    }).catch(err => {
      console.error('[LISA] Copy hash failed:', err);
    });
  }



  async downloadJSON() {
    if (!this.compressedData) {
      this.showError('No compressed data to download');
      return;
    }

    const limitCheck = await this.checkUsageLimits('export');
    if (!limitCheck.allowed) {
      this.showError(limitCheck.message);
        this.openUpgradeModal();
      return;
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const platform = (this.compressedData.metadata.platform || 'unknown').replace(/[.\s()]/g, '-');
    const title = lisaSafeTitle(this.compressedData.metadata?.title || '');
    const filename = title ? `${title}-lisa-${platform}-${timestamp}.json` : `lisa-${platform}-${timestamp}.json`;

    const lean = buildLeanExport(this.compressedData, (this.currentConversation && this.currentConversation.messages) || [], { checkpointHistory: await this._getCheckpointHistory(), starredKeys: await this._getStarredKeys() });

    const downloadData = {
      _instructions: 'LISA semantic export. Read anchor for session context. Use messages[].summary for condensedturns, or messages[].tokens for full semantic analysis. Upload to any AI and say: read this LISA file and continue the conversation.',
      platform: this.compressedData.metadata?.platform || 'Unknown',
      url: this.compressedData.metadata?.originalUrl || this.compressedData.metadata?.url || '',
      title: this.compressedData.metadata?.title || 'Compressed Conversation',
      messageCount: this.compressedData.metadata?.messageCount || 0,
      messages: lean.messages,
      format: lean.isVerbatim ? 'verbatim' : 'compressed',
      exportedAt: new Date().toISOString(),
      anchor: lean.anchor,
      semantic_anchors: lean.semantic_anchors,
      session_metadata: lean.session_metadata
    };
    const dataStr = JSON.stringify(downloadData, null, 2);
    const dataBlob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(dataBlob);

    // 0.53.7: a link download (LISA no longer asks for the downloads permission). Chrome's own
    // "Ask where to save each file" setting decides whether a dialog shows.
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (error) {
      console.error('[LISA] Download error:', error);
      this.showError('Download failed');
      return;
    }
    this.updateUsageStats('export', limitCheck);
    this.setupUI(); // Refresh button texts with new count
    this.trackEvent('download', {
      platform: platform,
      hasHash: !!this.compressedData.lisaHash
    });
  }
  async saveToLibrary() {
    if (!this.compressedData) {
      this.showError('No compressed data to save');
      return;
    }

    const limitCheck = await this.checkUsageLimits('export');
    if (!limitCheck.allowed) {
      this.showError(limitCheck.message);
      this.openUpgradeModal();
      return;
    }

    try {
      this.showLoading('Saving to library...');
      
      const data = {
        platform: this.compressedData.metadata?.platform || 'Unknown',
        url: this.compressedData.metadata?.originalUrl || this.compressedData.metadata?.url || window.location.href,
        title: this.compressedData.metadata?.title || 'Compressed Conversation',
        messageCount: this.compressedData.metadata?.messageCount || 0,
        // Raw verbatim messages — without these, saveSnapshot() stores an
        // empty capture.messages, and every downstream read (download,
        // inject, markdown-wrap) loses the raw text needed for the
        // edge-verbatim opening/closing and the compression gate. This was
        // the actual reason "save to library then download" reverted to
        // summary-only output while an immediate download (which still had
        // this.currentConversation in scope) worked correctly.
        messages: this.currentConversation?.messages || [],
        format: this.compressedData._aiCompressed ? 'ai-compressed' : 'compressed',
        content: this.compressedData
      };

      const response = await chrome.runtime.sendMessage({ 
        action: 'extractAndSave',
        source: 'popup-compressed',
        data: data
      });

      this.hideLoading();

      if (response && response.success) {
        await this.updateUsageStats('export', limitCheck);
        this.setupUI(); // Refresh button texts with new count

        this.updatePlatformStatus('✅ Saved to library!', true);
        this.loadSnapshots();

      } else {
        this.showError(response?.error || 'Failed to save');
      }
    } catch (error) {
      this.hideLoading();
      console.error('[LISA] Save to library error:', error);
      this.showError('Could not save to library');
    }
  }
  initiateSubscription() {
    this.trackEvent('subscription_initiated');
    
    // Open the upgrade modal to let user choose plan, then redirect to Stripe Checkout
    this.openStripeCheckout('month');
  }

  async openStripeCheckout(plan = 'month') {
    try {
      const priceId = plan === 'annual' 
        ? STRIPE_CONFIG.products.premium_annual.priceId 
        : STRIPE_CONFIG.products.premium_monthly.priceId;

      const client = new StripeClient(STRIPE_CONFIG.publishableKey, STRIPE_CONFIG.apiBaseUrl);
      await client.openCheckout(priceId, plan);
      
      // Close modals after redirect initiated
      this.closeUpgradeModal();
    } catch (error) {
      console.error('[LISA] Checkout error:', error);
      this.showError('Failed to open checkout. Please try again.');
    }
  }


  async openCreditCheckout(bundle) {
    try {
      // Credits go to whoever the server can verify: the signed-in Google
      // account, else the license key. Without either, they go to the
      // checkout email, and the PAYG key emailed after payment unlocks them.
      let email = '';
      let headers = null;
      try {
        headers = await this._creditAuthHeaders({ preferLicense: this.isPayg });
      } catch (e) {
        console.debug('[LISA] Could not get credentials for credit checkout:', e);
      }
      if (!headers) {
        email = prompt('Enter your email. Your credits and a PAYG key will be sent to it:') || '';
        if (!email) return;
        headers = { 'Content-Type': 'application/json' };
      }
      const response = await fetch(`${LISA_API_ORIGIN}/api/credits/purchase`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ bundle, email })
      });
      const data = await response.json();
      if (data.checkout_url) {
        this.closeUpgradeModal();
        chrome.tabs.create({ url: data.checkout_url });
      } else {
        this.showError('Credit checkout error. Please try again.');
      }
    } catch (error) {
      console.error('[LISA] Credit checkout error:', error);
      this.showError('Failed to open checkout. Please try again.');
    }
  }

  async loadCreditBalance() {
    try {
      // A PAYG key's credits are what it spends (see _chargePaygCredit), so
      // show that balance — not a Google identity's, which may differ.
      const headers = await this._creditAuthHeaders({ preferLicense: this.isPayg });
      if (!headers) return;

      const response = await fetch(`${LISA_API_ORIGIN}/api/credits/balance`, {
        headers
      });
      if (!response.ok) return;
      const data = await response.json();
      const balance = data.balance || 0;
      const badge = document.getElementById('creditBalance');
      const count = document.getElementById('creditCount');
      if (badge && count) {
        count.textContent = balance.toLocaleString(); // template already says "credits"
        // Signed in: always show the balance, 0 included, so an empty balance
        // isn't mistaken for "no credits feature". At 0 it turns amber and says why.
        badge.style.display = 'inline-block';
        badge.style.background = balance > 0 ? 'var(--accent, #6366f1)' : '#b45309';
        badge.title = balance > 0 ? 'Your credit balance' : 'No credits left. Click to top up.';
      }
    } catch (e) {
      console.debug('[LISA] Could not load credit balance:', e);
    }
  }
  async showNewsletterIfEligible() {
    if (this.userTier === 'premium') return; // this.isPremium is never set in the popup
    try {
      const { newsletterSubscribed } = await chrome.storage.local.get('newsletterSubscribed');
      if (!newsletterSubscribed) {
        const section = document.getElementById('newsletterSection');
        if (section) section.style.display = 'block';
      }
    } catch (e) {
      console.debug('[LISA] Newsletter eligibility check failed:', e);
    }
  }

  openAppPage() {
    const appUrl = this.userTier === 'premium' 
      ? `${LISA_APP_ORIGIN}/app`
      : `${LISA_APP_ORIGIN}/landing`;

    this.trackEvent('app_page_clicked');
    chrome.tabs.create({ url: appUrl });
  }

  // ============================================
  // SETTINGS MODAL METHODS
  // ============================================

  openSettingsModal() {
    // Load current license key if exists
    this.loadLicenseKey();
    this.updateTierDisplay();
    
    // Show subscription management for premium users
    if (this.userTier === 'premium') {
      this.displaySubscriptionInfo();
    } else {
      // Hide subscription info for free users
      const subscriptionInfo = document.getElementById('subscriptionInfo');
      if (subscriptionInfo) {
        subscriptionInfo.style.display = 'none';
      }
    }
    
    this.loadAcmPreferences();
    this.loadGatewayUsageSetting();
    this.loadSiteList();

    document.getElementById('settingsModal').style.display = 'flex';
    this.trackEvent('settings_modal_opened');
  }

  closeSettingsModal() {
    document.getElementById('settingsModal').style.display = 'none';
  }

  async loadAcmPreferences() {
    try {
      const result = await chrome.storage.sync.get(['acmPlatforms', 'acmEnabled']);
      const platforms = result.acmPlatforms || [];
      const enabled = result.acmEnabled !== false;

      const checkboxes = document.querySelectorAll('#acmPlatformPrefs input[type="checkbox"]');
      checkboxes.forEach(cb => {
        cb.checked = platforms.includes(cb.value);
        cb.addEventListener('change', () => this.saveAcmPlatforms());
      });

      const toggle = document.getElementById('acmEnabledToggle');
      if (toggle) {
        toggle.checked = enabled;
        toggle.addEventListener('change', () => {
          chrome.storage.sync.set({ acmEnabled: toggle.checked });
        });
      }
    } catch (_) {}
  }

  // Claude usage → LISA Gateway (src/content/claude-usage-report.js). Off by default; needs a key.
  async loadGatewayUsageSetting() {
    try {
      const toggle = document.getElementById('gatewayUsageToggle');
      const status = document.getElementById('gatewayUsageStatus');
      const alerts = document.getElementById('gatewayAlertsToggle');
      if (!toggle || !status) return;
      const show = async () => {
        const { gatewayUsageReport, gatewayUsageAlerts, licenseKey } = await chrome.storage.sync.get(['gatewayUsageReport', 'gatewayUsageAlerts', 'licenseKey']);
        const { lisaUsageLast } = await chrome.storage.local.get(['lisaUsageLast']);
        toggle.checked = gatewayUsageReport === true;
        toggle.disabled = !licenseKey;
        if (alerts) {
          alerts.checked = gatewayUsageAlerts !== false;  // on unless turned off
          alerts.disabled = !licenseKey || !toggle.checked;
        }
        const claudeOn = await chrome.permissions.contains({ origins: ['https://claude.ai/*'] }).catch(() => true);
        if (!licenseKey) status.textContent = 'Add your LISA key to use this.';
        else if (!toggle.checked) status.textContent = '';
        else if (!claudeOn) status.textContent = 'Enable LISA on Claude first: Settings → AI sites.';
        else if (lisaUsageLast && lisaUsageLast.at) {
          status.textContent = 'Last sent: ' + new Date(lisaUsageLast.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
        } else status.textContent = 'Open or reload claude.ai: the first report goes out within a minute.';
      };
      if (!toggle.dataset.lisaBound) {
        toggle.dataset.lisaBound = '1';
        // Desktop notifications are optional since 0.53.7: asked when the warnings are switched on.
        // Without them the warnings still show on the LISA icon and on the claude.ai page.
        const askNotifications = () => {
          try { chrome.permissions.request({ permissions: ['notifications'] }).catch(() => {}); } catch (_) {}
        };
        toggle.addEventListener('change', async () => {
          await chrome.storage.sync.set({ gatewayUsageReport: toggle.checked });
          if (toggle.checked && (!alerts || alerts.checked)) askNotifications();
          show();
        });
        if (alerts) alerts.addEventListener('change', async () => {
          await chrome.storage.sync.set({ gatewayUsageAlerts: alerts.checked });
          if (alerts.checked) askNotifications();
        });
      }
      await show();
    } catch (_) {}
  }

  async saveAcmPlatforms() {
    const checkboxes = document.querySelectorAll('#acmPlatformPrefs input[type="checkbox"]');
    const selected = [];
    checkboxes.forEach(cb => { if (cb.checked) selected.push(cb.value); });
    await chrome.storage.sync.set({ acmPlatforms: selected });
  }

  async loadLicenseKey() {
    try {
      const result = await chrome.storage.sync.get(['licenseKey']);
      if (result.licenseKey) {
        document.getElementById('licenseKeyInput').value = result.licenseKey;
      }
    } catch (error) {
      console.error('[LISA] Failed to load license key:', error);
    }
  }

  updateTierDisplay() {
    const tierDisplay = document.getElementById('currentTierDisplay');
    tierDisplay.textContent = this.userTier === 'premium' ? 'Premium' : 'Free';
    tierDisplay.className = this.userTier === 'premium' ? 'premium' : '';
  }

  displaySubscriptionInfo() {
    const subscriptionInfo = document.getElementById('subscriptionInfo');
    if (subscriptionInfo) {
      subscriptionInfo.style.display = 'block';
      subscriptionInfo.innerHTML = `
        <div class="subscription-management">
          <h3>💼 Subscription Management</h3>
          <p>Your subscription auto-renews unless cancelled.</p>
          <p><strong>To cancel or manage your subscription:</strong></p>
          <ul>
            <li>Use the "Manage Billing" link in your Stripe receipt email, or</li>
            <li>Email <a href="mailto:cancellation@sat-chain.com">cancellation@sat-chain.com</a></li>
          </ul>
          <button id="manageSubscriptionBtn" class="btn btn-secondary">
            Manage via Stripe Portal
          </button>
        </div>
      `;
      
      // Add event listener for manage button
      const manageBtn = document.getElementById('manageSubscriptionBtn');
      if (manageBtn) {
        manageBtn.addEventListener('click', () => {
          this.openStripePortal();
        });
      }
    }
  }

  async openStripePortal() {
    try {
      const storage = await chrome.storage.sync.get(['licenseKey', 'subscriptionId']);
      if (!storage.licenseKey && !storage.subscriptionId) {
        this.showError('No active subscription found');
        return;
      }
      
      this.showLoading('Opening billing portal...');
      
      // Call backend to create a portal session
      const response = await fetch(`${STRIPE_CONFIG.apiBaseUrl}/create-portal-session`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          licenseKey: storage.licenseKey,
          subscriptionId: storage.subscriptionId
        })
      });
      
      this.hideLoading();
      
      if (!response.ok) {
        throw new Error(`Portal creation failed: ${response.status}`);
      }
      
      const data = await response.json();
        
        if (data.valid !== true) {
          this.showLicenseStatus('invalid', '❌', 'Invalid license key');
          validateBtn.disabled = false;
          validateBtn.textContent = 'Validate';
          return;
        }
      if (data.url) {
        chrome.tabs.create({ url: data.url });
        this.trackEvent('stripe_portal_opened');
      } else {
        this.showError('Could not open billing portal');
      }
    } catch (error) {
      console.error('[LISA] Portal error:', error);
      this.hideLoading();
      this.showError('Failed to open billing portal. Please email cancellation@sat-chain.com');
    }
  }

  async validateLicenseKey() {
    const licenseKey = document.getElementById('licenseKeyInput').value.trim();
    const statusDiv = document.getElementById('licenseStatus');
    const statusIcon = document.getElementById('licenseStatusIcon');
    const statusText = document.getElementById('licenseStatusText');
    const validateBtn = document.getElementById('validateKeyBtn');
    
    if (!licenseKey) {
      this.showLicenseStatus('invalid', '❌', 'Please enter a license key');
      return;
    }

    // Show validating state
    validateBtn.disabled = true;
    validateBtn.textContent = 'Validating...';
    this.showLicenseStatus('validating', '🔄', 'Validating license key...');

    try {
      // Call the app API to validate the license (key sent in body, not URL)
      let response;
      try {
        response = await fetch(`${LISA_API_ORIGIN}/api/validate-license`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ key: licenseKey })
        });
      } catch (networkError) {
        // Only a failed request (offline, DNS, server unreachable) lands
        // here — everything else below has a real HTTP status to report.
        console.error('[LISA] License validation: server unreachable:', networkError);
        this.showLicenseStatus('invalid', '❌', "Couldn't reach the LISA server. Check your connection and try again.");
        return;
      }

      if (response.ok) {
        const data = await response.json();
        
        if (data.valid !== true) {
          this.showLicenseStatus('invalid', '❌', 'Invalid license key');
          validateBtn.disabled = false;
          validateBtn.textContent = 'Validate';
          return;
        }
        
        // Store the validated license — tier from what the server says, not
        // "premium" for any valid key (that made PAYG keys unlimited/free).
        const t = this._tierFromLicenseResponse(data);
        await chrome.storage.sync.set({
          licenseKey: licenseKey,
          userTier: t.userTier,
          isPayg: t.isPayg,
          licenseValidatedAt: new Date().toISOString()
        });

        this.userTier = t.userTier;
        this.isPayg = t.isPayg;
        this.updateTierDisplay();
        this.updateTierBadge();
        this.loadCreditBalance();

        this.showLicenseStatus('valid', '✅', t.isPayg
          ? (t.userTier === 'premium'
              ? 'PAYG license valid — Premium while credits last: 1 credit per extension action (Compress, Markdown, LISA-V, Handoff), 5 per AI Compress'
              : 'PAYG license valid — no credits left (Free tier until you top up)')
          : `License valid! Tier: ${data.tier || 'Pro'}`);
        this.trackEvent('license_validated', { tier: data.tier });
        
      } else if (response.status === 401 || response.status === 403) {
        this.showLicenseStatus('invalid', '❌', 'Invalid license key');
      } else {
        // Previously every non-401/403 status was reported as "check your
        // internet connection", hiding server errors behind a network message.
        let body = '';
        try { body = (await response.text()).slice(0, 300); } catch (_) {}
        console.error('[LISA] License validation: HTTP ' + response.status, body);
        this.showLicenseStatus('invalid', '❌', response.status >= 500
          ? `LISA server error (HTTP ${response.status}). Please try again shortly.`
          : `Unexpected server response (HTTP ${response.status}). Please contact support.`);
      }

    } catch (error) {
      // Reaching here means the server answered but something after that
      // failed (unreadable response, storage error) — not a connection issue.
      console.error('[LISA] License validation error:', error);
      this.showLicenseStatus('invalid', '❌', 'Something went wrong while validating the license. Please try again.');
    } finally {
      validateBtn.disabled = false;
      validateBtn.textContent = 'Validate';
    }
  }

  localValidateLicense(_key) {
    // Offline validation intentionally disabled — always require server verification
    return false;
  }

  showLicenseStatus(type, icon, message) {
    const statusDiv = document.getElementById('licenseStatus');
    const statusIcon = document.getElementById('licenseStatusIcon');
    const statusText = document.getElementById('licenseStatusText');
    
    statusDiv.style.display = 'flex';
    statusDiv.className = `license-status ${type}`;
    statusIcon.textContent = icon;
    statusText.textContent = message;
  }

  updateTierBadge() {
    const tierBadge = document.getElementById('userTier');
    const upgradeBtn = document.getElementById('upgradeBtn');
    
    if (this.userTier === 'premium') {
      tierBadge.textContent = 'Premium';
      tierBadge.classList.add('premium');
      upgradeBtn.style.display = 'none';
      const goPremiumBtn = document.getElementById('settingsSubscribeBtn');
      if (goPremiumBtn) goPremiumBtn.style.display = 'none';
      const upgradeHeader = document.getElementById('upgradeHeader');
      if (upgradeHeader) upgradeHeader.innerHTML = '✅ Your context is secure';
      const upgradeDesc = document.querySelector('#freeUpgradeSection .settings-desc');
      if (upgradeDesc) upgradeDesc.textContent = 'Every conversation kept, every device synced, nothing capped.';
    } else {
      tierBadge.textContent = 'Free';
      tierBadge.classList.remove('premium');
      upgradeBtn.style.display = 'inline-block';
      const goPremiumBtnShow = document.getElementById('settingsSubscribeBtn');
      if (goPremiumBtnShow) goPremiumBtnShow.style.display = 'inline-block';
      const upgradeHeaderFree = document.getElementById('upgradeHeader');
      if (upgradeHeaderFree) upgradeHeaderFree.innerHTML = '🚀 Never lose a thread';
      const upgradeDescFree = document.querySelector('#freeUpgradeSection .settings-desc');
      if (upgradeDescFree) upgradeDescFree.textContent = 'Keep every conversation across every device — with nothing capped.';
    }
  }

  async resetExtensionData() {
    if (!confirm('Are you sure you want to reset all extension data? This will clear your license key and usage history.')) {
      return;
    }

    try {
      await chrome.storage.sync.clear();
      await chrome.storage.local.clear();
      
      this.userTier = 'free';
      this.isPayg = false;
      this.usageStats = { exportsToday: 0, importsToday: 0, compressToday: 0 };
      
      // Reset UI
      document.getElementById('licenseKeyInput').value = '';
      document.getElementById('licenseStatus').style.display = 'none';
      this.updateTierDisplay();
      this.updateTierBadge();
      
      this.trackEvent('extension_data_reset');
      alert('Extension data has been reset.');
      
    } catch (error) {
      console.error('[LISA] Reset failed:', error);
      alert('Failed to reset data. Please try again.');
    }
  }

  // ============================================
  // SNAPSHOTS METHODS
  // ============================================

  async loadSnapshots() {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getSnapshots' });
      if (response.success) {
        this._allSnapshots = response.snapshots || [];
        this._libFilter = this._libFilter || 'all';
        this.applyLibFilter();
      }
    } catch (error) {
      console.error('[LISA] Failed to load snapshots:', error);
    }
  }
  applyLibFilter() {
    const snaps = this._allSnapshots || [];
    if (this._libFilter === 'compressed') {
      this.renderSnapshots(snaps.filter(s => s.format === 'ai-compressed'));
    } else {
      // Saves tab: all saves except AI compressed
      this.renderSnapshots(snaps.filter(s => s.format !== 'ai-compressed'));
    }
  }

  renderSnapshots(snapshots) {
    const container = document.getElementById('snapshotsList');
    
    if (!snapshots || snapshots.length === 0) {
      container.innerHTML = '<p class="empty-state">No snapshots yet. Close an AI chat tab to auto-save.</p>';
      return;
    }

    container.innerHTML = snapshots.map(snap => {
      const eId = this.escapeHtml(snap.id);
      const eRootId = this.escapeHtml(snap.rootId || snap.id);
      const ePlatform = this.escapeHtml(snap.platform || '');
      const eVersion = this.escapeHtml(String(snap.version || 1));
      const eTitle = this.escapeHtml(snap.title === snap.platform || !snap.title ? 'Untitled Conversation' : snap.title);
      const formatLabel = snap.format === 'lisa-v' ? ' \u2022 \ud83d\udcdd LISA-V' : snap.format === 'markdown' ? ' \u2022 \ud83d\udccb MD' : snap.format === 'ai-compressed' ? ' \u2022 \ud83e\udd16 AI' : snap.format === 'compressed' ? ' \u2022 \ud83d\udddc\ufe0f Comp' : snap.source === 'floating-button' || snap.format === 'raw' ? ' \u2022 \ud83d\udcc4 Raw' : '';
      const phoenixLabel = snap.phoenix ? ' \u2022 \ud83d\udd25 Gen ' + this.escapeHtml(String(snap.phoenix.generation)) : '';
      return `
      <div class="snapshot-item" data-id="${eId}">
          <input type="checkbox" class="snapshot-checkbox" data-id="${eId}" title="Select for injection">
        <div class="snapshot-info">
          <div class="snapshot-title" data-lisa-no-translate>${eTitle}</div>
          <div class="snapshot-meta">${ePlatform} \u2022 ${this.formatTimeAgo(snap.savedAt)} \u2022 v${eVersion}${phoenixLabel}${formatLabel}</div>
        </div>
        <div class="snapshot-actions">
          <button class="snapshot-btn history" data-root-id="${eRootId}" title="Version History">\ud83d\udd52</button>
          
          <button class="snapshot-btn download" data-id="${eId}" title="${this._downloadTitle(snap)}">\ud83d\udcbe</button>
            <button class="snapshot-btn inject" data-id="${eId}" title="Inject context to active AI tab">\ud83d\udcce</button>
          <button class="snapshot-btn send" data-id="${eId}" title="Send to App">\ud83d\udce4</button>
          <button class="snapshot-btn shield" data-id="${eId}" title="Check with Inference Shield: see what it reveals before you share it">\ud83d\udee1\ufe0f</button>
          <button class="snapshot-btn delete" data-id="${eId}" title="Delete">\ud83d\uddd1\ufe0f</button>
        </div>
      </div>
    `;
    }).join('');

    // Add event listeners
    container.querySelectorAll('.snapshot-btn.history').forEach(btn => {
      btn.addEventListener('click', (e) => this.showVersionHistory(e.target.dataset.rootId));
    });

    container.querySelectorAll('.snapshot-btn.download').forEach(btn => {
      btn.addEventListener('click', (e) => this.downloadSnapshot(e.target.dataset.id));
    });

    container.querySelectorAll('.snapshot-btn.inject').forEach(btn => {
      btn.addEventListener('click', (e) => this.injectSnapshotAsMarkdown(e.target.dataset.id));
    });

    container.querySelectorAll('.snapshot-btn.send').forEach(btn => {
      btn.addEventListener('click', (e) => this.sendSnapshotToApp(e.target.dataset.id));
    });

    container.querySelectorAll('.snapshot-btn.shield').forEach(btn => {
      btn.addEventListener('click', (e) => this.checkSnapshotWithShield(e.currentTarget.dataset.id));
    });

    container.querySelectorAll('.snapshot-btn.delete').forEach(btn => {
      btn.addEventListener('click', (e) => this.deleteSnapshot(e.target.dataset.id));
    });


    // Checkbox multi-select logic for inject
    const bar = document.getElementById('injectSelectedBar');
    const countLabel = document.getElementById('injectSelectedCount');
    const injectBtn = document.getElementById('injectSelectedBtn');

    const updateInjectBar = () => {
      const checked = container.querySelectorAll('.snapshot-checkbox:checked');
      if (checked.length > 0) {
        bar.classList.add('visible');
        countLabel.textContent = checked.length + ' selected';
      } else {
        bar.classList.remove('visible');
      }
    };

    container.querySelectorAll('.snapshot-checkbox').forEach(cb => {
      cb.addEventListener('change', updateInjectBar);
    });

    injectBtn.addEventListener('click', () => this.injectSelectedSnapshots());
  }

  async injectSelectedSnapshots() {
    const checked = document.querySelectorAll('.snapshot-checkbox:checked');
    if (checked.length === 0) return;

    try {
      const ids = [...checked].map(cb => cb.dataset.id);
      // Fetch full snapshots — getSnapshots returns lightweight objects
      // without raw.content, so buildMarkdownExport would get empty data.
      const snapshots = [];
      for (const id of ids) {
        const resp = await chrome.runtime.sendMessage({ action: 'getFullSnapshot', id });
        if (resp?.snapshot) snapshots.push(resp.snapshot);
      }

      if (snapshots.length === 0) {
        alert('No matching snapshots found');
        return;
      }

      // Pre-fetch each snapshot's checkpoint history (keyed by conversation
      // id derived from its stored url) before the synchronous map() below —
      // chrome.storage.local access is async, and a plain .map() callback
      // can't await.
      const checkpointHistoryBySnapId = new Map();
      for (const snap of snapshots) {
        const convId = snap.url ? getConversationIdFromUrl(snap.url)?.id : null;
        checkpointHistoryBySnapId.set(snap.id, await this._getCheckpointHistory(convId));
      }

      // Convert all selected to inject-ready JSON and combine
      // AI receivers prefer structured JSON over prose markdown (validated Sep 22 2026).
      // buildMarkdownExport kept for human-readable downloads; inject uses JSON.
      const markdownFiles = snapshots.map(snap => {
        let content;
        if (snap.rebirthHandoff || snap.raw?.rebirthHandoff) {
          content = snap.rebirthHandoff || snap.raw.rebirthHandoff;
        } else if (snap.format === 'compressed' || snap.format === 'ai-compressed' || snap.raw?.content?.semanticTokens || snap.raw?.semanticTokens || snap.content?.semanticTokens || snap.semanticTokens) {
          // Compressed snapshot: inject as structured JSON (AI-preferred format)
          const compressed = (snap.format === 'compressed' || snap.format === 'ai-compressed') ? (snap.capture?.content || snap.capture || snap) : (snap.raw?.content || snap.raw || snap.content || snap);
          const rawMsgs = snap.capture?.messages || [];
          const lean = buildLeanExport(compressed, rawMsgs, { checkpointHistory: checkpointHistoryBySnapId.get(snap.id) });
          content = JSON.stringify(lean, null, 2);
        } else if (snap.derived?.markdown) {
          content = snap.derived.markdown;
        } else {
          content = this.wrapRawContentAsMarkdown(snap, checkpointHistoryBySnapId.get(snap.id)) || this.convertSnapshotToMarkdown(snap);
        }
        const isJson = typeof content === 'string' && content.trimStart().startsWith('{');
        const ext = isJson ? '.json' : '.md';
        const title = lisaSafeTitle(snap.title || 'handoff');
        return { filename: title + '-lisa-' + (snap.platform || 'unknown') + ext, content, mimeType: isJson ? 'application/json' : 'text/markdown' };
      });

      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) {
        alert('No active tab found');
        return;
      }

      const result = await chrome.tabs.sendMessage(tab.id, {
        action: 'injectFileAttachment',
        files: markdownFiles
      });

      if (result && result.success) {
        this.updatePlatformStatus('📎 Context transferred — ' + markdownFiles.length + ' handoff(s) carried forward', true);
        this.trackEvent('snapshot_multi_injected_json', { count: markdownFiles.length });
        // Uncheck all
        checked.forEach(cb => { cb.checked = false; });
        document.getElementById('injectSelectedBar').classList.remove('visible');
      } else {
        alert(result?.error || 'Injection failed — platform may not support file attachments');
      }
    } catch (error) {
      console.error('[LISA] Failed to inject selected snapshots:', error);
      alert('Could not inject — make sure you are on a supported AI platform');
    }
  }
  // The library's 💾 says which file it saves (the same choice downloadSnapshot makes).
  _downloadTitle(snap) {
    const fmt = snap.format || '';
    if (fmt === 'lisa-v') return 'Download JSONL';
    if (fmt === 'markdown' || snap.rebirthHandoff) return 'Download Markdown';
    return 'Download JSON';
  }

  async downloadSnapshot(id) {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getFullSnapshot', id });
      const snapshot = response.snapshot;
      
      if (!snapshot) {
        alert('Snapshot not found');
        return;
      }

      // Create downloadable file
      // Download in declared format — not always markdown
      let fileContent, mimeType, extension;
      const fmt = snapshot.format || 'unknown';

      if (fmt === 'lisa-v') {
        // LISA-V: output raw JSONL
        const contentRaw = snapshot.capture?.content || snapshot.content || snapshot.raw?.content;
        // capture.content may be { blocks: [...], stats: {...} } or a plain array
        const contentData = contentRaw?.blocks || (Array.isArray(contentRaw) ? contentRaw : null);
        if (Array.isArray(contentData)) {
          fileContent = contentData.map(item => JSON.stringify(item)).join('\n');
        } else {
          fileContent = JSON.stringify(contentRaw, null, 2);
        }
        mimeType = 'application/jsonl';
        extension = 'jsonl';
      } else if (fmt === 'ai-compressed' || fmt === 'compressed') {
        // Reuse the same buildLeanExport() the Compress button uses — this
        // used to be a hand-duplicated copy of that logic that drifted out
        // of sync (missed the edge-verbatim fix entirely, for example).
        const raw = snapshot.capture?.content || snapshot.raw || snapshot;
        const rawMessages = snapshot.capture?.messages || raw.messages || [];
        const snapConvId = snapshot.url ? getConversationIdFromUrl(snapshot.url)?.id : null;
        const data = buildLeanExport(raw, rawMessages, { checkpointHistory: await this._getCheckpointHistory(snapConvId), starredKeys: await this._getStarredKeys(snapConvId) });
        data.format = fmt; // preserve the original label (ai-compressed vs compressed)
        data.url = raw.metadata?.originalUrl || raw.metadata?.url || '';
        data.exportedAt = new Date().toISOString();
        fileContent = JSON.stringify(data, null, 2);
        mimeType = 'application/json';
        extension = 'json';
      } else if (fmt === 'markdown' || snapshot.derived?.markdown) {
        // Schema v2 markdown or explicit markdown format
        fileContent = snapshot.derived?.markdown || snapshot.rebirthHandoff || snapshot.raw?.rebirthHandoff;
        if (!fileContent) {
          // Fallback: generate from messages
          fileContent = this.convertSnapshotToMarkdown(snapshot);
        }
        mimeType = 'text/markdown';
        extension = 'md';
      } else if (snapshot.rebirthHandoff || snapshot.raw?.rebirthHandoff) {
        // Rebirth: output markdown handoff
        fileContent = snapshot.rebirthHandoff || snapshot.raw.rebirthHandoff;
        mimeType = 'text/markdown';
        extension = 'md';
      } else {
        // Fallback: JSON
        const data = snapshot.raw || snapshot;
        fileContent = JSON.stringify(data, null, 2);
        mimeType = 'application/json';
        extension = 'json';
      }

      const blob = new Blob([fileContent], { type: mimeType });
      const url = URL.createObjectURL(blob);
      
      const a = document.createElement('a');
      a.href = url;
      const snapshotTitle = lisaSafeTitle(snapshot.title || '');
      a.download = snapshotTitle ? `${snapshotTitle}-lisa-${snapshot.platform}-${snapshot.id}.${extension}` : `lisa-${snapshot.platform}-${snapshot.id}.${extension}`;
      a.click();
      
      URL.revokeObjectURL(url);
      this.trackEvent('snapshot_downloaded', { platform: snapshot.platform });
    } catch (error) {
      console.error('[LISA] Failed to download snapshot:', error);
      alert('Failed to download');
    }
  }
  

  // ── LISA .md Handoff Converter ──────────────────────────────────
  convertSnapshotToMarkdown(snapshot) {
    let blocks = [];
    let isLisaV = snapshot.format === 'lisa-v';

    // Parse blocks from content — handle both LISA-V and raw/compressed formats
    const contentRaw = snapshot.capture?.content || snapshot.content || snapshot.raw?.content;
    // capture.content may be { blocks: [...], stats: {...} } or a plain array
    const contentData = contentRaw?.blocks || (Array.isArray(contentRaw) ? contentRaw : null);
    const messagesData = (snapshot.capture?.messages && snapshot.capture.messages.length > 0 ? snapshot.capture.messages : null)
      || (snapshot.messages && snapshot.messages.length > 0 ? snapshot.messages : null)
      || (snapshot.raw?.messages && snapshot.raw.messages.length > 0 ? snapshot.raw.messages : null)
      || snapshot.derived?.semanticTokens || snapshot.raw?.semanticTokens
      || snapshot.raw?.compressed;

    if (contentData) {
      if (Array.isArray(contentData)) {
        blocks = contentData.map(item => typeof item === 'string' ? JSON.parse(item) : item);
      } else if (typeof contentData === 'string') {
        blocks = contentData.split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
      }
    } else if (messagesData && Array.isArray(messagesData)) {
      // Raw/compressed format — convert messages to LISA-V-style blocks
      isLisaV = false;
      blocks = messagesData.filter(m => !String(m.summary || m.content || m.v || m.text || '').includes('LISA-V verbatim export. Block types:')).map(m => ({
        t: (m.role === 'user') ? 'u' : 'a_text',
        role: m.role || 'assistant',
        v: m.content || m.v || m.text || m.summary || ''
      }));
    }

    if (blocks.length === 0) return '# LISA Semantic Handoff\n\nNo content available.';

    // Extract structural blocks
    const metaBlock = blocks.find(b => b.t === 'meta') || {};
    const anchorBlock = blocks.find(b => b.t === 'anchor') || {};
    const manifestBlock = blocks.find(b => b.t === 'manifest') || {};
    const nextBlocks = blocks.filter(b => b.t === 'next');

    const platform = metaBlock.platform || snapshot.platform || 'unknown';
    const timestamp = metaBlock.timestamp || snapshot.savedAt || new Date().toISOString();
    const version = (chrome.runtime?.getManifest?.().version) || metaBlock.ver || '1.0';
    const blockCount = manifestBlock.blockCount || blocks.length;
    const merkleRoot = manifestBlock.merkleRoot || snapshot.hash || 'N/A';
    const hash = merkleRoot !== 'N/A' && merkleRoot.length > 12 ? merkleRoot.substring(0, 12) + '...' : merkleRoot;

    // Compute reconstruction fingerprint from actual block content
    const anchorData = anchorBlock.v || snapshot.anchor || {};
    // Count entities from block tokens, anchor, or text extraction
    const entitySet = new Set();
    blocks.forEach(b => {
      if (b.tokens?.entities) b.tokens.entities.forEach(e => (e.values || []).forEach(v => entitySet.add(v)));
    });
    if (entitySet.size === 0) {
      // Fallback: extract entities from anchor or scan block text for capitalized terms
      (anchorData.key_entities || []).forEach(e => entitySet.add(e));
    }
    if (entitySet.size === 0) {
      // Last resort: scan conversation text for proper nouns / technical terms
      const allText = blocks.filter(b => b.v || b.content).map(b => b.v || b.content || '').join(' ');
      const techTerms = allText.match(/\b[A-Z][a-zA-Z0-9]+(?:[A-Z][a-z]+)+\b/g) || [];
      const acronyms = allText.match(/\b[A-Z]{3,}\b/g) || [];
      [...new Set([...techTerms, ...acronyms])].slice(0, 20).forEach(e => entitySet.add(e));
    }
    const entityCount = entitySet.size;
    // Count open items from next blocks or scan for question marks / action language
    let openCount = nextBlocks.filter(b => !b.resolved).length || (anchorData.open_tasks || []).length;
    if (openCount === 0) {
      const lastBlocks = blocks.filter(b => (b.t === 'u' || b.role === 'user')).slice(-5);
      lastBlocks.forEach(b => {
        const text = b.v || b.content || '';
        if (text.includes('?') && text.length > 15) openCount++;
      });
    }
    // Count decisions (resolved items + blocks containing decision language)
    const resolvedCount = nextBlocks.filter(b => b.resolved).length;
    let decisionCount = resolvedCount;
    if (decisionCount === 0) {
      // Scan conversation for decision language
      const decisionPatterns = /\b(decided|decision|agreed|chose|confirmed|resolved|settled|committed|established|concluded)\b/gi;
      blocks.forEach(b => {
        if (b.v && decisionPatterns.test(b.v)) decisionCount++;
        decisionPatterns.lastIndex = 0;
      });
    }

    // ── Header — format-appropriate ──
    const isRaw = snapshot.format === 'raw' || snapshot.source === 'floating-button' || snapshot.source === 'floating-button-lisav' || (!snapshot.format && !snapshot.source?.includes('compressed'));
    let md;
    if (isRaw) {
      // Raw capture: clean human-readable markdown
      md = '# ' + (snapshot.title || 'Conversation') + '\n';
      md += '> ' + platform + ' | ' + new Date(timestamp).toISOString() + ' | ' + blockCount + ' messages\n';
      md += '> Captured by LISA v' + version + '\n\n';
      md += '---\n\n';
    } else {
      // Compressed/AI: structured header for AI consumption
      md = '# LISA Context Handoff\n';
      md += '> LISA v' + version + ' | Source: ' + platform + ' | Captured: ' + new Date(timestamp).toISOString() + '\n';
      const originalLabel = snapshot.format === 'compressed' ? 'Semantic Compressed' : (snapshot.format === 'ai-compressed' ? 'AI Compressed' : 'LISA-V JSONL');
      md += '> Blocks: ' + blockCount + ' | Format: ' + originalLabel + '\n\n';
      md += 'This file contains a verified conversation capture optimized for AI consumption.\n';
      md += 'Use this as context for continuation or any action the user requests.\n\n';
      md += '---\n\n';
    }
    // ── Layer 2: Conversation Content ──
    md += '## Conversation Content\n\n';

    for (const block of blocks) {
      if (block.t === 'u') {
        md += '### User\n' + (block.v || '') + '\n\n';
      } else if (block.t === 'a_text') {
        md += '### Assistant\n' + (block.v || '') + '\n\n';
      } else if (block.t === 'code') {
        const lang = block.lang || '';
        md += '```' + lang + '\n' + (block.v || '') + '\n```\n\n';
      } else if (block.t === 'checkpoint') {
        const cpData = typeof block.v === 'object' ? block.v : {};
        md += '> **[Checkpoint ' + ((block.checkpoint_index || 0) + 1) + ']** ';
        md += 'Concepts: ' + (cpData.segment_concepts || []).join(', ') + ' | ';
        md += (cpData.note || '') + '\n\n';
      } else if (block.t === 'next' && block.action) {
        const status = block.resolved ? '✅' : '🔲';
        md += '- ' + status + ' ' + block.action + '\n';
      }
    }

    md += '\n---\n\n';

    md += '## Integrity\n';
    md += '> LISA v' + version + ' | Hash: ' + hash + ' | Blocks: ' + blockCount + '\n';
    md += '> Decisions: ' + decisionCount + ' | Entities: ' + entityCount + ' | Open items: ' + openCount + '\n\n';
    md += '---\n';
    md += '*LISA v' + version + ' \u2022 SAT-CHAIN LLC*\n';

    return md;
  }


  // ── Inject snapshot as .md file attachment into active chat ──
  async injectSnapshotAsMarkdown(id) {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getFullSnapshot', id });
      const snapshot = response.snapshot;

      if (!snapshot) {
        alert('Snapshot not found');
        return;
      }

      const snapConvId = snapshot.url ? getConversationIdFromUrl(snapshot.url)?.id : null;
      const snapCheckpointHistory = await this._getCheckpointHistory(snapConvId);

      // Inject as structured JSON — AI receivers prefer it over prose markdown
      // (validated Sep 22 2026). buildMarkdownExport kept for human-readable downloads.
      let injectContent;
      if (snapshot.rebirthHandoff || snapshot.raw?.rebirthHandoff) {
        // Rebirth: use the handoff markdown directly
        injectContent = snapshot.rebirthHandoff || snapshot.raw.rebirthHandoff;
      } else if (snapshot.format === 'compressed' || snapshot.format === 'ai-compressed' || snapshot.raw?.content?.semanticTokens || snapshot.raw?.semanticTokens || snapshot.content?.semanticTokens || snapshot.semanticTokens) {
        // Compressed snapshot: inject as structured JSON (AI-preferred format)
        const compressed = (snapshot.format === 'compressed' || snapshot.format === 'ai-compressed') ? (snapshot.capture?.content || snapshot.capture || snapshot) : (snapshot.raw?.content || snapshot.raw || snapshot.content || snapshot);
        const rawMsgs = snapshot.capture?.messages || [];
        const lean = buildLeanExport(compressed, rawMsgs, { checkpointHistory: snapCheckpointHistory });
        injectContent = JSON.stringify(lean, null, 2);
      } else if (snapshot.derived?.markdown) {
        // Schema v2: use derived markdown directly (legacy non-compressed)
        injectContent = snapshot.derived.markdown;
      } else {
        // All other formats: wrap with structured header for AI consumption
        injectContent = this.wrapRawContentAsMarkdown(snapshot, snapCheckpointHistory) || this.convertSnapshotToMarkdown(snapshot);
      }
      const snapshotTitle = lisaSafeTitle(snapshot.title || 'handoff');
      // Platforms dedupe attachments by filename within a conversation: a
      // repeated name silently re-attaches the first file. Two snapshots of
      // one conversation share title and platform, and a null format used to
      // fall back to 'lisa-v', so a rebirth could collide with a LISA-V
      // export. Label the real kind and add a short unique suffix.
      const kind = snapshot.format
        || 'snapshot';
      const stamp = String(snapshot.savedAt || Date.now()).replace(/\D/g, '').slice(-6);
      const filename = snapshotTitle + '-lisa-' + (snapshot.platform || 'unknown') + '-' + kind + '-' + stamp + (injectContent.trimStart().startsWith('{') ? '.json' : '.md');

      // Send to content script on active tab
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) {
        alert('No active tab found');
        return;
      }

      const result = await chrome.tabs.sendMessage(tab.id, {
        action: 'injectFileAttachment',
        filename: filename,
        content: injectContent,
        mimeType: injectContent.trimStart().startsWith('{') ? 'application/json' : 'text/markdown'
      });

      if (result && result.success) {
        // Compute value metrics from snapshot
        const msgs = snapshot.derived?.lisaTokens || snapshot.messages || snapshot.raw?.messages || snapshot.raw?.semanticTokens || [];
        const msgCount = snapshot.messageCount || msgs.length || 0;
        let entities = 0, concepts = 0;
        for (const m of msgs) {
          const t = m.tokens || {};
          entities += (t.entities || []).reduce((sum, e) => sum + (e.values || []).length, 0);
          concepts += (t.concepts || []).length;
        }
        const badge = entities > 0 || concepts > 0
          ? '📎 Context transferred — ' + msgCount + ' messages, ' + entities + ' entities resolved, ' + concepts + ' concepts preserved'
          : '📎 Context transferred — ' + msgCount + ' messages carried forward';
        this.updatePlatformStatus(badge, true);
        this.trackEvent('snapshot_injected_json', { platform: snapshot.platform });
      } else {
        alert(result?.error || 'Injection failed — platform may not support file attachments');
      }
    } catch (error) {
      console.error('[LISA] Failed to inject snapshot:', error);
      alert('Could not inject — make sure you are on a supported AI platform');
    }
  }


  // checkpointHistory: pre-fetched by the caller (this stays synchronous —
  // chrome.storage.local access doesn't belong inside a method also called
  // from a plain, synchronous .map() callback in injectSelectedSnapshots).
  wrapRawContentAsMarkdown(snapshot, checkpointHistory) {
    const version = (chrome.runtime?.getManifest?.().version) || '1.0';
    const platform = snapshot.platform || 'unknown';
    const timestamp = snapshot.savedAt || new Date().toISOString();
    const format = snapshot.format || 'lisa-v';
    const title = snapshot.title || 'Untitled';
    const msgCount = snapshot.messageCount || readSnapshot(snapshot).count;

    // Get the raw structured content
    let rawContent = '';
    const contentRaw = snapshot.capture?.content || snapshot.content || snapshot.raw?.content;
    // capture.content may be { blocks: [...], stats: {...} } or a plain array
    const contentData = contentRaw?.blocks || (Array.isArray(contentRaw) ? contentRaw : contentRaw);

    if (contentData) {
      if (Array.isArray(contentData)) {
        // LISA-V blocks as array — emit as JSONL
        rawContent = contentData.map(item =>
          typeof item === 'string' ? item : JSON.stringify(item)
        ).join('\n');
      } else if (typeof contentData === 'string') {
        rawContent = contentData;
      } else if (typeof contentData === 'object') {
        // Reuse buildLeanExport() — this used to be a hand-duplicated copy
        // that had drifted out of sync (missing both the edge-verbatim fix
        // and the compression gate entirely).
        const lean = buildLeanExport(contentData, snapshot.capture?.messages || contentData.messages || [], { checkpointHistory });
        lean.format = format;
        rawContent = JSON.stringify(lean, null, 2);
      }
    } else if (snapshot.raw) {
      const lean = buildLeanExport(snapshot.raw, snapshot.capture?.messages || snapshot.raw.messages || [], { checkpointHistory });
      lean.format = format;
      rawContent = JSON.stringify(lean, null, 2);
    }

    if (!rawContent) return null;

    const formatLabel = format === 'lisa-v' ? 'LISA-V JSONL'
      : format === 'ai-compressed' ? 'LISA AI-Compressed JSON'
      : format === 'compressed' ? 'LISA Compressed JSON'
      : format === 'markdown' ? 'Markdown'
      : 'JSON';

    let md = '# LISA Context Injection \u2014 Machine-Readable Format\n\n';
    md += '> **This file contains structured conversation data captured by LISA.**\n';
    md += '> It is optimized for AI consumption, not human reading.\n';
    md += '> Parse the data below to reconstruct full conversation context.\n\n';
    md += '| Field | Value |\n';
    md += '|-------|-------|\n';
    md += '| Source | ' + platform + ' |\n';
    md += '| Title | ' + title + ' |\n';
    md += '| ' + (format === 'lisa-v' ? 'Blocks' : 'Messages') + ' | ' + msgCount + ' |\n';
    md += '| Format | ' + formatLabel + ' |\n';
    md += '| Captured | ' + new Date(timestamp).toISOString() + ' |\n';
    md += '| LISA | v' + version + ' |\n\n';
    md += '---\n\n';
    md += '## Structured Data\n\n';
    md += '```json\n';
    md += rawContent + '\n';
    md += '```\n\n';
    md += '---\n';
    md += '*LISA v' + version + ' \u2022 SAT-CHAIN LLC \u2022 Machine-Readable Context Injection*\n';
    return md;
  }

  async sendSnapshotToApp(id) {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getFullSnapshot', id });
      const snapshot = response.snapshot;
      
      if (!snapshot) {
        alert('Snapshot not found');
        return;
      }

      // Get license key
      const storage = await chrome.storage.sync.get(['licenseKey']);
      if (!storage.licenseKey) {
        alert('Please add your license key in Settings first');
        return;
      }

      // Send to App API
      const appUrl = LISA_API_ORIGIN;
      const apiResponse = await fetch(`${appUrl}/api/snapshots`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          license_key: storage.licenseKey,
          snapshot: snapshot.raw || snapshot
        })
      });

      const result = await apiResponse.json();

      if (result.success) {
        alert('✅ Sent to App! You now have ' + result.totalSnapshots + ' snapshots in your library.');
        this.trackEvent('snapshot_sent_to_app', { platform: snapshot.platform });
      } else {
        alert('❌ Failed: ' + (result.error || 'Unknown error'));
      }
    } catch (error) {
      console.error('[LISA] Failed to send snapshot:', error);
      alert('Failed to send to App: ' + error.message);
    }
  }

  // Open a library item in Inference Shield as readable text. Free: Shield
  // charges only when the user presses Run there.
  async checkSnapshotWithShield(id) {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getFullSnapshot', id });
      const snapshot = response && response.snapshot;
      if (!snapshot) {
        alert('Snapshot not found');
        return;
      }
      const text = snapshot.derived?.markdown || this.convertSnapshotToMarkdown(snapshot);
      const result = await chrome.runtime.sendMessage({
        action: 'openInferenceShield',
        text,
        source: `Library: ${snapshot.title || snapshot.platform || 'snapshot'}`.slice(0, 80)
      });
      if (!result || !result.ok) alert("Couldn't open Inference Shield");
    } catch (error) {
      console.error('[LISA] Inference Shield hand-off failed:', error);
      alert("Couldn't open Inference Shield: " + error.message);
    }
  }

  async deleteSnapshot(id) {
    if (!confirm('Delete this snapshot?')) return;
    
    try {
      await chrome.runtime.sendMessage({ action: 'deleteSnapshot', id });
      this.loadSnapshots(); // Refresh list
      this.trackEvent('snapshot_deleted');
    } catch (error) {
      console.error('[LISA] Failed to delete snapshot:', error);
    }
  }

  // Phase 6: Show version history for a conversation
  async showVersionHistory(rootId) {
    try {
      const response = await chrome.runtime.sendMessage({ 
        action: 'getVersionHistory', 
        rootId: rootId 
      });
      
      if (response.success && response.history.length > 0) {
        const historyHtml = response.history.map(v => `
          <div class="history-item">
            <span>v${v.version || 1} - ${this.formatTimeAgo(v.savedAt)}</span>
            <span class="hash">${v.hash ? v.hash.slice(0, 8) : 'N/A'}</span>
          </div>
        `).join('');
        
        alert(`Version History (${response.history.length} versions):\n\n` + 
          response.history.map(v => `v${v.version || 1} - ${new Date(v.savedAt).toLocaleString()}`).join('\n'));
      } else {
        alert('No version history found (this is v1)');
      }
    } catch (error) {
      console.error('[LISA] Failed to get version history:', error);
      alert('Failed to load history');
    }
  }


  formatTimeAgo(dateString) {
    const date = new Date(dateString);
    const now = new Date();
    const seconds = Math.floor((now - date) / 1000);
    
    if (seconds < 60) return 'Just now';
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    return `${Math.floor(seconds / 86400)}d ago`;
  }

  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
  
  showFeedbackPanel() {
    document.getElementById('feedbackPanel').style.display = 'flex';
  }

  hideFeedbackPanel() {
    document.getElementById('feedbackPanel').style.display = 'none';
    const msg = document.getElementById('feedbackMsg');
    if (msg) { msg.style.display = 'none'; msg.textContent = ''; }
  }

  async submitFeedback() {
    const subject = document.getElementById('feedbackSubject').value;
    const message = document.getElementById('feedbackMessage').value.trim();
    const email = document.getElementById('feedbackEmail').value.trim();
    const msg = document.getElementById('feedbackMsg');
    const btn = document.getElementById('feedbackSend');

    if (!message) {
      msg.style.display = 'block';
      msg.style.color = '#e05555';
      msg.textContent = 'Please enter a message before sending.';
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Sending...';
    msg.style.display = 'none';

    try {
      const version = chrome.runtime.getManifest().version;
      const response = await fetch(`${LISA_API_ORIGIN}/api/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject, message, email, version })
      });
      const data = await response.json();

      if (data.success) {
        msg.style.display = 'block';
        msg.style.color = '#4caf50';
        msg.textContent = '✓ Feedback sent — thank you!';
        document.getElementById('feedbackMessage').value = '';
        document.getElementById('feedbackEmail').value = '';
        setTimeout(() => this.hideFeedbackPanel(), 2000);
      } else {
        throw new Error(data.error || 'Unknown error');
      }
    } catch (e) {
      msg.style.display = 'block';
      msg.style.color = '#e05555';
      msg.textContent = `Failed to send: ${e.message}`;
      btn.disabled = false;
      btn.textContent = 'Send Feedback';
    }
  }

  formatBytes(bytes) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
  }

  trackEvent(eventName, data = {}) {
    console.debug('[LISA] Event:', eventName, data);
    chrome.runtime.sendMessage({
      action: 'trackEvent',
      event: eventName,
      data: data
    }).catch(() => {
      // Ignore tracking errors
    });
  }
}

// Initialize popup when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
  try {
    const v = document.getElementById('lisaVersionLabel');
    if (v) v.textContent = 'v' + chrome.runtime.getManifest().version;
  } catch (e) { /* keep the label written in popup.html */ }
  new LISAPopup();
});
