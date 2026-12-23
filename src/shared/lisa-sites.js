// LISA's AI sites: which addresses each one needs and which scripts run there (0.53.7).
// Until 0.53.6 these were the manifest's content_scripts entries, and Chrome asked for every site at install.
// Now each site is an optional host permission, asked for when the person wants LISA there; the service worker
// registers these scripts for the granted sites only (lisaSyncSites). Order inside "js" is the load order and
// matters (lisa-floating-button.js last). Loaded by the service worker, the popup and the welcome page.
// "claude" also covers Claude Code (claude.ai/code), which gets both of its entries, as before.
const LISA_SITES = [
  {
    "id": "claude",
    "label": "Claude (and Claude Code)",
    "origins": [
      "https://claude.ai/*"
    ],
    "scripts": [
      {
        "id": "claude-code",
        "matches": [
          "https://claude.ai/code/*"
        ],
        "js": [
          "src/content/lisa-progressive.js",
          "src/content/claude-code-parser.js",
          "src/shared/html-to-markdown.js",
          "src/content/lisa-v-parser.js",
          "src/shared/i18n.js",
          "src/shared/i18n/fr.js",
          "src/shared/i18n/es.js",
          "src/shared/i18n/de.js",
          "src/shared/i18n/ar.js",
          "src/shared/i18n/ru.js",
          "src/shared/i18n/zh.js",
          "src/shared/i18n/ja.js",
          "src/shared/i18n/ko.js",
          "src/content/lisa-floating-button.js"
        ]
      },
      {
        "id": "claude",
        "matches": [
          "https://claude.ai/*"
        ],
        "js": [
          "src/content/claude-api-capture.js",
          "src/content/claude-usage-report.js",
          "src/content/claude-parser.js",
          "src/content/lisa-progressive.js",
          "src/shared/html-to-markdown.js",
          "src/content/lisa-v-parser.js",
          "src/shared/conversation-id.js",
          "src/shared/checkpoint-detect.js",
          "src/content/acm-monitor.js",
          "src/shared/i18n.js",
          "src/shared/i18n/fr.js",
          "src/shared/i18n/es.js",
          "src/shared/i18n/de.js",
          "src/shared/i18n/ar.js",
          "src/shared/i18n/ru.js",
          "src/shared/i18n/zh.js",
          "src/shared/i18n/ja.js",
          "src/shared/i18n/ko.js",
          "src/content/lisa-floating-button.js"
        ]
      }
    ]
  },
  {
    "id": "chatgpt",
    "label": "ChatGPT",
    "origins": [
      "https://chatgpt.com/*"
    ],
    "scripts": [
      {
        "id": "chatgpt",
        "matches": [
          "https://chatgpt.com/*"
        ],
        "js": [
          "src/content/chatgpt-api-capture.js",
          "src/content/chatgpt-parser.js",
          "src/content/lisa-progressive.js",
          "src/shared/html-to-markdown.js",
          "src/content/lisa-v-parser.js",
          "src/shared/conversation-id.js",
          "src/shared/checkpoint-detect.js",
          "src/content/acm-monitor.js",
          "src/shared/i18n.js",
          "src/shared/i18n/fr.js",
          "src/shared/i18n/es.js",
          "src/shared/i18n/de.js",
          "src/shared/i18n/ar.js",
          "src/shared/i18n/ru.js",
          "src/shared/i18n/zh.js",
          "src/shared/i18n/ja.js",
          "src/shared/i18n/ko.js",
          "src/content/lisa-floating-button.js"
        ]
      }
    ]
  },
  {
    "id": "gemini",
    "label": "Gemini",
    "origins": [
      "https://gemini.google.com/*"
    ],
    "scripts": [
      {
        "id": "gemini",
        "matches": [
          "https://gemini.google.com/*"
        ],
        "js": [
          "src/content/gemini-parser.js",
          "src/content/lisa-progressive.js",
          "src/shared/html-to-markdown.js",
          "src/content/lisa-v-parser.js",
          "src/shared/conversation-id.js",
          "src/shared/checkpoint-detect.js",
          "src/content/acm-monitor.js",
          "src/shared/i18n.js",
          "src/shared/i18n/fr.js",
          "src/shared/i18n/es.js",
          "src/shared/i18n/de.js",
          "src/shared/i18n/ar.js",
          "src/shared/i18n/ru.js",
          "src/shared/i18n/zh.js",
          "src/shared/i18n/ja.js",
          "src/shared/i18n/ko.js",
          "src/content/lisa-floating-button.js"
        ]
      }
    ]
  },
  {
    "id": "grok",
    "label": "Grok",
    "origins": [
      "https://grok.com/*"
    ],
    "scripts": [
      {
        "id": "grok",
        "matches": [
          "https://grok.com/*"
        ],
        "js": [
          "src/content/grok-parser.js",
          "src/content/lisa-progressive.js",
          "src/shared/html-to-markdown.js",
          "src/content/lisa-v-parser.js",
          "src/shared/conversation-id.js",
          "src/shared/checkpoint-detect.js",
          "src/content/acm-monitor.js",
          "src/shared/i18n.js",
          "src/shared/i18n/fr.js",
          "src/shared/i18n/es.js",
          "src/shared/i18n/de.js",
          "src/shared/i18n/ar.js",
          "src/shared/i18n/ru.js",
          "src/shared/i18n/zh.js",
          "src/shared/i18n/ja.js",
          "src/shared/i18n/ko.js",
          "src/content/lisa-floating-button.js"
        ]
      }
    ]
  },
  {
    "id": "mistral",
    "label": "Mistral",
    "origins": [
      "https://chat.mistral.ai/*"
    ],
    "scripts": [
      {
        "id": "mistral",
        "matches": [
          "https://chat.mistral.ai/*"
        ],
        "js": [
          "src/content/mistral-parser.js",
          "src/content/lisa-progressive.js",
          "src/shared/html-to-markdown.js",
          "src/content/lisa-v-parser.js",
          "src/shared/conversation-id.js",
          "src/shared/checkpoint-detect.js",
          "src/content/acm-monitor.js",
          "src/shared/i18n.js",
          "src/shared/i18n/fr.js",
          "src/shared/i18n/es.js",
          "src/shared/i18n/de.js",
          "src/shared/i18n/ar.js",
          "src/shared/i18n/ru.js",
          "src/shared/i18n/zh.js",
          "src/shared/i18n/ja.js",
          "src/shared/i18n/ko.js",
          "src/content/lisa-floating-button.js"
        ]
      }
    ]
  },
  {
    "id": "deepseek",
    "label": "DeepSeek",
    "origins": [
      "https://chat.deepseek.com/*"
    ],
    "scripts": [
      {
        "id": "deepseek",
        "matches": [
          "https://chat.deepseek.com/*"
        ],
        "js": [
          "src/content/deepseek-parser.js",
          "src/content/lisa-progressive.js",
          "src/shared/html-to-markdown.js",
          "src/content/lisa-v-parser.js",
          "src/shared/conversation-id.js",
          "src/shared/checkpoint-detect.js",
          "src/content/acm-monitor.js",
          "src/shared/i18n.js",
          "src/shared/i18n/fr.js",
          "src/shared/i18n/es.js",
          "src/shared/i18n/de.js",
          "src/shared/i18n/ar.js",
          "src/shared/i18n/ru.js",
          "src/shared/i18n/zh.js",
          "src/shared/i18n/ja.js",
          "src/shared/i18n/ko.js",
          "src/content/lisa-floating-button.js"
        ]
      }
    ]
  },
  {
    "id": "copilot",
    "label": "Copilot",
    "origins": [
      "https://copilot.microsoft.com/*",
      "https://copilot.com/*",
      "https://www.copilot.com/*"
    ],
    "scripts": [
      {
        "id": "copilot",
        "matches": [
          "https://copilot.microsoft.com/*",
          "https://copilot.com/*",
          "https://www.copilot.com/*"
        ],
        "js": [
          "src/content/copilot-parser.js",
          "src/content/lisa-progressive.js",
          "src/shared/html-to-markdown.js",
          "src/content/lisa-v-parser.js",
          "src/shared/conversation-id.js",
          "src/shared/checkpoint-detect.js",
          "src/content/acm-monitor.js",
          "src/shared/i18n.js",
          "src/shared/i18n/fr.js",
          "src/shared/i18n/es.js",
          "src/shared/i18n/de.js",
          "src/shared/i18n/ar.js",
          "src/shared/i18n/ru.js",
          "src/shared/i18n/zh.js",
          "src/shared/i18n/ja.js",
          "src/shared/i18n/ko.js",
          "src/content/lisa-floating-button.js"
        ]
      }
    ]
  },
  {
    "id": "perplexity",
    "label": "Perplexity",
    "origins": [
      "https://*.perplexity.ai/*"
    ],
    "scripts": [
      {
        "id": "perplexity-main",
        "matches": [
          "https://*.perplexity.ai/*"
        ],
        "js": [
          "src/content/perplexity-api-main.js"
        ],
        "world": "MAIN"
      },
      {
        "id": "perplexity",
        "matches": [
          "https://*.perplexity.ai/*"
        ],
        "js": [
          "src/content/perplexity-api-capture.js",
          "src/content/perplexity-parser.js",
          "src/content/lisa-progressive.js",
          "src/shared/html-to-markdown.js",
          "src/content/lisa-v-parser.js",
          "src/shared/conversation-id.js",
          "src/shared/checkpoint-detect.js",
          "src/content/acm-monitor.js",
          "src/shared/i18n.js",
          "src/shared/i18n/fr.js",
          "src/shared/i18n/es.js",
          "src/shared/i18n/de.js",
          "src/shared/i18n/ar.js",
          "src/shared/i18n/ru.js",
          "src/shared/i18n/zh.js",
          "src/shared/i18n/ja.js",
          "src/shared/i18n/ko.js",
          "src/content/lisa-floating-button.js"
        ]
      }
    ]
  },
  {
    "id": "huggingchat",
    "label": "HuggingChat",
    "origins": [
      "https://huggingface.co/chat/*"
    ],
    "scripts": [
      {
        "id": "huggingchat",
        "matches": [
          "https://huggingface.co/chat/*"
        ],
        "js": [
          "src/shared/html-to-markdown.js",
          "src/content/huggingchat-parser.js",
          "src/content/lisa-progressive.js",
          "src/content/lisa-v-parser.js",
          "src/shared/conversation-id.js",
          "src/shared/checkpoint-detect.js",
          "src/content/acm-monitor.js",
          "src/shared/i18n.js",
          "src/shared/i18n/fr.js",
          "src/shared/i18n/es.js",
          "src/shared/i18n/de.js",
          "src/shared/i18n/ar.js",
          "src/shared/i18n/ru.js",
          "src/shared/i18n/zh.js",
          "src/shared/i18n/ja.js",
          "src/shared/i18n/ko.js",
          "src/content/lisa-floating-button.js"
        ]
      }
    ]
  },
  {
    "id": "metaai",
    "label": "Meta AI",
    "origins": [
      "https://meta.ai/*"
    ],
    "scripts": [
      {
        "id": "metaai",
        "matches": [
          "https://meta.ai/*"
        ],
        "js": [
          "src/shared/html-to-markdown.js",
          "src/content/metaai-parser.js",
          "src/content/lisa-progressive.js",
          "src/content/lisa-v-parser.js",
          "src/shared/conversation-id.js",
          "src/shared/checkpoint-detect.js",
          "src/content/acm-monitor.js",
          "src/shared/i18n.js",
          "src/shared/i18n/fr.js",
          "src/shared/i18n/es.js",
          "src/shared/i18n/de.js",
          "src/shared/i18n/ar.js",
          "src/shared/i18n/ru.js",
          "src/shared/i18n/zh.js",
          "src/shared/i18n/ja.js",
          "src/shared/i18n/ko.js",
          "src/content/lisa-floating-button.js"
        ]
      }
    ]
  },
  {
    "id": "poe",
    "label": "Poe",
    "origins": [
      "https://poe.com/*"
    ],
    "scripts": [
      {
        "id": "poe",
        "matches": [
          "https://poe.com/*"
        ],
        "js": [
          "src/shared/html-to-markdown.js",
          "src/content/poe-parser.js",
          "src/content/lisa-progressive.js",
          "src/content/lisa-v-parser.js",
          "src/shared/conversation-id.js",
          "src/shared/checkpoint-detect.js",
          "src/content/acm-monitor.js",
          "src/shared/i18n.js",
          "src/shared/i18n/fr.js",
          "src/shared/i18n/es.js",
          "src/shared/i18n/de.js",
          "src/shared/i18n/ar.js",
          "src/shared/i18n/ru.js",
          "src/shared/i18n/zh.js",
          "src/shared/i18n/ja.js",
          "src/shared/i18n/ko.js",
          "src/content/lisa-floating-button.js"
        ]
      }
    ]
  }
];

