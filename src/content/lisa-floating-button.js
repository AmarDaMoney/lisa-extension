// LISA Floating Save Button
// Shared across all AI platform parsers (Premium Feature)

// Same addresses as src/stripe/stripe-config.js (content scripts can't load it).
const LISA_FAB_API_ORIGIN = 'https://api.sat-chain.com';
const LISA_CWS_REVIEWS_URL = 'https://chromewebstore.google.com/detail/lisa-core-ai-memory-libra/dmgnookddagimdcggdlbjmaobmoofhbj/reviews';
const LISA_RATING_AFTER = 5;                       // successful saves / Handoffs before the rating card
const LISA_RATING_WAIT_MS = 3 * 24 * 3600 * 1000;  // and at least 3 days after the first one
const LISA_FAB_APP_ORIGIN = 'https://nexus.sat-chain.com';

// Advanced options, for this page only: they reset to the defaults on reload, so
// nobody saves a partial export days later by surprise. `include` filters what
// Markdown, LISA-V and Inference Shield export; Handoff always sends both sides
// (a one-sided handoff gives the new AI a broken context) and only takes
// `handoffFormat`.
const LISA_FAB_OPTION_DEFAULTS = { include: 'all', handoffFormat: 'lisa' };
const LISA_FAB_INCLUDE_LABELS = { all: 'Whole conversation', user: 'My messages only', assistant: 'AI replies only' };

