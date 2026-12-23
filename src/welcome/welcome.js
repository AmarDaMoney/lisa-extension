// Welcome page (0.53.7), opened once after install: "Which AI sites do you use?". One click asks Chrome for
// the chosen sites only (optional host permissions); the service worker then registers their scripts and
// adds LISA to their open tabs (permissions.onAdded). The chosen sites also become the Handoff targets
// when none were set.
(() => {
  const NEW_CHAT = {
    claude: 'https://claude.ai/new', chatgpt: 'https://chatgpt.com/', gemini: 'https://gemini.google.com/app',
    grok: 'https://grok.com/', mistral: 'https://chat.mistral.ai/chat', deepseek: 'https://chat.deepseek.com/',
    copilot: 'https://copilot.com/', perplexity: 'https://www.perplexity.ai/', huggingchat: 'https://huggingface.co/chat/',
    metaai: 'https://meta.ai/', poe: 'https://poe.com/'
  };
  const box = document.getElementById('sites');
  const enable = document.getElementById('enable');
  const msg = document.getElementById('msg');

  async function granted(site) {
    for (const o of site.origins) {
      try { if (await chrome.permissions.contains({ origins: [o] })) return true; } catch (_) {}
    }
    return false;
  }

  function chosen() {
    return [...box.querySelectorAll('input:checked')].map((i) => lisaSite(i.value)).filter(Boolean);
  }

  async function build() {
    for (const site of LISA_SITES) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = site.id;
      input.checked = await granted(site);
      input.addEventListener('change', () => { enable.disabled = !chosen().length; });
      const name = document.createElement('span');
      name.textContent = site.label;
      label.append(input, name);
      box.appendChild(label);
    }
    enable.disabled = !chosen().length;
  }

  async function showDone() {
    const open = document.getElementById('open');
    open.replaceChildren();
    for (const site of LISA_SITES) {
      if (!(await granted(site)) || !NEW_CHAT[site.id]) continue;
      const a = document.createElement('a');
      a.href = NEW_CHAT[site.id];
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = site.label.replace(/ \(.*\)$/, '');
      open.appendChild(a);
    }
    document.getElementById('pick').hidden = true;
    document.getElementById('done').hidden = false;
  }

  enable.addEventListener('click', async () => {
    const sites = chosen();
    if (!sites.length) return;
    enable.disabled = true;
    msg.textContent = '';
    let ok = false;
    try {
      ok = await chrome.permissions.request({ origins: sites.flatMap((s) => s.origins) });
    } catch (e) {
      console.debug('[LISA] Welcome: permission request failed:', e && e.message);
    }
    if (!ok) {
      msg.textContent = 'Chrome did not enable them. Try again, or skip and enable a site later.';
      enable.disabled = false;
      return;
    }
    try {
      const { acmPlatforms } = await chrome.storage.sync.get(['acmPlatforms']);
      if (!acmPlatforms || !acmPlatforms.length) {
        const ids = sites.map((s) => s.id);
        if (ids.includes('claude')) ids.push('claudecode');
        await chrome.storage.sync.set({ acmPlatforms: ids });
      }
    } catch (_) { /* Handoff targets stay as they were */ }
    showDone();
  });

  document.getElementById('skip').addEventListener('click', async () => {
    try {
      const tab = await chrome.tabs.getCurrent();
      if (tab && tab.id) return chrome.tabs.remove(tab.id);
    } catch (_) {}
    window.close();
  });

  build();
})();