// The site an address belongs to (an id from LISA_SITES), or null.
function lisaSiteForUrl(url) {
  let u;
  try { u = new URL(url); } catch (_) { return null; }
  if (u.protocol !== 'https:') return null;
  const h = u.hostname, p = u.pathname;
  if (h === 'claude.ai') return 'claude';
  if (h === 'chatgpt.com') return 'chatgpt';
  if (h === 'gemini.google.com') return 'gemini';
  if (h === 'grok.com') return 'grok';
  if (h === 'chat.mistral.ai') return 'mistral';
  if (h === 'chat.deepseek.com') return 'deepseek';
  if (h === 'copilot.microsoft.com' || h === 'copilot.com' || h === 'www.copilot.com') return 'copilot';
  if (h === 'perplexity.ai' || h.endsWith('.perplexity.ai')) return 'perplexity';
  if (h === 'huggingface.co' && (p === '/chat' || p.startsWith('/chat/'))) return 'huggingchat';
  if (h === 'meta.ai') return 'metaai';
  if (h === 'poe.com') return 'poe';
  return null;
}

function lisaSite(id) {
  return LISA_SITES.find((s) => s.id === id) || null;
}

// Handoff targets (acmPlatforms ids) -> the site whose permission they need.
function lisaSiteForPlatform(platform) {
  return platform === 'claudecode' ? 'claude' : (lisaSite(platform) ? platform : null);
}