class LISAFloatingButton {
  constructor() {
    this.button = null;
    this.isPremium = false;
    this.init();
    // Toggle from the popup — registered once here: init() re-runs on every
    // tier/settings change, and a listener added there stacked up, so one
    // toggle ran several times (hide, then show again) and could save
    // hideFloatingButton the wrong way round.
    try {
      chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (request.action === 'lisaPageAction') {
          this._runPageAction(request).then(sendResponse, (e) => sendResponse({ error: String(e && e.message || e) }));
          return true;
        }
        if (request.action !== 'toggleFloatingButton') return false;
        if (this.button) {
          this.removeButton();
          chrome.storage.sync.set({ hideFloatingButton: true });
        } else {
          this.createButton();
          chrome.storage.sync.set({ hideFloatingButton: false });
        }
        sendResponse({ success: true, visible: !!this.button });
        return false;
      });
    } catch (_) { /* extension context gone */ }
    // Listen for storage changes to re-init after popup sets premium
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "sync" && (changes.userTier || changes.askOnChatSwitch)) {
        this.init();
      }
    });
  }

  async init() {
    try {
      const result = await chrome.storage.sync.get(['userTier', 'hideFloatingButton']);
      this.isPremium = result.userTier === 'premium';
      
      // Show by default unless user explicitly hid it
      if (!result.hideFloatingButton) {
        this.createButton();
      }
      this.setupInlineStars();

    } catch (error) {
      console.debug('[LISA] Could not check premium status');
    }
  }
  
  // Google access token via the service worker: content scripts don't get
  // chrome.identity. Null if the user hasn't signed in with Google in the
  // popup (never prompts) or the extension is reloading.
  async _getGoogleToken() {
    try {
      const resp = await chrome.runtime.sendMessage({ action: 'getGoogleAuthToken' });
      return (resp && resp.token) || null;
    } catch (_) {
      return null;
    }
  }

  async checkFloatingLimit(type) {
    // Local work (Markdown, LISA-V, Handoff) is free and unlimited (2026-10-25);
    // credits pay only for AI features, charged by the backend.
    return { allowed: true };
  }

  async incrementFloatingLimit(type) {
    return undefined; // nothing is counted any more (see checkFloatingLimit)
  }
  createButton() {
    if (document.getElementById('lisa-floating-btn')) return;

    const button = document.createElement('div');
    button.id = 'lisa-floating-btn';
    button.innerHTML = `
      <button class="lisa-fab" title="Export to LISA">
        <span class="lisa-acm-dot" title="Context health"></span>
        <span class="lisa-fab-icon">💾</span>
        <span class="lisa-fab-text">Export to LISA</span>
      </button>
    `;

    const styles = document.createElement('style');
    styles.textContent = `
      /* Compact (an icon; the label slides out on hover) and draggable: a full pill in the
         corner covered the chat's Send button (Amar, 2026-11-09). Starts above the input box;
         where the user drops it is remembered per site (lisaFabPos in chrome.storage.local). */
      #lisa-floating-btn {
        position: fixed;
        bottom: 112px;
        right: 20px;
        z-index: 99999;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .lisa-fab {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        height: 44px;
        min-width: 44px;
        padding: 0 13px;
        touch-action: none;
        user-select: none;
        background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%);
        color: white;
        border: none;
        border-radius: 50px;
        cursor: grab;
        font-size: 14px;
        font-weight: 600;
        box-shadow: 0 4px 12px rgba(37, 99, 235, 0.4);
        transition: all 0.2s ease;
      }
      .lisa-fab:hover {
        transform: translateY(-2px);
        box-shadow: 0 6px 20px rgba(37, 99, 235, 0.5);
      }
      .lisa-fab.dragging { cursor: grabbing; transform: none; }
      .lisa-fab-icon { font-size: 17px; line-height: 1; }
      .lisa-fab-text { font-size: 13px; max-width: 0; opacity: 0; overflow: hidden; white-space: nowrap;
        transition: max-width .2s ease, opacity .2s ease, margin .2s ease; }
      .lisa-fab:hover .lisa-fab-text, .lisa-fab:focus-visible .lisa-fab-text { max-width: 160px; opacity: 1; margin-left: 7px; }
      .lisa-fab.dragging .lisa-fab-text { max-width: 0; opacity: 0; margin-left: 0; }
      .lisa-acm-dot {
        display: none;
        position: absolute;
        top: 2px;
        right: 2px;
        box-shadow: 0 0 0 2px #1d4ed8;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #4ade80;
        flex-shrink: 0;
        transition: background 0.3s ease;
      }
      @keyframes lisa-acm-pulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.6; transform: scale(1.3); }
      }
      /* A compact bubble above the floating button: long messages wrap onto
         several lines instead of stretching across the page. */
      .lisa-toast {
        --lisa-toast-bg: #10b981;
        position: fixed;
        bottom: 92px;
        right: 24px;
        max-width: min(300px, calc(100vw - 48px));
        padding: 11px 15px;
        background: var(--lisa-toast-bg);
        color: white;
        border-radius: 12px;
        font: 500 13px/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        text-align: left;
        white-space: normal;
        overflow-wrap: anywhere;
        box-shadow: 0 6px 18px rgba(0,0,0,0.25);
        z-index: 100000;
        animation: lisa-slide-up 0.3s ease;
      }
      .lisa-toast::after {
        content: "";
        position: absolute;
        bottom: -6px;
        right: 34px;
        border: 6px solid transparent;
        border-bottom: 0;
        border-top-color: var(--lisa-toast-bg);
      }
      .lisa-toast.error { --lisa-toast-bg: #ef4444; }
      .lisa-toast.below::after { bottom: auto; top: -6px; border-top: 0; border-bottom: 6px solid var(--lisa-toast-bg); }
      .lisa-toast.left::after { right: auto; left: 16px; }
      .lisa-rate-card { position: fixed; z-index: 2147483647; width: 300px; max-width: calc(100vw - 24px); padding: 14px 16px;
        background: #1f1f23; border: 1px solid #3b82f6; border-radius: 12px; color: #e5e7eb; box-shadow: 0 8px 28px rgba(0,0,0,.45);
        font: 13px/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; animation: lisa-slide-up 0.3s ease; }
      .lisa-rate-card h4 { margin: 0 0 4px; font-size: 14px; color: #fff; }
      .lisa-rate-card p { margin: 0 0 10px; color: #9ca3af; }
      .lisa-rate-card .lisa-rate-row { display: flex; gap: 8px; flex-wrap: wrap; }
      .lisa-rate-card button { border: 1px solid #374151; background: #111827; color: #e5e7eb; border-radius: 8px;
        padding: 6px 10px; font: 600 12.5px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; cursor: pointer; }
      .lisa-rate-card button.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
      .lisa-rate-card button.quiet { border: none; background: none; color: #9ca3af; padding: 6px 4px; font-weight: 500; }
      .lisa-rate-card textarea { width: 100%; box-sizing: border-box; min-height: 80px; margin: 2px 0 8px; padding: 8px; resize: vertical;
        background: #111827; color: #e5e7eb; border: 1px solid #374151; border-radius: 8px;
        font: 13px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
      @keyframes lisa-slide-up {
        from { opacity: 0; transform: translateY(10px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .lisa-menu-item {
        padding: 8px 16px;
        color: #fafafa;
        font-size: 14px;
        cursor: pointer;
        transition: background 0.2s;
      }
      .lisa-menu-item:hover {
        background: #3b82f6;
      }
      .lisa-menu-item.lisa-menu-export {
        font-weight: 600;
        border-bottom: 1px solid #333;
        margin-bottom: 4px;
      }
      .lisa-scope-note {
        padding: 5px 16px;
        font-size: 11px;
        color: #fbbf24;
        border-bottom: 1px solid #333;
      }
      .lisa-panel-title {
        padding: 8px 16px;
        border-bottom: 1px solid #333;
        color: #9ca3af;
        font-size: 12px;
      }
      .lisa-opt-group { padding: 2px 16px 8px; }
      .lisa-opt {
        display: flex; align-items: center; gap: 8px;
        color: #e5e7eb; font-size: 13px; padding: 4px 0; cursor: pointer;
      }
      .lisa-opt input { accent-color: #3b82f6; margin: 0; }
      .lisa-opt-hint { color: #6b7280; font-size: 11px; padding: 0 16px 8px; }
      .lisa-pick-list { max-height: 320px; overflow-y: auto; border-top: 1px solid #333; border-bottom: 1px solid #333; }
      .lisa-pick-row {
        display: flex; gap: 8px; align-items: flex-start;
        padding: 6px 16px; color: #e5e7eb; font-size: 12px; cursor: pointer;
      }
      .lisa-pick-row:hover { background: #2a2a30; }
      .lisa-pick-row input { accent-color: #3b82f6; margin: 2px 0 0; flex: none; }
      .lisa-pick-row .lisa-pick-who { flex: none; width: 18px; }
      .lisa-pick-row .lisa-pick-text {
        overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
        flex: 1;
      }
      .lisa-pick-row .lisa-star {
        flex: none; background: none; border: none; cursor: pointer; padding: 0 2px;
        font-size: 15px; line-height: 1; color: #52525b;
      }
      .lisa-pick-row .lisa-star.on { color: #facc15; }
      .lisa-pick-row .lisa-star:hover { color: #fde68a; }
      .lisa-star-hint { color: #9ca3af; font-size: 11px; padding: 0 16px 6px; }
      .lisa-pick-bar { display: flex; gap: 6px; padding: 6px 16px; flex-wrap: wrap; align-items: center; }
      .lisa-pick-count { color: #9ca3af; font-size: 11px; margin-left: auto; }
      .lisa-chip-btn {
        background: #2a2a30; border: 1px solid #3f3f46; color: #e5e7eb;
        border-radius: 6px; font-size: 11px; padding: 3px 8px; cursor: pointer;
      }
      .lisa-chip-btn:hover { border-color: #3b82f6; }
      .lisa-pick-actions { display: flex; gap: 6px; padding: 8px 16px; }
      .lisa-pick-actions button {
        flex: 1; background: #3b82f6; border: none; color: #fff;
        border-radius: 6px; padding: 7px 6px; font-size: 12px; cursor: pointer;
      }
      .lisa-pick-actions button:disabled { opacity: 0.4; cursor: default; }
      .lisa-menu-section-label {
        padding: 6px 16px 2px;
        font-size: 10px;
        letter-spacing: 0.05em;
        color: #6b7280;
        text-transform: uppercase;
      }
      /* Protect and Advanced fold away until clicked */
      .lisa-menu-group { margin: 0; padding: 0; border: 0; }
      .lisa-menu-summary { list-style: none; cursor: pointer; user-select: none; padding-bottom: 6px; }
      .lisa-menu-summary::-webkit-details-marker { display: none; }
      .lisa-menu-summary::after { content: "▸"; float: right; font-size: 11px; transition: transform 0.15s; }
      .lisa-menu-group[open] > .lisa-menu-summary::after { transform: rotate(90deg); }
      .lisa-menu-summary:hover { color: #9ca3af; }
      @keyframes lisa-menu-unfold {
        from { opacity: 0; transform: scale(0.95) translateY(-6px); }
        to { opacity: 1; transform: scale(1) translateY(0); }
      }
      .lisa-switch-modal {
        position: fixed;
        inset: 0;
        background: rgba(0,0,0,0.5);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 100001;
        animation: lisa-fade-in 0.2s ease;
      }
        .lisa-upgrade-modal {
          position: fixed;
          inset: 0;
          background: rgba(0,0,0,0.5);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 100001;
          animation: lisa-fade-in 0.2s ease;
        }
      @keyframes lisa-fade-in {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      .lisa-modal-content {
        background: white;
        padding: 24px;
        border-radius: 12px;
        max-width: 360px;
        text-align: center;
        box-shadow: 0 20px 40px rgba(0,0,0,0.2);
      }
      .lisa-modal-title {
        font-size: 18px;
        font-weight: 600;
        margin-bottom: 8px;
        color: #1f2937;
      }
      .lisa-modal-text {
        font-size: 14px;
        color: #6b7280;
        margin-bottom: 16px;
      }
      .lisa-checkbox {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        font-size: 13px;
        color: #6b7280;
        margin-bottom: 16px;
        cursor: pointer;
      }
      .lisa-checkbox input {
        width: 16px;
        height: 16px;
        cursor: pointer;
      }
      .lisa-modal-buttons {
        display: flex;
        gap: 12px;
        justify-content: center;
      }
      .lisa-modal-btn {
        padding: 10px 20px;
        border-radius: 8px;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.2s;
      }
      .lisa-modal-btn.primary {
        background: #2563eb;
        color: white;
        border: none;
      }
      .lisa-modal-btn.primary:hover { background: #1d4ed8; }
      .lisa-modal-btn.secondary {
        background: white;
        color: #6b7280;
        border: 1px solid #e5e7eb;
      }
      .lisa-modal-btn.secondary:hover { background: #f9fafb; }
    `;

    document.head.appendChild(styles);
    document.body.appendChild(button);

    const fab = button.querySelector(".lisa-fab");
    this.button = button;
    this._setupDrag(fab);
    fab.addEventListener("click", (e) => {
      if (this._dragged) { this._dragged = false; e.stopPropagation(); return; }  // the end of a drag, not a click
      this.showActionMenu();
    });
    this._restorePosition();

    // Listen for ACM checkpoint suggestions
    document.addEventListener('lisa-acm-suggest', (e) => {
      const { level, message, hasCheckpoint } = e.detail;
      const action = hasCheckpoint && level === 'critical'
        ? 'Consider a handoff — click LISA → Handoff to carry your context to a fresh session.'
        : 'Click LISA → Context Checkpoint to keep things sharp.';
      this.showToast(`${message} ${action}`);
    });

    // First-time ACM guide — show once when ACM is active
    chrome.storage.sync.get(['acmGuideSeen']).then(result => {
      if (!result.acmGuideSeen && window.__lisaACM) {
        setTimeout(() => this.showAcmGuide(), 2000);
      }
    }).catch(() => {});

    console.debug('[LISA] Floating button ready');
  }
  removeButton() {
    const el = document.getElementById('lisa-floating-btn');
    if (el) el.remove();
    this.button = null;
    if (this._hideInlineStar) this._hideInlineStar();
    const menu = document.querySelector('.lisa-action-menu');
    if (menu) menu.remove();
    console.debug('[LISA] Floating button removed');
  }

  // This element stays open across Handoff — picking Handoff opens a
  // genuinely separate panel on top of this one (see
  // _showHandoffDestinations()) rather than replacing this menu's content,
  // so it stays visible underneath/beside it.
  async showActionMenu() {
    // Remove existing menu if any
    const existing = document.querySelector(".lisa-action-menu");
    if (existing) { existing.remove(); return; }

    const menu = document.createElement("div");
    menu.className = "lisa-action-menu";
    await this._renderMainMenuInto(menu);

    // Position near the button, toward the side of the screen with room
    menu.style.cssText = `
      position: fixed;
      overflow-y: auto;
      background: #1f1f23;
      border: 1px solid #3b82f6;
      border-radius: 8px;
      padding: 6px 0;
      z-index: 2147483647;
      box-shadow: 0 4px 20px rgba(0,0,0,0.4);
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    `;

    document.body.appendChild(menu);
    this._placeNear(menu, this._anchorRect());

    // Handle clicks
    menu.addEventListener("click", async (e) => {
      const action = e.target.dataset?.action;
      if (action === "handoff") {
        // Opens a separate, independent panel overlapping this one — see
        // _showHandoffDestinations(). menu stays open underneath/beside it.
        await this._showHandoffDestinations(menu);
        return;
      }
      if (!action) return;
      menu.remove();
      if (action === "export") await this.openExportInPopup();
      else if (action === "star-last") await this.starMessageContaining(null);
      else if (action === "save-md") this.saveAsMarkdown();
      else if (action === "save-lisav") this.saveLisaV();
      else if (action === "checkpoint") await this.contextCheckpoint();
      else if (action === "inference-shield") await this.checkWithInferenceShield();
      else if (action === "options") await this.showOptionsPanel();
      else if (action === "pick") await this.showMessagePicker();
    });

    // Close on outside click
    setTimeout(() => {
      document.addEventListener("click", function closeMenu(e) {
        if (!menu.contains(e.target)) {
          menu.remove();
          document.removeEventListener("click", closeMenu);
        }
      });
    }, 100);
  }

  async _renderMainMenuInto(menu) {
    const acm = window.__lisaACM;
    const acmStatus = acm ? acm.getStatus() : null;
    const options = await this._getOptions();
    // A filter that's on is always visible, so nobody gets a partial export by surprise.
    const scopeNote = options.include !== 'all'
      ? `<div class="lisa-scope-note" data-action="options" style="cursor:pointer" title="Change in Options">Saving: ${LISA_FAB_INCLUDE_LABELS[options.include]}</div>`
      : '';
    menu.innerHTML = this._buildMenuHeader(acmStatus) + scopeNote + this._buildMenuItems(acmStatus);
  }

  async _getOptions() {
    return { ...LISA_FAB_OPTION_DEFAULTS, ...(this._pageOptions || {}) };
  }

  async _setOptions(patch) {
    this._pageOptions = { ...(await this._getOptions()), ...patch };
    return this._pageOptions;
  }

  // Where the floating button is, or would be when the user hid it (actions can
  // run from the popup's "On this page" section): panels open in the same corner.
  _anchorRect() {
    if (this.button) return this.button.getBoundingClientRect();
    return { top: window.innerHeight - 64, bottom: window.innerHeight - 24, left: window.innerWidth - 68, right: window.innerWidth - 24 };
  }

  // Place a menu, panel, toast or card next to the floating button wherever the user dragged it:
  // above it in the lower half of the window, below it in the upper half; lined up with its right
  // edge on the right half, its left edge on the left half. Height is capped to the room there.
  _placeNear(el, rect, gap = 10) {
    const below = (rect.top + rect.bottom) / 2 < window.innerHeight / 2;
    const leftSide = (rect.left + rect.right) / 2 < window.innerWidth / 2;
    el.style.top = below ? `${rect.bottom + gap}px` : 'auto';
    el.style.bottom = below ? 'auto' : `${window.innerHeight - rect.top + gap}px`;
    el.style.left = leftSide ? `${Math.max(8, rect.left)}px` : 'auto';
    el.style.right = leftSide ? 'auto' : `${Math.max(8, window.innerWidth - rect.right)}px`;
    el.style.maxHeight = `${Math.max(160, (below ? window.innerHeight - rect.bottom : rect.top) - gap - 12)}px`;
    return { below, leftSide };
  }

  // pos = {right, bottom} or {left, bottom}: on the left half of the window the button holds its
  // left edge, so its label slides out to the right and the icon stays where it was dropped.
  _applyPosition(pos) {
    if (!this.button || !pos) return;
    const w = this.button.offsetWidth || 44, h = this.button.offsetHeight || 44;
    const clampX = (x) => Math.round(Math.max(8, Math.min(x, window.innerWidth - w - 8)));
    const bottom = Math.round(Math.max(8, Math.min(pos.bottom, window.innerHeight - h - 8)));
    if (pos.left != null) {
      this._pos = { left: clampX(pos.left), bottom };
      Object.assign(this.button.style, { left: this._pos.left + 'px', right: 'auto', bottom: bottom + 'px' });
    } else {
      this._pos = { right: clampX(pos.right), bottom };
      Object.assign(this.button.style, { right: this._pos.right + 'px', left: 'auto', bottom: bottom + 'px' });
    }
  }

  async _restorePosition() {
    try {
      const saved = ((await chrome.storage.local.get('lisaFabPos')).lisaFabPos || {})[location.hostname];
      if (saved) this._applyPosition(saved);
    } catch (_) { /* extension reloading */ }
    if (!this._resizeHooked) {
      this._resizeHooked = true;
      window.addEventListener('resize', () => { if (this._pos) this._applyPosition(this._pos); });
    }
  }

  // Drag the button anywhere (a move under 6 px is still a click); the spot is kept per site.
  _setupDrag(fab) {
    let start = null;
    fab.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.button) return;
      const r = this.button.getBoundingClientRect();
      start = { x: e.clientX, y: e.clientY, left: r.left, right: window.innerWidth - r.right,
        bottom: window.innerHeight - r.bottom, byLeft: !!(this._pos && this._pos.left != null), moved: false };
      try { fab.setPointerCapture(e.pointerId); } catch (_) {}
    });
    fab.addEventListener('pointermove', (e) => {
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (!start.moved) {
        if (Math.hypot(dx, dy) < 6) return;
        start.moved = true;
        fab.classList.add('dragging');
        document.querySelectorAll('.lisa-action-menu, .lisa-fab-panel, .lisa-handoff-dest-panel, .lisa-toast, .lisa-rate-card')
          .forEach(n => n.remove());
      }
      this._applyPosition(start.byLeft ? { left: start.left + dx, bottom: start.bottom - dy }
        : { right: start.right - dx, bottom: start.bottom - dy });
    });
    const end = async () => {
      if (!start) return;
      const moved = start.moved;
      start = null;
      fab.classList.remove('dragging');
      if (!moved) return;
      const r = this.button.getBoundingClientRect();  // label folded away while dragging: the icon's box
      this._applyPosition(r.left + r.width / 2 < window.innerWidth / 2 ? { left: r.left, bottom: this._pos.bottom }
        : { right: window.innerWidth - r.right, bottom: this._pos.bottom });
      this._dragged = true;
      setTimeout(() => { this._dragged = false; }, 400);
      try {
        const all = (await chrome.storage.local.get('lisaFabPos')).lisaFabPos || {};
        all[location.hostname] = this._pos;
        await chrome.storage.local.set({ lisaFabPos: all });
      } catch (_) { /* extension reloading */ }
    };
    fab.addEventListener('pointerup', end);
    fab.addEventListener('pointercancel', end);
  }

  // A panel anchored to the floating button, replacing the menu (Options, Choose messages).
  _openPanel(className, html) {
    document.querySelectorAll('.lisa-action-menu, .lisa-fab-panel').forEach(el => el.remove());
    const panel = document.createElement('div');
    panel.className = `lisa-fab-panel ${className}`;
    panel.innerHTML = html;
    panel.style.cssText = `
      position: fixed;
      overflow-y: auto;
      width: 340px;
      max-width: calc(100vw - 24px);
      background: #1f1f23;
      border: 1px solid #3b82f6;
      border-radius: 8px;
      z-index: 2147483647;
      box-shadow: 0 4px 20px rgba(0,0,0,0.4);
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
      animation: lisa-menu-unfold 0.2s ease;
    `;
    document.body.appendChild(panel);
    this._placeNear(panel, this._anchorRect());
    setTimeout(() => {
      document.addEventListener('click', function closePanel(e) {
        if (!panel.contains(e.target)) {
          panel.remove();
          document.removeEventListener('click', closePanel);
        }
      });
    }, 100);
    return panel;
  }

  // A key in Settings (any valid key; a free PAYG key counts, whatever its balance), or an
  // early adopter (installed before 0.53.2; lisaHasKey() in the service worker).
  async _hasKey() {
    try {
      const r = await chrome.storage.sync.get(['licenseKey', 'userTier', 'isPayg', 'lisaEarlyAdopter']);
      if (r.lisaEarlyAdopter === true) return true;
      return !!r.licenseKey && (r.userTier === 'premium' || r.isPayg === true);
    } catch (_) {
      return false;
    }
  }

  // Choose messages and Options come with a free key (Amar, 2026-10-25). Without one,
  // say so and offer the free key instead of opening the feature.
  async _requireKey() {
    if (await this._hasKey()) return true;
    const panel = this._openPanel('lisa-key-panel', `
      <div class="lisa-panel-title">🔑 Free key needed</div>
      <div class="lisa-key-text" style="font-size:13px;line-height:1.5;color:#d4d4d8;margin:6px 0 12px;"></div>
      <button class="lisa-chip-btn lisa-key-get" type="button">Get a free key</button>`);
    panel.querySelector('.lisa-key-text').textContent =
      'Choose messages and Options come with a free key. It also brings 50 credits for AI features. Then add it in LISA → Settings → License key.';
    panel.querySelector('.lisa-key-get').addEventListener('click', () => {
      window.open('https://shield.sat-chain.com/app#get-key', '_blank', 'noopener');
    });
    return false;
  }

  // The library is full (no key): hand the user the file instead, so nothing is lost.
  _downloadInstead(text, filename, mime) {
    try {
      const url = URL.createObjectURL(new Blob([text], { type: mime }));
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (_) { /* never break the host page */ }
    this.showToast('Library full (25 conversations without a key): the file was downloaded instead. Get a free key in Settings to keep more.', true);
  }

  _fileTitle(title) {
    return Array.from(String(title || 'conversation').normalize('NFC').replace(/[^\p{L}\p{M}\p{N} -]/gu, '').trim())
      .slice(0, 50).join('').trim().replace(/\s+/g, '_') || 'conversation';
  }

  async showOptionsPanel() {
    if (!(await this._requireKey())) return;
    const options = await this._getOptions();
    const radio = (name, value, label, current) => `
      <label class="lisa-opt"><input type="radio" name="${name}" value="${value}" ${current === value ? 'checked' : ''}> ${label}</label>`;
    const panel = this._openPanel('lisa-options-panel', `
      <div class="lisa-panel-title">⚙ Options (this page, until you reload)</div>
      <div class="lisa-menu-section-label">Include in Markdown, LISA-V and Inference Shield</div>
      <div class="lisa-opt-group">
        ${radio('include', 'all', 'Whole conversation', options.include)}
        ${radio('include', 'user', 'My messages only', options.include)}
        ${radio('include', 'assistant', 'AI replies only', options.include)}
      </div>
      <div class="lisa-menu-section-label">Handoff format</div>
      <div class="lisa-opt-group">
        ${radio('handoffFormat', 'lisa', 'LISA (compact: start and end word for word, middle compressed)', options.handoffFormat)}
        ${radio('handoffFormat', 'markdown', 'Markdown (the full conversation, word for word)', options.handoffFormat)}
      </div>
      <div class="lisa-opt-hint">Handoff always includes both sides. Partial exports are labelled as partial.</div>
    `);
    panel.addEventListener('change', async (e) => {
      if (e.target.name === 'include' || e.target.name === 'handoffFormat') {
        await this._setOptions({ [e.target.name]: e.target.value });
        this.showToast(e.target.name === 'include'
          ? `Saving: ${LISA_FAB_INCLUDE_LABELS[e.target.value]}`
          : `Handoff format: ${e.target.value === 'markdown' ? 'Markdown' : 'LISA'}`);
      }
    });
  }

  // Starred messages ("Choose messages" → ★) stay word for word in compressed
  // exports and Handoff. Same fingerprint as lisaStarKey() in
  // shared/export-builders.js (not loaded in content scripts): keep them in step.
  _starKey(m) {
    const role = m && (m.role === 'user' || m.role === 'human') ? 'u' : 'a';
    // Letters and digits only, lower case: the same message captured as Markdown
    // or as plain text (API or page) gives the same fingerprint.
    const text = String((m && m.content) || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 3000);
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return role + ':' + h.toString(16) + ':' + text.length;
  }

  // A star is either a capture fingerprint (_starKey: Choose messages, right-click,
  // last reply) or a probe from the page itself, `p:<u|a>:<letters and digits>`
  // (the ☆ next to a message): a message carries a probe when it has the same role
  // and its text contains the probe. lisaStarredIndexes() in export-builders.js
  // applies the same rule: keep them identical.
  _isStarred(m, stars) {
    if (!m) return false;
    if (stars.has(this._starKey(m))) return true;
    const role = m.role === 'user' || m.role === 'human' ? 'u' : 'a';
    let text = null;
    for (const k of stars) {
      if (!k.startsWith('p:' + role + ':')) continue;
      if (text === null) text = String(m.content || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
      if (text.includes(k.slice(4))) return true;
    }
    return false;
  }

  _unstar(m, stars) {
    stars.delete(this._starKey(m));
    const role = m.role === 'user' || m.role === 'human' ? 'u' : 'a';
    const text = String(m.content || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    for (const k of [...stars]) if (k.startsWith('p:' + role + ':') && text.includes(k.slice(4))) stars.delete(k);
  }

  // ☆ next to each message in the chat (hover): one LISA-owned button in <body>,
  // placed over the hovered message, so the chat page's own elements are never
  // changed. Starring a question keeps the AI's answer to it as well.
  _inlineStarTarget(node) {
    if (!node || !node.closest) return null;
    const host = location.hostname;
    let el;
    if (host.includes('claude.ai')) {
      if (location.pathname.startsWith('/code/')) return null; // Claude Code: found by text (API)
      if ((el = node.closest('[data-testid="user-message"]'))) return { el, role: 'user' };
      if ((el = node.closest('[data-is-streaming="false"], [data-testid="assistant-message"]'))) return { el, role: 'assistant' };
    } else if (host.includes('chatgpt.com')) {
      // A turn is <article data-turn="user|assistant"> (data-testid conversation-turn-N)
      // around a [data-message-author-role] message; either one is enough.
      el = node.closest('[data-message-author-role]');
      let r = el && el.getAttribute('data-message-author-role');
      if (!el) {
        el = node.closest('article[data-turn], [data-testid^="conversation-turn-"]');
        r = el && (el.getAttribute('data-turn') ||
          (el.querySelector('[data-message-author-role]') || { getAttribute: () => null }).getAttribute('data-message-author-role'));
      }
      if (el) return r === 'user' || r === 'assistant' ? { el, role: r } : null;
    } else if (host.includes('deepseek.com')) {
      if ((el = node.closest('.ds-message'))) return { el, role: el.querySelector('.ds-markdown') ? 'assistant' : 'user' };
    } else if (host.includes('gemini.google')) {
      if ((el = node.closest('user-query, [class*="user-query"]'))) return { el, role: 'user' };
      if ((el = node.closest('.presented-response-container, model-response'))) return { el, role: 'assistant' };
    } else if (host.includes('chat.mistral.ai')) {
      if ((el = node.closest('[data-message-author-role]'))) return { el, role: el.getAttribute('data-message-author-role') === 'user' ? 'user' : 'assistant' };
    } else if (/copilot\.(microsoft\.)?com/.test(host)) {
      // ('chatOutput' is the user's own text inside chatQuestion, not the reply)
      if ((el = node.closest('[data-testid="chatQuestion"]'))) return { el: el.querySelector('[class*="UserMessage__message"]') || el, role: 'user' };
      if ((el = node.closest('[data-testid="copilot-message-div"], .fai-CopilotMessage'))) return { el: el.querySelector('[class*="CopilotMessage__content"]') || el, role: 'assistant' };
    } else if (host.includes('perplexity.ai')) {
      return null; // found by text (API)
    } else if (host.includes('huggingface.co')) {
      if ((el = node.closest('[data-message-type="user"]'))) return { el, role: 'user' };
      if ((el = node.closest('[data-message-role="assistant"]'))) return { el, role: 'assistant' };
    } else if (host.includes('meta.ai')) {
      if ((el = node.closest('[data-message-type="user"]'))) return { el, role: 'user' };
      if ((el = node.closest('[data-testid="assistant-message"]'))) return { el, role: 'assistant' };
    } else if (host.includes('poe.com')) {
      if ((el = node.closest('[class*="ChatMessage_chatMessage"]'))) {
        const user = !!el.querySelector('[class*="rightSideMessageBubble"]');
        const body = el.querySelector(user ? '[class*="Message_messageTextContainer"]' : '[class*="Markdown_markdownContainer"]');
        return { el: body || el, role: user ? 'user' : 'assistant' };
      }
    } else if (host.includes('grok.com')) {
      const wrap = node.closest('.relative.group.flex.flex-col.justify-center');
      const bubble = wrap && wrap.querySelector('[class*="message-bubble"]');
      if (bubble) {
        if (wrap.className.includes('items-end')) return { el: bubble, role: 'user' };
        if (wrap.className.includes('items-start')) return { el: bubble, role: 'assistant' };
      }
    }
    return null;
  }

  // The conversation's messages from the platform's API (ChatGPT, Claude Code,
  // Perplexity: the same capture ACM and Handoff use), cached for 20 s.
  async _inlineStarMessages() {
    const acm = window.__lisaACM;
    const api = acm && typeof acm._getApiCapture === 'function' ? acm._getApiCapture() : null;
    if (!api || typeof api.extractViaAPI !== 'function') return null;
    const id = this._starStorageKey();
    const c = this._starApiCache;
    if (c && c.id === id && Date.now() - c.at < 20000) return c.msgs;
    if (!this._starApiPending) {
      this._starApiPending = api.extractViaAPI().then((r) => {
        const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
        const msgs = ((r && r.messages) || []).map((m) => {
          const full = norm(m.content);
          return { m: { role: m.role === 'user' ? 'user' : 'assistant', content: m.content }, full, probe: full.slice(0, 80) };
        }).filter((x) => x.probe.length >= 4);
        this._starApiCache = { id, at: Date.now(), msgs };
        return msgs;
      }).catch(() => null).finally(() => { this._starApiPending = null; });
    }
    const fresh = await this._starApiPending;
    return fresh || (c && c.id === id ? c.msgs : null);
  }

  // The message under `node`, found by its text: the largest element around it that
  // holds exactly one message of the conversation (a short message whose text also
  // appears inside a longer one doesn't count against the longer one) and is really
  // on screen under the pointer (x, y): layout-only wrappers (display: contents)
  // have no box and would put the star in the corner.
  async _inlineStarTargetByText(node, x, y) {
    const msgs = await this._inlineStarMessages();
    if (!msgs || !msgs.length || !node) return null;
    const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    let el = node.nodeType === 1 ? node : node.parentElement;
    let best = null;
    for (let depth = 0; el && el !== document.body && depth < 30; depth++, el = el.parentElement) {
      if (el.id === 'lisa-floating-btn' || (typeof el.className === 'string' && /(^|\s)lisa-/.test(el.className))) return null;
      const t = norm(el.textContent);
      if (t.length > 400000) break;
      const raw = msgs.filter((x) => t.includes(x.probe));
      // Growing a found message's box stops at the first box with any other message in it.
      if (best && raw.some((h) => h.m !== best.msg)) break;
      let hits = raw;
      if (hits.length > 1) hits = hits.filter((h) => !hits.some((o) => o !== h && o.full.length > h.full.length && o.full.includes(h.probe)));
      if (hits.length === 0) continue;
      if (hits.length > 1) break;
      if (best && best.msg !== hits[0].m) break;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || x < r.left - 4 || x > r.right + 4 || y < r.top - 4 || y > r.bottom + 4) continue;
      // A box nearly as tall as the window is a page panel, not a message (Claude Code: with
      // part of the conversation on screen, a whole panel can hold "one message"). A very
      // long message keeps the star on a smaller part of it.
      if (r.height > innerHeight * 0.85) continue;
      best = { el, role: hits[0].m.role, msg: hits[0].m };
    }
    return best;
  }

  // What the page shows of a message: its text, and a probe (letters and digits of
  // its first real paragraph, so platform labels like "You said" stay out).
  _inlineStarRead(el) {
    const clone = el.cloneNode(true);
    clone.querySelectorAll('button, svg, [role="button"], .sr-only, .lisa-inline-star').forEach(n => n.remove());
    const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const text = clone.textContent.replace(/\s+/g, ' ').trim();
    let probe = '';
    for (const b of clone.querySelectorAll('p, li, h1, h2, h3, h4, pre, td')) {
      const n = norm(b.textContent);
      if (n.length >= 12) { probe = n; break; }
    }
    if (!probe) probe = norm(text);
    return { text, probe: probe.slice(0, 120) };
  }

  setupInlineStars() {
    if (this._inlineStarsOn || !/claude\.ai|chatgpt\.com|deepseek\.com|gemini\.google|grok\.com|chat\.mistral\.ai|copilot\.(microsoft\.)?com|perplexity\.ai|huggingface\.co|meta\.ai|poe\.com/.test(location.hostname)) return;
    this._inlineStarsOn = true;
    const css = document.createElement('style');
    css.textContent = `.lisa-inline-star{position:fixed;z-index:2147483646;display:none;width:28px;height:28px;padding:0;
      border-radius:50%;border:1px solid rgba(250,204,21,.55);background:rgba(17,24,39,.88);color:#facc15;font:16px/26px system-ui,sans-serif;
      text-align:center;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.3)}.lisa-inline-star:hover{background:#111827;transform:scale(1.08)}
      .lisa-inline-star.on{background:#facc15;color:#111827;border-color:#facc15}`;
    (document.head || document.documentElement).appendChild(css);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lisa-inline-star';
    document.body.appendChild(btn);
    let current = null, hideTimer = null;
    // Platforms whose page has no reliable message markup but whose API LISA reads:
    // the message under the pointer is found by its text.
    // (checked per hover: claude.ai moves between chats and Claude Code without a reload)
    const byText = () => /chatgpt\.com|perplexity\.ai/.test(location.hostname) ||
      (location.hostname.includes('claude.ai') && location.pathname.startsWith('/code/'));
    // The star is placed by the box of the message's text, never by its container's: a
    // container can be a full-width row (Claude Code: the star sat at the window's far edge)
    // or an inline element whose box is elsewhere (Gemini: the star sat far to the left).
    const textBox = (el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let top = Infinity, left = Infinity, right = -Infinity, bottom = -Infinity;
      for (let n = walker.nextNode(), i = 0; n && i < 400; n = walker.nextNode(), i++) {
        if (!n.nodeValue.trim() || (n.parentElement && n.parentElement.closest('button, [role="button"], .sr-only, .cdk-visually-hidden'))) continue;
        range.selectNodeContents(n);
        const b = range.getBoundingClientRect();
        if (b.width < 2 || b.height < 2) continue;
        top = Math.min(top, b.top); left = Math.min(left, b.left);
        right = Math.max(right, b.right); bottom = Math.max(bottom, b.bottom);
      }
      return right > left ? { top, left, right, bottom, width: right - left, height: bottom - top } : el.getBoundingClientRect();
    };
    // The ☆ shows while the pointer is anywhere on a message (a question or an answer; a
    // starred question also keeps the AI's answer right after it) or on the star, and sits
    // at that message's top right corner. It never sticks to the window: when that corner
    // scrolls out of view the star goes away, and after a scroll the element under the
    // pointer is checked again.
    const place = () => {
      if (!current || !document.contains(current.el)) { btn.style.display = 'none'; current = null; return; }
      const r = textBox(current.el);
      if (r.width < 8 || r.height < 8 || r.top < 0 || r.top > innerHeight - 30) { btn.style.display = 'none'; return; }
      btn.style.top = Math.round(r.top) + 'px';
      btn.style.left = Math.min(innerWidth - 34, r.right + 30 <= innerWidth - 34 ? r.right + 30 : r.right - 34) + 'px';
      btn.style.display = 'block';
    };
    let placeFrame = 0;
    const placeSoon = () => { if (!placeFrame) placeFrame = requestAnimationFrame(() => { placeFrame = 0; place(); }); };
    const show = async (target) => {
      if (!this._starStorageKey()) return;
      current = target;
      let on;
      if (target.msg) {
        const stars = await this._getStars();
        if (current !== target) return;
        on = this._isStarred(target.msg, stars);
      } else {
        const { text, probe } = this._inlineStarRead(target.el);
        if (probe.length < 3) { current = null; btn.style.display = 'none'; return; }
        const stars = await this._getStars();
        if (current !== target) return;
        on = stars.has('p:' + (target.role === 'user' ? 'u' : 'a') + ':' + probe) || this._isStarred({ role: target.role, content: text }, stars);
      }
      btn.classList.toggle('on', on);
      btn.textContent = on ? '★' : '☆';
      btn.title = on ? 'Starred: kept word for word. Click to remove the star.' : offTitle(target);
      place();
    };
    const offTitle = (t) => (t.role === 'user' ? "Keep this question and the AI's answer word for word in compressed exports and Handoff"
      : 'Keep this message word for word in compressed exports and Handoff');
    const hideNow = () => { clearTimeout(hideTimer); hideTimer = null; btn.style.display = 'none'; current = null; };
    this._hideInlineStar = hideNow;
    const hideSoon = () => { if (!hideTimer) hideTimer = setTimeout(() => { hideTimer = null; hideNow(); }, 1000); };
    const keep = () => { clearTimeout(hideTimer); hideTimer = null; };
    // Text-matched platforms: what each hovered element turned out to be is remembered
    // (WeakMap, 15 s), so moving over a message searches once, not on every pause.
    const textFound = new WeakMap();
    let textSearching = null;
    const consider = (node, x, y) => {
      // No ☆ while the floating button is hidden: hiding LISA hides all of it on the page
      // (Amar, 2026-10-27). Showing the button again brings the star back, no reload needed.
      if (!this.button) { if (current) hideNow(); return; }
      if (!node || node.nodeType !== 1) return;
      if (node === btn) { keep(); return; }
      if (current && node.closest('button, a, [role="button"], input, textarea, select') && !current.el.contains(node)) { hideNow(); return; }
      if (current && current.el.contains(node)) { keep(); return; }
      const t = this._inlineStarTarget(node);
      if (t) { keep(); show(t); return; }
      if (byText()) {
        const hit = textFound.get(node);
        if (hit && Date.now() - hit.at < 15000) {
          if (hit.m && document.contains(hit.m.el)) { keep(); if (!current || current.el !== hit.m.el) show(hit.m); return; }
        } else if (textSearching !== node) {
          textSearching = node;
          this._inlineStarTargetByText(node, x, y).then((m) => {
            textFound.set(node, { m, at: Date.now() });
            if (textSearching === node) textSearching = null;
            // Shown only if the pointer is still on that element.
            if (m && lastNode === node && (!current || current.el !== m.el)) { keep(); show(m); }
          }, () => { if (textSearching === node) textSearching = null; });
        }
      }
      if (current) hideSoon();
    };
    // The star never covers the page's own controls, and any click elsewhere puts it away.
    document.addEventListener('mousedown', (e) => { if (e.target !== btn && current) hideNow(); }, true);
    let lastX = -1, lastY = -1, lastMove = 0, lastNode = null, scrollTimer = null;
    document.addEventListener('mousemove', (e) => {
      lastX = e.clientX; lastY = e.clientY; lastNode = e.target;
      const now = Date.now();
      if (now - lastMove < 50) return;
      lastMove = now;
      consider(e.target, lastX, lastY);
    }, true);
    if (byText()) setTimeout(() => { if (this.button) this._inlineStarMessages(); }, 1500);
    addEventListener('scroll', () => {
      placeSoon();
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        if (lastX < 0) return;
        const node = document.elementFromPoint(lastX, lastY);
        lastNode = node;
        if (current && (!node || (node !== btn && !current.el.contains(node)))) hideNow();
        consider(node, lastX, lastY);
      }, 150);
    }, true);
    addEventListener('resize', place);
    btn.addEventListener('click', async (e) => {
      e.preventDefault(); e.stopPropagation();
      const target = current;
      if (!target) return;
      if (target.msg) {
        const stars = await this._getStars();
        const on = !this._isStarred(target.msg, stars);
        if (on) stars.add(this._starKey(target.msg)); else this._unstar(target.msg, stars);
        if (!(await this._setStars(stars))) { this.showToast('Could not save the star', true); return; }
        btn.classList.toggle('on', on);
        btn.textContent = on ? '★' : '☆';
        btn.title = on ? 'Starred: kept word for word. Click to remove the star.' : offTitle(target);
        this.showToast(on ? '⭐ Kept word for word in compressed exports and Handoff' : 'Star removed');
        return;
      }
      const { text, probe } = this._inlineStarRead(target.el);
      const probeKey = 'p:' + (target.role === 'user' ? 'u' : 'a') + ':' + probe;
      const stars = await this._getStars();
      const msg = { role: target.role, content: text };
      const on = !(stars.has(probeKey) || this._isStarred(msg, stars));
      if (on) stars.add(probeKey); else { stars.delete(probeKey); this._unstar(msg, stars); }
      if (!(await this._setStars(stars))) { this.showToast('Could not save the star', true); return; }
      btn.classList.toggle('on', on);
      btn.textContent = on ? '★' : '☆';
      btn.title = on ? 'Starred: kept word for word. Click to remove the star.' : offTitle(target);
      this.showToast(on ? '⭐ Kept word for word in compressed exports and Handoff' : 'Star removed');
    });
  }

  _starStorageKey() {
    const id = window.__lisaACM && window.__lisaACM.conversationId;
    return id ? `lisa-stars-${id}` : null;
  }

  async _getStars() {
    const key = this._starStorageKey();
    if (!key) return new Set();
    try {
      const r = await chrome.storage.local.get(key);
      return new Set(Array.isArray(r[key]) ? r[key] : []);
    } catch (_) {
      return new Set();
    }
  }

  // Star the message that contains `text` (a selection; right-click menu), or the
  // last AI reply when `text` is null. Starring a starred message unstars it.
  async starMessageContaining(text) {
    if (!this._starStorageKey()) {
      this.showToast('Stars work on a saved conversation page: open the conversation first.', true);
      return { ok: false };
    }
    const conversation = await this._captureConversation();
    const msgs = (conversation && conversation.messages) || [];
    const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    let target = null;
    if (text === null) {
      for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role !== 'user') { target = msgs[i]; break; }
    } else {
      const probe = norm(text).slice(0, 200);
      if (probe.length >= 3) {
        for (let i = msgs.length - 1; i >= 0; i--) if (norm(msgs[i].content).includes(probe)) { target = msgs[i]; break; }
      }
    }
    if (!target) {
      this.showToast(text === null ? 'No AI reply found on this page' : 'Could not find that message in the conversation', true);
      return { ok: false };
    }
    const stars = await this._getStars();
    const on = !this._isStarred(target, stars);
    if (on) stars.add(this._starKey(target)); else this._unstar(target, stars);
    if (!(await this._setStars(stars))) {
      this.showToast('Could not save the star', true);
      return { ok: false };
    }
    this.showToast(on ? '⭐ Kept word for word in compressed exports and Handoff' : 'Star removed');
    return { ok: true, starred: on };
  }

  async _setStars(stars) {
    const key = this._starStorageKey();
    if (!key) return false;
    try {
      await chrome.storage.local.set({ [key]: [...stars] });
      return true;
    } catch (_) {
      return false;
    }
  }

  // Tick individual messages, then save or check just those. The selection is
  // for this conversation only; it starts from the Include option.
  async showMessagePicker() {
    if (!(await this._requireKey())) return;
    const panel = this._openPanel('lisa-pick-panel', `
      <div class="lisa-panel-title">☑ Choose messages</div>
      <div class="lisa-pick-bar"><span class="lisa-pick-count">Loading messages…</span></div>`);
    const conversation = await this._captureConversation();
    if (!document.body.contains(panel)) return;
    if (!conversation) {
      panel.querySelector('.lisa-pick-count').textContent = 'No messages found';
      return;
    }
    const options = await this._getOptions();
    const msgs = conversation.messages;
    const matches = (m, include) => include === 'all' || (include === 'user' ? m.role === 'user' : m.role !== 'user');
    const selected = new Set(msgs.map((m, i) => (matches(m, options.include) ? i : -1)).filter(i => i >= 0));
    const stars = await this._getStars();
    const canStar = !!this._starStorageKey();

    panel.innerHTML = `
      <div class="lisa-panel-title">☑ Choose messages</div>
      <div class="lisa-pick-bar">
        <button class="lisa-chip-btn" data-pick="all">All</button>
        <button class="lisa-chip-btn" data-pick="user">Mine</button>
        <button class="lisa-chip-btn" data-pick="assistant">AI</button>
        <button class="lisa-chip-btn" data-pick="none">None</button>
        <span class="lisa-pick-count"></span>
      </div>
      ${canStar ? '<div class="lisa-star-hint">★ = keep word for word in compressed exports and Handoff (remembered for this conversation)</div>' : ''}
      <div class="lisa-pick-list"></div>
      <div class="lisa-pick-actions">
        <button data-do="md">📋 Markdown</button>
        <button data-do="lisav">📝 LISA-V</button>
        <button data-do="shield">🛡 Shield</button>
      </div>`;
    const list = panel.querySelector('.lisa-pick-list');
    msgs.forEach((m, i) => {
      // Page text goes in as text, never as HTML.
      const row = document.createElement('label');
      row.className = 'lisa-pick-row';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.dataset.index = String(i);
      box.checked = selected.has(i);
      const who = document.createElement('span');
      who.className = 'lisa-pick-who';
      who.textContent = m.role === 'user' ? '👤' : '🤖';
      const text = document.createElement('span');
      text.className = 'lisa-pick-text';
      const content = typeof m.content === 'string' ? m.content : '';
      text.textContent = content.replace(/\s+/g, ' ').trim().slice(0, 160) || '(no text)';
      row.append(box, who, text);
      if (canStar) {
        const star = document.createElement('button');
        star.type = 'button';
        star.className = 'lisa-star' + (this._isStarred(m, stars) ? ' on' : '');
        star.dataset.star = String(i);
        star.textContent = '★';
        star.title = 'Keep this message word for word in compressed exports and Handoff';
        row.appendChild(star);
      }
      list.appendChild(row);
    });
    const refresh = () => {
      panel.querySelector('.lisa-pick-count').textContent = `${selected.size} of ${msgs.length} selected`;
      panel.querySelectorAll('[data-do]').forEach(b => { b.disabled = selected.size === 0; });
      list.querySelectorAll('input').forEach(box => { box.checked = selected.has(Number(box.dataset.index)); });
    };
    refresh();
    list.addEventListener('change', (e) => {
      const i = Number(e.target.dataset.index);
      if (e.target.checked) selected.add(i); else selected.delete(i);
      refresh();
    });
    panel.addEventListener('click', async (e) => {
      const starIndex = e.target.dataset?.star;
      if (starIndex !== undefined) {
        e.preventDefault(); // the row is a label: don't toggle its checkbox
        const m = msgs[Number(starIndex)];
        if (this._isStarred(m, stars)) this._unstar(m, stars); else stars.add(this._starKey(m));
        e.target.classList.toggle('on', this._isStarred(m, stars));
        if (!(await this._setStars(stars))) this.showToast('Could not save the star', true);
        return;
      }
      const pick = e.target.dataset?.pick;
      if (pick) {
        selected.clear();
        if (pick !== 'none') msgs.forEach((m, i) => { if (matches(m, pick)) selected.add(i); });
        refresh();
        return;
      }
      const todo = e.target.dataset?.do;
      if (!todo || selected.size === 0) return;
      panel.remove();
      const override = { conversation, keep: new Set(selected) };
      if (todo === 'md') await this.saveAsMarkdown(override);
      else if (todo === 'lisav') await this.saveLisaV(override);
      else if (todo === 'shield') await this.checkWithInferenceShield(override);
    });
  }

  // Applies the Include option, or a message picker selection, to a captured
  // conversation. `filter` is null when every message is kept.
  async _scopeConversation(conversation, override) {
    const msgs = conversation.messages;
    let kept, label, include;
    if (override && override.keep) {
      kept = msgs.filter((m, i) => override.keep.has(i));
      include = 'picked';
      label = `${kept.length} selected message${kept.length === 1 ? '' : 's'}`;
    } else {
      include = (await this._getOptions()).include;
      kept = include === 'all' ? msgs : msgs.filter(m => (include === 'user' ? m.role === 'user' : m.role !== 'user'));
      label = LISA_FAB_INCLUDE_LABELS[include] || include;
    }
    const partial = kept.length < msgs.length;
    return {
      conversation: { ...conversation, messages: kept },
      filter: partial ? { include, label, kept: kept.length, total: msgs.length } : null,
    };
  }

  _buildMenuHeader(acmStatus) {
    const levelColors = { green: '#4ade80', yellow: '#facc15', red: '#f87171', critical: '#ef4444' };
    const dotColor = levelColors[acmStatus?.healthLevel] || '#4ade80';
    if (!acmStatus) return '';
    return `
      <div style="display:flex;align-items:center;padding:5px 16px;border-bottom:1px solid #333;">
        <span style="color:#9ca3af;font-size:11px;display:flex;align-items:center;gap:4px;">
          <span style="width:7px;height:7px;border-radius:50%;background:${dotColor};display:inline-block;"></span>
          ${acmStatus.messageCount} msgs · ~${acmStatus.tokenEstimate.toLocaleString()}t
        </span>
      </div>
    `;
  }

  // Grouped into Save / Context sections.
  _buildMenuItems(acmStatus) {
    const gated = acmStatus && acmStatus.conversationId;
    return `
      <div class="lisa-menu-item lisa-menu-export" data-action="export" title="Open LISA to export this conversation and compress it, locally or with AI">📤 Export &amp; compress…</div>
      <div class="lisa-menu-section-label">Save</div>
      <div class="lisa-menu-item" data-action="save-md" title="Human-readable markdown — full conversation as formatted text">📋 Markdown</div>
      <div class="lisa-menu-item" data-action="save-lisav" title="Structured JSONL with integrity hashes — best for AI handoff and continuation">📝 LISA-Verbatim</div>
      ${gated ? `
      <div class="lisa-menu-section-label">Context</div>
      <div class="lisa-menu-item" data-action="checkpoint" title="Ask the AI to summarize where things stand — keeps context sharp, improves export quality">🧠 Checkpoint</div>
      <div class="lisa-menu-item" data-action="handoff" title="Pick a destination and hand off your context">🔄 Handoff</div>
      ` : ''}
      <details class="lisa-menu-group">
        <summary class="lisa-menu-section-label lisa-menu-summary">Protect</summary>
        <div class="lisa-menu-item" data-action="inference-shield" title="Open this conversation in Inference Shield to see what it reveals about your technology before you share it">🛡 Inference Shield</div>
      </details>
      <details class="lisa-menu-group">
        <summary class="lisa-menu-section-label lisa-menu-summary">Advanced</summary>
        <div class="lisa-menu-item" data-action="pick" title="Tick the messages you want, then save them or check them with Inference Shield">☑ Choose messages…</div>
        <div class="lisa-menu-item" data-action="options" title="Save only your messages or only the AI's replies; choose the Handoff format">⚙ Options</div>
      </details>
    `;
  }

  // One retry before giving up on the API — see the matching helper in
  // lisa-v-parser.js for why (a transient failure shouldn't silently
  // downgrade to an undercounted DOM capture).
  async _captureViaApiWithRetry(captureModule, isShared) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = isShared
          ? await captureModule.extractSharedViaAPI()
          : await captureModule.extractViaAPI();
        if (result && result.messages && result.messages.length > 0) return result;
      } catch (_) { /* retry below, or fall through after the last attempt */ }
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 500));
    }
    return null;
  }

  // Markdown for a captured conversation; shared by Save as Markdown and
  // Inference Shield so both show the same text.
  _conversationToMarkdown(messages, filter = null) {
    const title = messages.title || document.title || 'Conversation';
    const platform = messages.platform || 'AI';
    const date = new Date().toISOString().split('T')[0];
    let md = `# ${title}\n`;
    md += `> ${platform} conversation — exported ${date}\n`;
    if (filter) md += `> Partial export: ${filter.label} (${filter.kept} of ${filter.total} messages). Not the whole conversation.\n`;
    md += `\n---\n\n`;

    for (const msg of messages.messages) {
      const role = msg.role === 'user' ? 'User' : 'Assistant';
      let text = typeof msg.content === 'string' ? msg.content : (msg.content ? JSON.stringify(msg.content) : '');
      // Tool calls/results live in msg.artifacts, not msg.content (see
      // claude-api-capture.js's processContentBlocks) — without this, a
      // message that's purely a tool call renders as an empty section
      // with its actual content silently lost.
      if (Array.isArray(msg.artifacts) && msg.artifacts.length > 0) {
        const artifactText = msg.artifacts.map(a => {
          if (a.type === 'tool_use') return `Tool call: ${a.name}\nInput: ${JSON.stringify(a.input)}`;
          if (a.type === 'tool_result') {
            const resultText = typeof a.content === 'string' ? a.content : JSON.stringify(a.content);
            return `Tool result:\n${resultText}`;
          }
          return null;
        }).filter(Boolean).join('\n\n');
        text = text ? `${text}\n\n${artifactText}` : artifactText;
      }
      md += `### ${role}\n\n${text}\n\n`;
    }
    return md;
  }

  // The live conversation: the platform's own API where LISA has one (via
  // ACM's map, else Claude/ChatGPT capture modules), then the LisaVParser
  // page capture. Same chain Handoff uses.
  async _captureConversation() {
    let conversation = null;
    const acm = window.__lisaACM;
    const apiCapture = acm && typeof acm._getApiCapture === 'function'
      ? acm._getApiCapture()
      : (window.__LISA_CLAUDE_API_CAPTURE || window.__LISA_CHATGPT_API_CAPTURE || null);
    if (apiCapture) {
      const isShared = window.location.pathname.startsWith('/share/');
      conversation = await this._captureViaApiWithRetry(apiCapture, isShared);
    }
    if (!conversation || !conversation.messages || conversation.messages.length === 0) {
      try {
        const parser = new LisaVParser();
        await parser.extractConversation();
        await parser.finalize();
        conversation = parser.toMessages();
      } catch (e) {
        console.warn('[LISA] Page capture failed:', e);
      }
    }
    return conversation && conversation.messages && conversation.messages.length ? conversation : null;
  }

  // Open the conversation in Inference Shield (a new tab next to this one).
  // Free: it's only a hand-off; Shield charges when the user presses Run.
  async checkWithInferenceShield(override = null) {
    try {
      this.showToast("Opening Inference Shield...");
      const captured = override?.conversation || await this._captureConversation();
      if (!captured) {
        this.showToast("❌ No messages found", true);
        return;
      }
      const { conversation, filter } = await this._scopeConversation(captured, override);
      if (!conversation.messages.length) {
        this.showToast(`❌ No messages to check (${filter?.label || 'empty'})`, true);
        return;
      }
      const title = conversation.title || document.title || 'Conversation';
      const scope = filter ? ` (${filter.label})` : '';
      const response = await chrome.runtime.sendMessage({
        action: 'openInferenceShield',
        text: this._conversationToMarkdown(conversation, filter),
        source: `${conversation.platform || 'AI'} conversation "${title}"${scope}`.slice(0, 80),
      });
      if (!response || !response.ok) this.showToast("❌ Couldn't open Inference Shield", true);
    } catch (e) {
      console.warn('[LISA] Inference Shield hand-off failed:', e);
      this.showToast("❌ Couldn't open Inference Shield", true);
    }
  }

  async saveAsMarkdown(override = null) {
    try {
      const limitCheck = await this.checkFloatingLimit('md');
      if (!limitCheck.allowed) {
        this.showToast(limitCheck.message, true);
        this.showUpgradePrompt();
        return;
      }
      this.showToast("Exporting as Markdown...");

      // Use API capture if available, else fall back to LisaVParser
      let messages = override?.conversation || null;
      let usedFallbackCapture = false;

      if (!messages && window.__LISA_CLAUDE_API_CAPTURE) {
        const isShared = window.location.pathname.startsWith('/share/');
        messages = await this._captureViaApiWithRetry(window.__LISA_CLAUDE_API_CAPTURE, isShared);
      }

      if (!messages && window.__LISA_CHATGPT_API_CAPTURE) {
        const isShared = window.location.pathname.startsWith('/share/');
        messages = await this._captureViaApiWithRetry(window.__LISA_CHATGPT_API_CAPTURE, isShared);
      }

      if (!messages) {
        const parser = new LisaVParser();
        await parser.extractConversation();
        await parser.finalize();
        messages = parser.toMessages();
        usedFallbackCapture = parser.usedFallbackCapture;
      }

      if (!messages || !messages.messages || messages.messages.length === 0) {
        this.showToast("❌ No messages found", true);
        return;
      }

      const scoped = await this._scopeConversation(messages, override);
      if (!scoped.conversation.messages.length) {
        this.showToast(`❌ No messages to save (${scoped.filter?.label || 'empty'})`, true);
        return;
      }
      messages = scoped.conversation;

      // Build clean markdown
      const baseTitle = messages.title || document.title || 'Conversation';
      const title = scoped.filter ? `${baseTitle} (${scoped.filter.label})` : baseTitle;
      const platform = messages.platform || 'AI';
      const md = this._conversationToMarkdown(messages, scoped.filter);

      // Save formatted markdown to library
      const response = await chrome.runtime.sendMessage({
        action: 'extractAndSave',
        source: 'floating-button',
        format: 'markdown',
        data: {
          platform: platform,
          conversationId: messages.conversationId || '',
          url: messages.url || window.location.href,
          title: title,
          extractedAt: new Date().toISOString(),
          messageCount: messages.messages.length,
          messages: [],
          markdownContent: md
        }
      });

      if (response && response.code === 'LIBRARY_FULL') {
        this._downloadInstead(md, `${this._fileTitle(title)}-lisa-${platform}.md`, 'text/markdown');
        return;
      }
      if (response && response.success) {
        this.showToast("✅ Markdown saved to library!");
        this._noteSuccess();
        if (usedFallbackCapture) {
          setTimeout(() => this.showToast("⚠️ Used fallback capture — message count may be incomplete", true), 2000);
        }
      } else {
        this.showToast('❌ ' + (response?.error || 'Save failed'), true);
        return;
      }
      const remaining = limitCheck.credits ? undefined : await this.incrementFloatingLimit('md'); // paid with a credit → don't also use a free save
      if (remaining !== undefined && remaining <= 5) {
        const label = remaining > 2 ? `${remaining} welcome credits remaining` : `${remaining} saves remaining today`;
        setTimeout(() => this.showToast(label), 2000);
      }
    } catch (error) {
      console.error('[LISA] Markdown save error:', error);
      this.showToast('❌ Could not save', true);
    }
  }
  async saveLisaV(override = null) {
    try {
      // Check free tier limit
        const limitCheck = await this.checkFloatingLimit('lisav');
        if (!limitCheck.allowed) {
          this.showToast(limitCheck.message, true);
          this.showUpgradePrompt();
          return;
        }
      this.showToast("Extracting LISA-V...");
      
      // Use LISA-V parser for verbatim extraction. With a filter (Options) or a
      // picked selection, LISA-V is built from just those messages; finalize()
      // hashes exactly them and marks the file as partial.
      const parser = new LisaVParser();
      const options = await this._getOptions();
      let title = null;
      if (override || options.include !== 'all') {
        const captured = override?.conversation || await this._captureConversation();
        if (!captured) {
          this.showToast("❌ No messages found", true);
          return;
        }
        const scoped = await this._scopeConversation(captured, override);
        if (!scoped.conversation.messages.length) {
          this.showToast(`❌ No messages to save (${scoped.filter?.label || 'empty'})`, true);
          return;
        }
        await parser.loadMessages(scoped.conversation.messages, scoped.filter);
        if (scoped.filter) title = `${parser.getSmartTitle()} (${scoped.filter.label})`;
      } else {
        await parser.extractConversation();
      }
      await parser.finalize();
      const lisaV = parser.toArray();
      const stats = parser.getStats();
      
      // Save via service worker
      const response = await chrome.runtime.sendMessage({
        action: "saveLisaV",
        data: {
          content: lisaV,
          stats: stats,
          platform: parser.detectPlatform(),
          url: window.location.href,
          title: title || parser.getSmartTitle()
        }
      });
      
      if (response?.code === 'LIBRARY_FULL') {
        this._downloadInstead(lisaV.map(b => JSON.stringify(b)).join('\n'),
          `${this._fileTitle(title || parser.getSmartTitle())}-lisa-${parser.detectPlatform()}.jsonl`, 'application/jsonl');
        return;
      }
      if (response?.success) {
        const countLabel = stats.apiMessageCount != null
          ? stats.apiMessageCount + " messages, " + stats.totalBlocks + " blocks"
          : stats.totalBlocks + " blocks";
        this.showToast("✅ LISA-V saved! " + countLabel);
        this._noteSuccess();
        if (parser.usedFallbackCapture) {
          setTimeout(() => this.showToast("⚠️ Used fallback capture — message count may be incomplete", true), 2000);
        }
        const remaining = limitCheck.credits ? undefined : await this.incrementFloatingLimit('lisav'); // paid with a credit → don't also use a free save
          if (remaining !== undefined && remaining <= 5) {
            const label = remaining > 2 ? `${remaining} welcome credits remaining` : `${remaining} saves remaining today`;
            setTimeout(() => this.showToast(label), 2000);
          }
      } else {
        this.showToast("❌ " + (response?.error || "Save failed"), true);
      }
    } catch (error) {
      console.error("[LISA] LISA-V save error:", error);
      this.showToast("❌ Could not save LISA-V", true);
    }
  }

  // Export & compress happens in the popup (it shows each step and the results).
  // The service worker opens it and leaves it a note to start the export; where
  // Chrome won't open it from a page, the note waits a minute for a toolbar click.
  async openExportInPopup() {
    try {
      const resp = await chrome.runtime.sendMessage({ action: 'openPopupForExport' });
      if (!resp || !resp.opened) {
        this.showToast('Click the LISA icon in your browser toolbar: the export starts there.', false, 6000);
      }
    } catch (_) {
      this.showToast('Click the LISA icon in your browser toolbar to export.', false, 6000);
    }
  }

  // The floating button's actions, asked for by the popup's "On this page"
  // section, so hiding the button loses nothing. The popup copies the checkpoint
  // prompt itself (a page can't write the clipboard while the popup has focus)
  // and lists Handoff destinations itself.
  async _runPageAction({ which, platform, url, text }) {
    switch (which) {
      case 'save-md': this.saveAsMarkdown(); return { ok: true };
      case 'save-lisav': this.saveLisaV(); return { ok: true };
      case 'inference-shield': await this.checkWithInferenceShield(); return { ok: true };
      case 'pick': await this.showMessagePicker(); return { ok: true };
      case 'star-selection': return this.starMessageContaining(text);
      case 'star-last': return this.starMessageContaining(null);
      case 'options': await this.showOptionsPanel(); return { ok: true };
      case 'checkpoint-prompt': return { ok: true, prompt: this._checkpointPrompt() };
      case 'handoff-targets': {
        const acm = window.__lisaACM;
        if (!acm) return { ok: false, error: 'Handoff is not available on this page' };
        const current = acm._detectPlatform();
        const targets = await acm.getHandoffTargets();
        return { ok: true, current, currentUrl: acm.NEW_CHAT_URLS[current], targets };
      }
      case 'handoff': await this._executeHandoff(platform, url); return { ok: true };
      default: return { ok: false, error: 'Unknown action' };
    }
  }

  // 0.53.7: LISA attaches a handoff only on an AI site the person enabled. For one that isn't, the
  // service worker answers needsPermission before opening anything: the handoff is copied here while
  // this page still has focus, then the tab opens and the person pastes it.
  async _sendHandoff(msg) {
    const first = await chrome.runtime.sendMessage(msg);
    if (!first || !first.needsPermission) return first;
    let copied = false;
    try { await navigator.clipboard.writeText(msg.fileContent); copied = true; } catch (_) { /* no focus or refused */ }
    try { await chrome.runtime.sendMessage({ ...msg, openOnly: true }); } catch (_) {}
    this.showToast(copied
      ? `LISA isn't enabled on ${first.label} yet. The handoff is copied: paste it there with Ctrl+V. To have it attached for you, click the LISA icon on that page and enable it.`
      : `LISA isn't enabled on ${first.label} yet: click the LISA icon on that page to enable it, then hand off again.`, !copied);
    if (copied) this._noteSuccess();
    return { handled: true };
  }

  // The checkpoint request, also copied by the popup ("On this page"). The section
  // labels stay in English whatever the conversation's language: checkpoint-detect.js
  // finds the reply by them.
  _checkpointPrompt() {
    return `Quick context checkpoint — I need you to summarize where we are right now. Cover the entire conversation if no previous checkpoints were asked for. Reply in this thread — don't re-summarize what any previous checkpoint already covered. Use this exact format:

CURRENT STATE: [1-2 lines on what's true right now — what's been built/decided/tried]
OBJECTIVE: [1 line — the overall goal we're working toward]
DECISIONS: [list each active decision we've made, one per line]
OPEN: [list unresolved topics or questions, one per line]
RESOLVED: [list completed/closed items, one line each]
CONSTRAINTS: [list rules, requirements, or things to remember]
KEY CONTEXT: [the 3-5 most important points from our conversation]
NEXT: [1-3 lines — the concrete next step(s) to pick up with]

Write the content in the language of this conversation (not necessarily English), but keep the section labels exactly as written above, in English and in capitals.

Keep it tight — this is for continuity, not a report. Only include what matters for picking up where we left off.`;
  }

  async contextCheckpoint() {
    const checkpointPrompt = this._checkpointPrompt();
    try {
      await navigator.clipboard.writeText(checkpointPrompt);

      const editor = document.querySelector(
        'div[contenteditable="true"].ProseMirror, ' +
        '#prompt-textarea, ' +
        'div[contenteditable="true"], ' +
        'textarea'
      );
      if (editor) editor.focus();

      this.showToast("Checkpoint prompt copied — paste it (Ctrl+V) and send. LISA will capture the AI's response automatically.");
    } catch (error) {
      console.error("[LISA] Checkpoint error:", error);
      this.showToast("Could not copy checkpoint prompt", true);
    }
  }

  // ============================================
  // HANDOFF — checkpoint + compressed conversation,
  // injected as a file into a fresh tab on the target platform
  // ============================================

  // Goes straight to destination-picking — Checkpoint is its own standalone
  // FAB menu item now, so the old two-step wizard (create checkpoint, then
  // pick a target) was pure redundancy. Builds a genuinely separate panel
  // (own element, own position, own close listener) that overlaps `menu`
  // without touching it — `menu` is never removed or altered here, so it
  // stays visible exactly as it was. The two panels close independently:
  // picking a destination removes both; clicking outside just this panel
  // (including back onto `menu` itself) closes only this one, leaving
  // `menu`'s own click/outside-click handling to do its normal thing.
  async _showHandoffDestinations(menu) {
    const existing = document.querySelector('.lisa-handoff-dest-panel');
    if (existing) { existing.remove(); return; }

    const acm = window.__lisaACM;
    if (!acm) { this.showToast("ACM not available", true); return; }

    const currentPlatform = acm._detectPlatform();
    const targets = await acm.getHandoffTargets();
    const platformNames = {
      claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini', grok: 'Grok',
      deepseek: 'DeepSeek', mistral: 'Mistral', copilot: 'Copilot', perplexity: 'Perplexity',
      huggingchat: 'HuggingChat', metaai: 'Meta AI', poe: 'Poe', claudecode: 'Claude Code'
    };

    // Sites the person hasn't enabled in LISA (0.53.7) are marked: the handoff is copied, not attached.
    let granted = null;
    try { granted = (await chrome.runtime.sendMessage({ action: 'lisaSitesGranted' })).granted; } catch (_) {}
    const siteOf = (p) => (p === 'claudecode' ? 'claude' : p);
    const allTargets = [
      { platform: currentPlatform, url: acm.NEW_CHAT_URLS[currentPlatform], label: `${platformNames[currentPlatform] || currentPlatform} (fresh session)` },
      ...targets.map(t => ({ ...t, label: (platformNames[t.platform] || t.platform) +
        (t.status === 'untested' ? ' (untested)' : t.status === 'failing' ? ' (known issue)' :
          (granted && granted[siteOf(t.platform)] === false ? ' (not enabled)' : '')) }))
    ];

    const destPanel = document.createElement('div');
    destPanel.className = 'lisa-handoff-dest-panel';
    destPanel.innerHTML = `
      <div style="padding:8px 16px;border-bottom:1px solid #333;color:#9ca3af;font-size:12px;">Hand off to:</div>
      <div style="padding:6px 16px;font-size:11px;color:rgba(255,255,255,0.5);border-bottom:1px solid #333;">
        💡 Tip: checkpointing first makes this handoff richer.<br>
        Format: ${(await this._getOptions()).handoffFormat === 'markdown' ? 'Markdown (full text)' : 'LISA (compact)'} · change in ⚙ Options
      </div>
      ${allTargets.map(t => `
        <div class="lisa-menu-item" data-url="${t.url}" data-platform="${t.platform}">
          ${t.label}
        </div>
      `).join('')}
    `;

    // Anchored off the main menu's own box (not the FAB button), offset
    // up-and-left so it visibly overlaps rather than exactly coincides —
    // reads as "a second card over the first," not "the same box."
    const menuRect = menu.getBoundingClientRect();
    destPanel.style.cssText = `
      position: fixed;
      overflow-y: auto;
      background: #1f1f23;
      border: 1px solid #3b82f6;
      border-radius: 8px;
      padding: 0;
      z-index: 2147483647;
      box-shadow: 0 8px 30px rgba(0,0,0,0.5);
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
      min-width: 200px;
      animation: lisa-menu-unfold 0.2s ease;
    `;
    document.body.appendChild(destPanel);
    // Over the menu, shifted 20 px in and 16 px across, whichever side of the screen the menu is on.
    const side = this._placeNear(destPanel, this._anchorRect());
    if (side.below) destPanel.style.top = `${menuRect.top + 20}px`;
    else destPanel.style.bottom = `${window.innerHeight - menuRect.bottom + 20}px`;
    if (side.leftSide) destPanel.style.left = `${menuRect.left + 16}px`;
    else destPanel.style.right = `${window.innerWidth - menuRect.right + 16}px`;

    destPanel.addEventListener('click', async (e) => {
      const targetItem = e.target.closest('[data-url]');
      if (!targetItem) return;
      destPanel.remove();
      menu.remove();
      await this._executeHandoff(targetItem.dataset.platform, targetItem.dataset.url);
    });

    setTimeout(() => {
      document.addEventListener('click', function closeDestPanel(e) {
        if (!destPanel.contains(e.target)) {
          destPanel.remove();
          document.removeEventListener('click', closeDestPanel);
        }
      });
    }, 100);
  }

  async _executeHandoff(targetPlatform, targetUrl) {
    try {
      // Same free-tier metering as Save as Markdown / Save LISA-Verbatim —
      // its own 5/day bucket once the shared lifetime pool is spent. Checked
      // before any work starts so a blocked attempt doesn't waste a capture
      // + compression pass.
      const limitCheck = await this.checkFloatingLimit('handoff');
      if (!limitCheck.allowed) {
        this.showToast(limitCheck.message, true);
        this.showUpgradePrompt();
        return;
      }

      this.showToast("Preparing handoff...");
      const acm = window.__lisaACM;
      const checkpointHistory = await acm.getCheckpointHistory(); // full chain, oldest first — [] if none exist

      // Extract the live conversation: the platform's own API where LISA has
      // one (Claude, Claude Code, ChatGPT, Perplexity — acm._getApiCapture()
      // maps them), else the same LisaVParser capture Markdown export uses.
      // Without that fallback every other source platform (Gemini, Grok,
      // DeepSeek, Mistral, …) got "No messages to hand off".
      const conversation = await this._captureConversation();
      if (!conversation) {
        this.showToast("No messages to hand off", true);
        return;
      }

      const handoffFormat = (await this._getOptions()).handoffFormat;
      const safeName = (ext) => {
        const t = (conversation.title || document.title || 'handoff').normalize('NFC').replace(/[^\p{L}\p{M}\p{N} -]/gu, '').trim();
        const cut = Array.from(t).slice(0, 50).join('').trim().replace(/\s+/g, '_') || 'handoff';
        const plat = String(conversation.platform || acm._detectPlatform()).replace(/[^\p{L}\p{M}\p{N}]+/gu, '_');
        return `${cut}-lisa-${plat}.${ext}`;
      };
      if (handoffFormat === 'markdown') {
        // Options → Handoff format: Markdown. The whole conversation word for
        // word, both sides, no compression.
        const md = '> LISA context handoff: the full conversation below, word for word. Read it, then continue from where it ends.\n\n'
          + this._conversationToMarkdown(conversation);
        this.showToast("Opening new tab and transferring context...");
        const mdResult = await this._sendHandoff({
          action: 'acmHandoffToNewTab', url: targetUrl, fileContent: md, filename: safeName('md'), mimeType: 'text/markdown'
        });
        if (mdResult && mdResult.handled) return;
        if (mdResult && mdResult.success) {
          if (!limitCheck.credits) await this.incrementFloatingLimit('handoff');
          const waits = mdResult.method === 'clipboard' || mdResult.method === 'pasteIntercept';
          this.showToast(`Handoff ${waits ? 'ready — press Ctrl+V' : 'injected'} into the new tab.`);
          this._noteSuccess();
        } else {
          this.showToast("Could not auto-transfer — " + (mdResult?.error || "open the new tab and paste manually"), true);
        }
        return;
      }

      const allMessages = conversation.messages;
      const n = allMessages.length;

      const openingCount = Math.min(2, n);
      const closingCount = Math.min(4, n - openingCount);
      const opening = allMessages.slice(0, openingCount);
      const closing = closingCount > 0 ? allMessages.slice(n - closingCount) : [];
      const middleRange = allMessages.slice(openingCount, n - closingCount);

      const verbatim = m => ({ role: m.role, index: m.index, content: m.content });

      // Split the middle range around however many checkpoint messages
      // actually land inside it (zero, one, or several — the chain can be
      // any length): compress the conversation between them as usual, but
      // splice each checkpoint back in verbatim, in its real position,
      // instead of pulling it out into a side list. A message not in the
      // stored chain (e.g. the extension was uninstalled/reinstalled since
      // it was captured, wiping chrome.storage.local) is re-tested against
      // the same checkpoint-format heuristic live detection uses — the
      // checkpoint's own text is still self-identifying even when LISA's
      // memory of it isn't. A recovered checkpoint is backfilled into
      // storage so future handoffs on this conversation don't need to
      // re-detect it.
      const checkpointRawSet = new Set(checkpointHistory.map(cp => cp.raw));
      const stars = await this._getStars();
      const segments = [];
      let segmentStart = 0;
      for (let i = 0; i < middleRange.length; i++) {
        const msg = middleRange[i];
        let isCheckpoint = checkpointRawSet.has(msg.content);
        if (!isCheckpoint) {
          const recovered = acm.detectCheckpointInMessage(msg);
          if (recovered) {
            // Awaited deliberately: _storeCheckpoint does an unsynchronized
            // read-modify-write on chrome.storage.local (get history, push,
            // set). Firing multiple calls without awaiting each one would
            // let their get/set cycles interleave — a conversation with
            // several recovered checkpoints in one handoff run would race,
            // and a later write can silently clobber an earlier one before
            // it's persisted.
            await acm._storeCheckpoint(recovered);
            checkpointRawSet.add(recovered.raw);
            isCheckpoint = true;
          }
        }
        // A starred question keeps the AI's answer right after it too.
        const prev = i > 0 ? middleRange[i - 1] : null;
        const isStarred = !isCheckpoint && (this._isStarred(msg, stars) ||
          (prev && prev.role === 'user' && msg.role !== 'user' && this._isStarred(prev, stars)));
        if (isCheckpoint || isStarred) {
          const segment = middleRange.slice(segmentStart, i);
          if (segment.length > 0) segments.push({ type: 'compressed', segment });
          segments.push({ type: isCheckpoint ? 'checkpoint' : 'starred', message: msg });
          segmentStart = i + 1;
        }
      }
      const tail = middleRange.slice(segmentStart);
      if (tail.length > 0) segments.push({ type: 'compressed', segment: tail });

      // Compression metadata (anchor/semantic_anchors/session_metadata) is
      // analysis *about* a segment, not part of the conversation itself —
      // collected separately here so it can go at the very end of the
      // payload, after every real message, instead of being sandwiched
      // between the compressed messages and the verbatim closing.
      const middle = [];
      const anchors = [];
      let sessionMetadata = null;
      for (const block of segments) {
        if (block.type === 'checkpoint' || block.type === 'starred') {
          middle.push({ type: block.type, ...verbatim(block.message) });
          continue;
        }
        const segmentConversation = { ...conversation, messages: block.segment };
        const response = await chrome.runtime.sendMessage({
          action: 'compressForHandoff',
          data: segmentConversation
        });
        if (!response || !response.success) {
          this.showToast("Compression failed: " + (response?.error || "unknown error"), true);
          return;
        }
        const lean = response.lean;
        middle.push({ type: 'compressed', format: lean.format, messages: lean.messages });
        if (lean.anchor || lean.semantic_anchors) {
          anchors.push({ anchor: lean.anchor || undefined, semantic_anchors: lean.semantic_anchors || undefined });
        }
        if (!sessionMetadata && lean.session_metadata) sessionMetadata = lean.session_metadata;
      }

      const instructions = 'LISA context handoff. "opening", "middle", and "closing" are the conversation itself, in order — read them first: "opening"/"closing" are verbatim (how it started, how it ended); "middle" is an ordered array where entries with type "checkpoint" are the AI\'s own verbatim checkpoint replies from earlier in this conversation and entries with type "starred" are messages the user marked as important, verbatim (treat them as exact); entries with type "compressed" are LISA-compressed conversation in between. A "closing" entry with type "checkpoint" is the AI\'s own checkpoint reply at the very end, the newest of all. Continue from the "NEXT" section of the newest checkpoint (a "closing" one if any, else the last one in "middle"), otherwise from where "closing" leaves off. "anchors" and "session_metadata" at the end are supplementary analysis (key entities/topics), not part of the conversation flow.';

      const payload = {
        _instructions: instructions,
        platform: conversation.platform,
        title: conversation.title,
        messageCount: n,
        opening: opening.map(verbatim),
        middle,
        // A checkpoint asked for just before the handoff lands in "closing":
        // mark it, else the instructions point at an older one in "middle".
        closing: closing.map(m => (acm.detectCheckpointInMessage(m) ? { type: 'checkpoint', ...verbatim(m) } : verbatim(m))),
        anchors: anchors.length > 0 ? anchors : undefined,
        session_metadata: sessionMetadata || undefined
      };

      // Same pattern as files saved from the library: <Title>-lisa-<platform>
      // (source conversation's title and platform). Unlike the library's
      // sanitizer, letters with accents are kept (\p{L}), so a French or
      // Spanish title stays readable.
      const safeTitle = (conversation.title || document.title || 'handoff')
        .normalize('NFC').replace(/[^\p{L}\p{M}\p{N} -]/gu, '').trim();
      // Same rule as lisaSafeTitle() in shared/export-builders.js (not loaded
      // in content scripts): every script's letters + combining marks, cut at
      // whole characters.
      const safeTitleCut = Array.from(safeTitle).slice(0, 50).join('').trim().replace(/\s+/g, '_') || 'handoff';
      const safePlatform = String(conversation.platform || acm._detectPlatform()).replace(/[^\p{L}\p{M}\p{N}]+/gu, '_');
      const filename = `${safeTitleCut}-lisa-${safePlatform}.json`;
      this.showToast("Opening new tab and transferring context...");

      const injectResult = await this._sendHandoff({
        action: 'acmHandoffToNewTab',
        url: targetUrl,
        fileContent: JSON.stringify(payload, null, 2),
        filename,
        mimeType: 'application/json'
      });
      if (injectResult && injectResult.handled) return;

      if (injectResult && injectResult.success) {
        if (!limitCheck.credits) await this.incrementFloatingLimit('handoff'); // paid with a credit → don't also use a free save
        const waitsForPaste = injectResult.method === 'clipboard' || injectResult.method === 'pasteIntercept';
        const methodLabel = waitsForPaste ? 'ready — press Ctrl+V' : 'injected';
        this.showToast(`Handoff ${methodLabel} into the new tab.`);
        this._noteSuccess();
      } else {
        this.showToast("Could not auto-transfer — " + (injectResult?.error || "open the new tab and paste manually") , true);
      }
    } catch (error) {
      console.error("[LISA] Handoff error:", error);
      this.showToast("Could not prepare handoff", true);
    }
  }

  // ============================================
  // GUIDED MODAL — reused for first-time onboarding
  // ============================================

  _showGuidedModal(content, onClose) {
    const existing = document.querySelector('.lisa-guided-modal');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.className = 'lisa-guided-modal';
    overlay.style.cssText = `
      position:fixed;inset:0;background:rgba(0,0,0,0.6);
      display:flex;align-items:center;justify-content:center;
      z-index:2147483647;animation:lisa-fade-in 0.2s ease;
      font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
    `;

    const modal = document.createElement('div');
    modal.style.cssText = `
      background:#1f1f23;border:1px solid #3b82f6;border-radius:12px;
      padding:24px;max-width:400px;width:90%;color:#fafafa;
      box-shadow:0 20px 40px rgba(0,0,0,0.4);
    `;
    modal.innerHTML = content;
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        overlay.remove();
        if (onClose) onClose();
      }
    });

    return { overlay, modal };
  }

  // First-time user guide — same stepper pattern, educational focus
  showAcmGuide() {
    const { overlay, modal } = this._showGuidedModal(`
      <div style="font-size:20px;margin-bottom:8px;">🧠 Meet LISA ACM</div>
      <div style="font-size:13px;color:#9ca3af;margin-bottom:16px;line-height:1.5;">
        <strong>Active Context Management</strong> keeps your AI conversations sharp as they grow long.
      </div>
      <div style="font-size:13px;color:#d1d5db;line-height:1.8;">
        <div style="margin-bottom:8px;">
          <span style="color:#4ade80;">●</span> <strong>Health dot</strong> — shows context pressure (green → yellow → red)
        </div>
        <div style="margin-bottom:8px;">
          <span style="color:#facc15;">●</span> <strong>Checkpoint</strong> — ask the AI to summarize key decisions. Refreshes its focus for 30-40 more exchanges.
        </div>
        <div style="margin-bottom:8px;">
          <span style="color:#f87171;">●</span> <strong>Handoff</strong> — when context is strained, transfer to a fresh session with full continuity.
        </div>
      </div>
      <div style="font-size:12px;color:#6b7280;margin-top:12px;padding-top:12px;border-top:1px solid #333;">
        LISA suggests checkpoints as context grows. Set your preferred AI platforms in Settings for quick handoffs.
      </div>
      <div style="margin-top:16px;display:flex;gap:8px;justify-content:flex-end;">
        <button class="lisa-guided-next" style="padding:8px 16px;border-radius:6px;background:#2563eb;color:white;border:none;cursor:pointer;font-size:13px;font-weight:600;">Got it</button>
      </div>
    `);

    modal.querySelector('.lisa-guided-next').onclick = async () => {
      overlay.remove();
      try { await chrome.storage.sync.set({ acmGuideSeen: true }); } catch (_) {}
    };
  }

  // Rating and feedback card (0.53.4): asked once, after the 5th successful save or Handoff and at
  // least 3 days after the first one. Both choices sit side by side for everyone (no "do you like
  // it?" filter first: review gating). Later = again in 14 days; No thanks / a choice = never again.
  async _noteSuccess() {
    try {
      const st = (await chrome.storage.local.get('lisaRating')).lisaRating || { count: 0, since: Date.now(), state: 'pending' };
      st.count = (st.count || 0) + 1;
      await chrome.storage.local.set({ lisaRating: st });
      const due = st.count >= LISA_RATING_AFTER && Date.now() - (st.since || 0) >= LISA_RATING_WAIT_MS
        && (st.state === 'pending' || (st.state === 'later' && Date.now() >= (st.snoozeUntil || 0)));
      if (due) setTimeout(() => this._showRatingCard(), 3500);
    } catch (_) { /* extension reloading */ }
  }

  async _setRating(patch) {
    try {
      const st = (await chrome.storage.local.get('lisaRating')).lisaRating || { count: 0, since: Date.now() };
      await chrome.storage.local.set({ lisaRating: { ...st, ...patch } });
    } catch (_) {}
  }

  _showRatingCard() {
    if (!this.button || document.querySelector('.lisa-rate-card')) return;
    const card = document.createElement('div');
    card.className = 'lisa-rate-card';
    card.innerHTML = `
      <h4>How is LISA working for you?</h4>
      <p>A rating or a few words help a small team a lot.</p>
      <div class="lisa-rate-row">
        <button class="primary" data-r="rate">⭐ Rate LISA</button>
        <button data-r="feedback">💬 Send feedback</button>
      </div>
      <div class="lisa-rate-row" style="margin-top:6px">
        <button class="quiet" data-r="later">Later</button>
        <button class="quiet" data-r="never">No thanks</button>
      </div>`;
    document.body.appendChild(card);
    this._placeNear(card, this.button.getBoundingClientRect(), 12);
    card.style.maxHeight = '';
    card.addEventListener('click', async (e) => {
      const r = e.target.closest('button')?.dataset.r;
      if (r === 'rate') {
        window.open(LISA_CWS_REVIEWS_URL, '_blank', 'noopener');
        await this._setRating({ state: 'rated' });
        card.remove();
      } else if (r === 'later') {
        await this._setRating({ state: 'later', snoozeUntil: Date.now() + 14 * 86400000 });
        card.remove();
      } else if (r === 'never') {
        await this._setRating({ state: 'never' });
        card.remove();
      } else if (r === 'feedback') {
        card.innerHTML = `
          <h4>Send feedback</h4>
          <p>What works, what's missing, what broke: it goes straight to the people who build LISA.</p>
          <textarea maxlength="3000" placeholder="Your message"></textarea>
          <div class="lisa-rate-row"><button class="primary" data-r="send">Send</button><button class="quiet" data-r="close">Close</button></div>`;
        card.querySelector('textarea').focus();
      } else if (r === 'close') {
        await this._setRating({ state: 'later', snoozeUntil: Date.now() + 14 * 86400000 });
        card.remove();
      } else if (r === 'send') {
        const text = card.querySelector('textarea').value.trim();
        if (text.length < 3) { card.querySelector('textarea').focus(); return; }
        e.target.disabled = true;
        let res = null;
        try {
          res = await chrome.runtime.sendMessage({ action: 'lisaSendFeedback', subject: `Rating card (${location.hostname})`, message: text });
        } catch (_) {}
        if (res && res.success) {
          await this._setRating({ state: 'feedback' });
          card.remove();
          this.showToast('Thank you! Your message was sent.');
        } else {
          e.target.disabled = false;
          this.showToast(`Couldn't send: ${(res && res.error) || 'try again in a moment'}`, true);
        }
      }
    });
  }

  showToast(message, isError = false, duration = 0) {
    const existing = document.querySelector('.lisa-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = 'lisa-toast' + (isError ? ' error' : '');
    toast.textContent = message;
    document.body.appendChild(toast);
    if (this.button) {
      const side = this._placeNear(toast, this.button.getBoundingClientRect(), 12);
      toast.style.maxHeight = '';
      toast.classList.toggle('below', side.below);
      toast.classList.toggle('left', side.leftSide);
    }

    // Progress toasts ("Exporting as Markdown...", "Extracting LISA-V...")
    // stay up until the result toast replaces them — a long capture can
    // outlast a 3s timeout, and a vanished progress toast reads as failure.
    // Capped so one can never get stuck on screen.
    const isProgress = message.includes('Saving') || /(\.\.\.|…)$/.test(message.trim());
    const ms = isProgress ? 180000 : (duration || (message.length > 80 ? 5000 : 3000));
    setTimeout(() => toast.remove(), ms);
  }
  showUpgradePrompt(reason = 'limit') {
    const existing = document.querySelector('.lisa-upgrade-modal');
    if (existing) existing.remove();

    const isCredits = reason === 'no_credits';
    const title = isCredits ? '💳 Out of Credits' : '⚡ Upgrade to Pro';
    const text = isCredits
      ? 'You have no credits left. Top up to keep saving, or upgrade to Pro for unlimited saves.'
      : "You\'ve reached your free daily limit. Upgrade to Pro for unlimited saves — or start with a credit bundle from just $1.";

    const modal = document.createElement('div');
    modal.className = 'lisa-upgrade-modal';
    modal.innerHTML = `
      <div class="lisa-modal-content">
        <div class="lisa-modal-title">${title}</div>
        <div class="lisa-modal-text">${text}</div>
        <div class="lisa-modal-buttons">
          <button class="lisa-modal-btn lisa-maybe-later">Maybe Later</button>
          <button class="lisa-modal-btn lisa-buy-credits">Buy Credits from $1</button>
          <button class="lisa-modal-btn primary lisa-upgrade-now">Upgrade to Pro — $9.99/mo</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    modal.querySelector('.lisa-maybe-later').addEventListener('click', () => modal.remove());

    modal.querySelector('.lisa-upgrade-now').addEventListener('click', () => {
      window.open(`${LISA_FAB_APP_ORIGIN}/pricing`, '_blank');
      modal.remove();
    });

    modal.querySelector('.lisa-buy-credits').addEventListener('click', () => {
      window.open(`${LISA_FAB_APP_ORIGIN}/pricing#credits`, '_blank');
      modal.remove();
    });
  }
}

// ============================================
// Interface language (shared/i18n.js, loaded just before this file): only LISA's
// own elements are translated, never the chat page.
try {
  if (typeof lisaI18nInit === 'function') {
    const isOwn = (el) => el.id === 'lisa-floating-btn' || (typeof el.className === 'string' && /(^|\s)lisa-/.test(el.className));
    const startI18n = () => lisaI18nInit().then((lang) => { if (lang !== 'en') lisaWatchOwn(document.body, isOwn); });
    if (document.body) startI18n(); else document.addEventListener('DOMContentLoaded', startI18n);
  }
} catch (_) { /* never break the host page */ }

// Initialize when DOM is ready
let floatingButton;
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    floatingButton = new LISAFloatingButton();
  });
} else {
  floatingButton = new LISAFloatingButton();
}

// Pre-cache conversation when page is hidden (tab close / navigation away)
// Ensures the service worker auto-save has data even without an explicit save.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    try {
      chrome.runtime.sendMessage({ action: 'preCacheConversation' });
    } catch (_) { /* extension context may already be gone */ }
  }
});
