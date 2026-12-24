# LISA — Chrome Extension

> **Semantic compression for AI conversations.** Export from 12 AI platforms. Premium features include cloud sync and integrity verification.

## Project overview

LISA is a Chrome Extension (Manifest V3) that captures, compresses, and exports AI conversations from 12 platforms: Claude, ChatGPT, Gemini, Grok, Mistral, DeepSeek, Copilot, Perplexity, HuggingChat, Meta AI, Poe, and Claude Code. It uses semantic compression (SAT-chain) to reduce conversation size while preserving meaning. Premium tier adds cloud sync, integrity hashing, and license key management via a Railway-hosted backend.

**Version:** Check `manifest.json` → `"version"` for current.
**Owner:** Amar (dahmani.amar.trad@gmail.com)
**Repo:** AmarDaMoney/lisa-extension

## Architecture

```
manifest.json                    ← MV3 manifest; no content_scripts since 0.53.7 (AI sites are optional)
src/
  background/
    service-worker.js            ← Core engine (~1900 lines): LISACompressor, SnapshotManager,
                                   license/subscription logic, message handlers, export builders
  content/
    lisa-progressive.js          ← MutationObserver-based live capture for all 12 platforms
    lisa-floating-button.js      ← FAB UI overlay with action menu (export, settings, etc.)
    lisa-v-parser.js             ← V-format parser (~1800 lines) — deep semantic extraction
    acm-monitor.js               ← ACM Phase 1: message/token counting, context health (WIP)
    claude-parser.js             ← Platform-specific DOM parsers (one per platform)
    chatgpt-parser.js
    gemini-parser.js
    grok-parser.js
    mistral-parser.js
    deepseek-parser.js
    copilot-parser.js
    perplexity-parser.js
    huggingchat-parser.js
    metaai-parser.js
    poe-parser.js
    claude-code-parser.js
    universal-parser.js          ← Fallback parser for unsupported platforms
    claude-api-capture.js        ← Network intercept for Claude streaming responses
    chatgpt-api-capture.js       ← Network intercept for ChatGPT streaming responses
    perplexity-api-capture.js    ← Network intercept for Perplexity
    perplexity-api-main.js       ← Perplexity MAIN world script (separate content_script entry)
  popup/
    popup.html                   ← Extension popup UI
    popup.js                     ← Popup logic (~2600 lines): tabs, export, settings, license
    popup.css                    ← Popup styles
    success.html                 ← Post-purchase redirect
  shared/
    html-to-markdown.js          ← HTML→Markdown converter used by content scripts
    export-builders.js           ← Export format builders (JSON, Markdown, etc.)
    snapshot-shim.js             ← Shared snapshot schema (loaded first by service worker)
    lisa-sites.js                ← LISA_SITES: each AI site, its addresses and its scripts in load order (0.53.7)
  welcome/
    welcome.html/.js/.css        ← Opened once after install: "Which AI sites do you use?" (0.53.7)
public/
  icon16.png, icon48.png, icon128.png
```

## Key patterns

### Content script load order matters
Each platform's entry in `LISA_SITES` (`src/shared/lisa-sites.js`; the manifest's content_scripts until 0.53.6) loads scripts in order. The typical sequence is:
1. API capture script (if applicable — Claude, ChatGPT, Perplexity)
2. Platform-specific parser
3. `lisa-progressive.js` (live capture via MutationObserver)
4. `html-to-markdown.js`
5. `lisa-v-parser.js`
6. `acm-monitor.js`
7. `lisa-floating-button.js` (must be last — depends on others)

### Message passing
Content scripts ↔ service worker communication uses `chrome.runtime.sendMessage` / `chrome.runtime.onMessage`. Key actions:
- `parserReady` — parser loaded and ready
- `exportConversation` — trigger export
- `acm_getMonitorStatus` / `acm_checkpoint` — ACM status queries
- License/subscription management messages

### Storage
- `chrome.storage.local` — conversation data, snapshots, ACM state, license info
- `chrome.storage.sync` — user preferences, settings, ACM thresholds
- Snapshot keys follow `lisaSnapshotsIndex` pattern in service worker

### Platform detection
Parsers detect their platform via `window.location.hostname`. Each parser exports a `parse()` function that returns a standardized conversation object. The `_getConversationId()` pattern extracts conversation IDs from URL paths.

### No build system
This is a raw Chrome extension — no bundler, no transpiler. All JS is vanilla ES2020+. Just load the unpacked extension folder in Chrome.

## Engineering principles

- **Never break existing parsers.** When modifying shared code (lisa-progressive.js, service-worker.js), verify all 12 platform parsers still work.
- **Test on claude.ai first** — it's the primary platform and most complex (streaming API capture + DOM parsing).
- **Keep content scripts lightweight.** Heavy processing belongs in the service worker.
- **WeakSet for DOM deduplication** — never use hash computation on DOM nodes; WeakSet is O(1) and GC-friendly.
- **Fail silently in content scripts.** Wrap chrome.storage and chrome.runtime calls in try/catch — the extension must not break the host page.
- **Respect load order** in the `LISA_SITES` entries (`src/shared/lisa-sites.js`).

## Ways of working

- **Branch strategy:** `main` is the release branch (pushed to Chrome Web Store). Feature work goes on `feature/*` branches.
- **Version bumps:** Update `manifest.json` → `"version"` field. Follow semver-ish: patch for fixes, minor for features. Keep it at the *next unreleased* Chrome Web Store version — don't bump per commit (e.g. CWS has 0.52.9 → stay on 0.53.0 until that ships).
- **0.53.7 live in the Chrome Web Store since 2026-12-24** (`main` fast-forwarded, backend `/api/version` 0.53.7; built and uploaded 2026-12-23; store "What's new" paragraph in 9 languages: `docs/CWS_WHATSNEW_0.53.7.md`; Shield page and backend CORS deployed): AI sites asked for one at a time** (users found the install request too
  much: 18 addresses + downloads + notifications). Details, tests and the upload steps: `docs/CWS_0.53.7.md`. The AI
  sites are `optional_host_permissions`; their scripts are registered by the service worker for the granted sites only
  (`lisaSyncSites`, from `LISA_SITES`; on install/start/`permissions.onAdded|onRemoved`; open tabs get LISA at once,
  `lisaInjectOpenTabs`). Granting: welcome page after install (`src/welcome/`), popup banner "Enable LISA on <site>"
  (`showSiteEnableBanner`), Settings → 🌐 AI sites (`loadSiteList`). `notifications` is optional (asked with the Gateway
  warnings; `chrome.notifications` is undefined until granted, so guard every use); right-click results show as a card
  on the page (`showNotification(title, msg, tab)` via activeTab). No `downloads`: popup = link download, right-click
  save = from the page. LISA's backend hosts are gone from the manifest (the backend's CORS allows the store id;
  unpacked copies need the backend to allow their id). Shield: `externally_connectable`, the Shield page asks
  (`onMessageExternal` `shieldHandoffTake`); `shield-bridge.js` removed. Handoff to a site not enabled: the worker
  answers `needsPermission`, the FAB copies the handoff, then `openOnly` opens the tab. Update from 0.53.6 (tested):
  the 8 sites that were host permissions stay granted; HuggingChat, Meta AI, Poe (content-script only) are lost and
  offered back once in the popup (`lisaReenableSites`, `lisaCheckLostSites`).
- **0.53.5 live in the Chrome Web Store (approved ~2026-12-05; `main` fast-forwarded to 5c35cd2 on 2026-12-12; backend
  `/api/version` was never set to it). **0.53.6 live since 2026-12-13** (`main` fast-forwarded, backend `/api/version` 0.53.6 deployed). Claude usage → LISA Gateway** (opt-in, Settings → "📊 LISA Gateway", `gatewayUsageReport`
  in chrome.storage.sync, needs a `licenseKey`). `src/content/claude-usage-report.js` (claude.ai/* entry) reads claude.ai's
  own `/api/organizations/<org>/usage` (`five_hour`, `seven_day`, `seven_day_<model>`: `{utilization, resets_at}`) every
  10 min while a claude.ai tab is visible, and the service worker (`lisaReportClaudeUsage`) posts the percentages to
  the gateway's `POST /v1/usage/auto` with `X-License-Key` (`LISA_GATEWAY_ORIGINS`: gateway.sat-chain.com, then the
  Railway address; both in the CSP connect-src, no host permission: the gateway allows extension origins by CORS).
  Unchanged values are not resent for 30 min; last result in `lisaUsageLast` (chrome.storage.local) for the popup.
  Console: `[LISA] Claude usage: …`. Confirmed live by Amar 2026-12-04 (five_hour 30%, seven_day 18% → sent).
  **Warnings** (`lisaUsageAlerts` in the service worker, setting `gatewayUsageAlerts`, on unless false): every report's
  answer carries the gateway's forecast per limit (green / yellow = runs out before the reset / red = within 24 h /
  blocked). From 50% used (or blocked; early bursts make the pace look alarming): toolbar badge "!" (amber/red, title =
  the warning; `lisaUsageBadge` in storage.local with the limit's reset time, restored on worker start, cleared after
  the reset), and once per level per period (`lisaUsageAlerted`, key `<auto key>|<resets_at>`) a desktop notification
  (`notifications` was already a permission; click opens the gateway) and a card at the top right of the claude.ai page
  (`#lisa-usage-alert` in claude-usage-report.js; amber hides after 30 s, red stays). Texts built in the worker with
  `lisaT` (strings + 2 patterns in every language file).
  Upload ready 2026-12-04: `LISA_CHANGELOG['0.53.5']` (one line, in every language file), store text
  `docs/CWS_DESCRIPTION_0.53.5.txt` (also drops backend features removed 2026-11-08: GLiNER/fastcoref, salience
  routing, entity aliasing, search by meaning), one PRIVACY sentence added to every `docs/cws-listings/*.txt`.
  No new permission (CSP connect-src only). Privacy policy section 4.5 is on the backend branch, not deployed.
  **After the 0.53.5 upload (2026-12-12, not in the submitted package):** the version shown in the popup header and
  written into exports was typed by hand ("0.53.4" in five places, so 0.53.5 showed v0.53.4); all now read
  `chrome.runtime.getManifest().version` (`LISA_VERSION` in the service worker). The Gateway settings: the warnings box is
  indented under the report box (it needs the report) and long labels wrap beside their box (`.gateway-option`). **0.53.6 (2026-12-12, package built)** = those two fixes; "What's new" now shows the lists of
  every version since the one the user had (0.53.4 → 0.53.6 still shows 0.53.5's Gateway line); no list of its own.
- **0.53.4 live in the Chrome Web Store since 2026-11-21** (`main` fast-forwarded, backend `/api/version` = 0.53.4): the floating button is **compact** (a 44 px icon, "Export to LISA" slides
  out on hover) and **draggable** (a move under 6 px is still a click; `lisaFabPos` in chrome.storage.local per hostname,
  `{right,bottom}` on the right half of the window, `{left,bottom}` on the left half so the icon stays put when the label
  opens; default 112 px up, above most chat inputs: the pill used to cover the Send button, Amar). Menus, panels, the
  Handoff list, toasts and the rating card open next to it toward the side with room (`_placeNear()`). **Rating card**
  (`_noteSuccess()` on Markdown/LISA-V saves and Handoffs; `lisaRating` in chrome.storage.local): once, after the 5th
  success and 3+ days after the first; ⭐ Rate LISA (store reviews page) and 💬 Send feedback side by side for everyone
  (no review gating); Later = 14 days, No thanks = never. Feedback goes through the service worker (`lisaSendFeedback`,
  content scripts can't reach the backend: CORS) to the backend's `/api/feedback` (contact@sat-chain.com; 5/hour per IP,
  escaped). Popup footer: "⭐ Rate LISA" next to "Feedback".
- **0.53.3 live in the Chrome Web Store since 2026-10-28** (Handoff resumes from the newest checkpoint, Perplexity capture via `x-pplx-account`, no ☆ while the button is hidden; `main` fast-forwarded). **0.53.2 (live 2026-10-27, with the 9 localized listings):** floating menu starts with
  "📤 Export & compress…" (service worker `openPopupForExport`: leaves `lisaPendingExport` {tabId, at} in
  `chrome.storage.session` and calls `chrome.action.openPopup`; the popup starts the export within 60 s, else the
  page says "click the LISA icon"); popup section **"On this page"** (`#pageActions`) runs the floating button's
  actions through `lisaPageAction` messages (shown only while the button is hidden, so hiding loses nothing;
  the popup copies the checkpoint prompt and lists Handoff targets itself); panels anchor via `_anchorRect()` when
  the button is hidden. The checkpoint prompt (`_checkpointPrompt()`, one copy) asks for the conversation's
  language with the section labels kept in English (checkpoint-detect.js reads them).
  **Inline ☆** (all 12 platforms; `setupInlineStars()` in the FAB): questions and answers (a starred question
  keeps the AI's answer after it). Pointing anywhere on a message (mousemove, throttled 50 ms) shows one LISA-owned
  button in <body> at the top right corner of the message's *text* (`textBox`: union of its text nodes, never the
  container's box: Claude Code's full-width rows put it at the window edge, Gemini's answer container far to the left),
  the chat's own elements never changed. No ☆ while the floating button is hidden (`consider()` checks `this.button`; `removeButton()` hides a shown star; 0.53.3, Amar). It stays while the pointer is on the message or the star and hides 1 s after
  it leaves; it never sticks to the window: when the message's top leaves the screen it hides, and 150 ms after a
  scroll the element under the pointer is checked again (Amar 2026-10-25, after trying a top-80-px-only zone: it felt
  like hunting for the star). Text-matched platforms remember each hovered element's message (WeakMap, 15 s) and
  search while the pointer moves (no wait for a pause); the API messages are prefetched 1.5 s after load.
  `_inlineStarTarget()` holds the per-platform selectors. It stores a probe `p:<u|a>:<letters and digits of the
  message's first paragraph>` (max 120): a message is starred when the role matches and its text contains the probe
  (`_isStarred()` in the FAB = `lisaStarredIndexes()` in export-builders.js; keep identical). Selectors confirmed on
  stand-in pages; live-confirmed by Amar on all 12 platforms (Claude, DeepSeek, Grok, Gemini, ChatGPT 2026-10-25; the other 7 on 2026-10-28). ChatGPT's page (live
  2026-10-25) has no `[data-message-author-role]` and no `article[data-turn]`, so there the ☆ finds the message by
  its text (`_inlineStarTargetByText`): the API messages (`_inlineStarMessages`, cached 20 s), walk up from the
  hovered node to the largest element holding exactly one message; it stores that message's `_starKey` (exact match
  in exports, since exports read the same API). The same text finder serves Claude Code and Perplexity (API
  capture, no usable markup); the other platforms use page selectors from their parsers. Growing a found message's
  box stops at the first box holding any other message's text. Only an element with a box under the pointer counts
  (ChatGPT's display:contents wrappers put the star at 0,0 before). A message found by its text is often a full-width row, so the star is placed by the box of its text (30 px right of it), not the row (Claude Code: it sat at the window's far edge, 2026-10-25). A box taller than 85% of the window never counts
  (Claude Code: a whole panel once held "one message" and the star sat over its close button); pointing at a
  button/link outside the message or clicking anywhere else hides the star. Gemini capture strips its screen-reader labels ("You said", "Gemini said",
  "Show thinking", FR/ES/DE) wherever they start a block (`geminiPrefix` in lisa-v-parser.js).
  **Stars** (★ in "Choose messages"; right-click a selection → "⭐ Keep this message word for word" (service worker
  `star-message` menu → `lisaPageAction` `star-selection`, the FAB finds the message containing the text; the
  "⭐ Keep last AI reply" menu item was removed 2026-10-25, the inline ☆ covers it); a starred user message also keeps the AI reply right
  after it: `lisaStarredIndexes()`, and the same rule inline in the FAB's Handoff): kept word for word in compressed exports (`buildLeanExport` option
  `starredKeys`: `starred: true` on the message, or `starred_messages` when the turns don't line up, as with AI
  Compress) and in Handoff (`middle` entries of type `starred`). Stored per conversation in
  `chrome.storage.local` `lisa-stars-<conversationId>` as `lisaStarKey()` fingerprints (role + FNV-1a of the
  text's lowercase letters and digits only, so formatting never changes it; the FAB's `_starKey()` is an inline copy: keep them identical).
  **Interface languages** (`src/shared/i18n.js` + one file per language in `src/shared/i18n/`: fr, es, de,
  ar, ru, zh, ja, ko; Arabic is right-to-left via `LISA_RTL_LANGUAGES`; no Hebrew (Amar's decision, 2026-10-25); machine-written, a native speaker
  should review each before it is advertised):
  texts are keyed by their English wording (whitespace collapsed) plus regex `patterns` for texts with numbers;
  nothing in popup.js or the FAB calls a translate function. The popup (`popup-i18n.js`) translates the whole
  page as it appears and changes (MutationObserver) and wraps alert/confirm; content scripts translate only
  LISA's own elements (`lisaWatchOwn`: `#lisa-floating-btn` and `.lisa-*` children of body), never the chat
  page. Setting: Settings → Interface language (`uiLanguage` in chrome.storage.sync: auto = browser language).
  A new or changed English UI text needs its entry in each language file, or it shows in English. Mark user
  content `data-lisa-no-translate` (conversation titles). Adding a language: copy fr.js, add it to popup.html, the service worker's `importScripts`
  and before lisa-floating-button.js in every `LISA_SITES` entry and in `src/welcome/welcome.html`.
- **Free model (Amar, 2026-10-25; ships in 0.53.2):** everything that runs in the browser is free and unlimited
  (Markdown, LISA-V, local compression, Handoff, checkpoints, ☆): `checkUsageLimits` (popup) and `checkFloatingLimit`
  (FAB) always allow, nothing counts (`updateUsageStats`, `incrementFloatingLimit`, `decrementFreePool` are no-ops;
  the old 100 welcome pool / 5 a day / 1 credit per local action are gone). Credits pay only for AI (AI Compress,
  Nexus, Shield), charged by the backend. **Without a key** (no `licenseKey` with `isPayg` or `userTier: premium`):
  the library holds 25 conversations (`LISA_FREE_LIBRARY_LIMIT`, `lisaHasKey()` in service-worker.js; a new version of
  a saved conversation is always allowed; nothing is ever deleted; a full library throws `LIBRARY_FULL` and the FAB
  downloads the file instead), and Choose messages / Options open a "Free key needed" panel (`_requireKey()` in the
  FAB, link https://shield.sat-chain.com/app#get-key). Any valid key unlocks both, whatever its balance. **Early adopters** (updated from a version before 0.53.2:
  `lisaMarkEarlyAdopter()` on `onInstalled` sets `lisaEarlyAdopter` in chrome.storage.sync) keep both without a key
  (Amar, 2026-10-25: nobody who was there first loses anything). Backend side:
  a key at 0 credits keeps the free Nexus compression (1 a day).
- **0.53.2 upload:** store text `docs/CWS_DESCRIPTION_0.53.2.txt` (the "NEW in v0.53.2" section on top). Package = manifest.json +
  `src/` + `public/` + `_locales/` only (never server/, eval/, docs/, node_modules/). After upload, fast-forward `main` to the branch.
  Store name and summary are localized from 0.53.2: manifest `__MSG_extName__` / `__MSG_extDescription__`,
  `_locales/<lang>/messages.json` (en, fr, es, de, ar, ru, zh_CN, ja, ko; 75 / 132 characters). Localized store
  descriptions: `docs/cws-listings/` (README = paste steps).
- **"What's new" after an update:** `LISA_CHANGELOG` in service-worker.js, keyed by exact version; a version without
  a list shows nothing (until 0.53.2 one stale hard-coded list showed on every minor update). Write the list for the
  version you ship; each line needs its entry in the language files. The "vX available" banner reads the backend's
  `/api/version` (= the version live in the store).
- **0.53.1 (in the store 2026-10-25 to 2026-10-27):** 0.53.1 = compressed
  export fixes (system notices labelled, assistant changes kept, compound entities, checkpoint sections parsed
  into the anchor; see "Compressed export anchor" below).
- **0.53.0 (submitted to the CWS, in review as of 2026-10-23):** backend domains, Inference Shield hand-off, floating-button advanced mode, Merkle fix. Popup header: the neon-L logo (54 px, `public/logo.png`), "LISA" over "Your AI Chat Exporter / Library", and **? Help / ⚙ Settings** at the top right (moved from the footer, which scrolls away under the library); badges and version on the second row. Toolbar/store icons (`public/icon16/48/128.png`) stay the previous LISA icon (Amar's choice); only the popup logo is the neon L, on the logo's deep-indigo header. Toasts are compact bubbles above the floating button (max 300 px wide, wrap onto several lines). Before the CWS upload: Amar tests unpacked against the live backend, then fast-forward `main`. Listing text: `docs/CWS_LISTING_0.53.0.md`. Until the review passes, the 0.52.9 in the store calls the old Railway address, which stays working as a fallback (never remove it from the backend while 0.52.9 users exist).
- **Keep `main` and `feature/acm` in sync:** after every push to `feature/acm`, fast-forward `main` to it (`git merge --ff-only`) and push `main`. Never force-push either.
- **Connectors cost tokens (Amar, 2026-10-25, restated 2026-10-27):** before using one (Firecrawl, Stripe, Railway, Resend, WordPress, OpenSEO, Gmail…), say what you want to check and why. If Amar can do it in a minute or so (open a page, a DevTools request, a dashboard value), hand it to him and wait for his report: he likes being involved. Use the connector yourself only when the task is complex, long, or something he can't or doesn't want to do.
- **Commits:** Descriptive messages. Reference the platform name if the change is platform-specific.
- **Testing:** Load unpacked in Chrome, test on the target AI platform. No automated test suite currently.

## Common tasks

### Adding a new AI platform
1. Create `src/content/{platform}-parser.js` following existing parser patterns
2. Add the site to `LISA_SITES` (`src/shared/lisa-sites.js`: addresses + scripts in load order) and to `lisaSiteForUrl()` there
3. Add platform detection to `lisa-progressive.js` `_getMessageSelector()` and `_getConversationId()`
4. Add platform detection to `acm-monitor.js` (same two methods)
5. If the platform uses streaming, add an API capture script
6. Add its addresses to `optional_host_permissions` in manifest.json (never `host_permissions`: that warns at install), and to the welcome page's `NEW_CHAT`

### Modifying the floating button
Edit `src/content/lisa-floating-button.js`. The button HTML, CSS, and JS are all in this one file. The ACM dot is inside the button element.

### Export format changes
Export logic lives in `src/background/service-worker.js` (LISACompressor class) and `src/shared/export-builders.js`.

**Compressed export anchor** (`generateSemanticAnchor`): fields are only ever added, never renamed.
- Platform notices delivered as user turns (Claude Code "Stop hook feedback", `<system-reminder>`,
  task notifications, "[Request interrupted…") get role `system` (`lisaExportRole()` in
  export-builders.js; Markdown tag `S:`), never `user`; counted as `message_count.system`.
- `changes`: what the assistant changed, where and to what value (`extractActions`: change verb in
  action position + a target such as `NAME=value`, a backticked identifier, a file or a commit;
  proposals/conditionals excluded; secrets masked by `redactSecrets`). Also appended to that turn's
  summary as "Changed: …" when the summary dropped it.
- A LISA checkpoint reply (CURRENT STATE / … / NEXT, `checkpoint-detect.js`) is parsed into the anchor
  instead of guessed: `checkpoint` {current_state, objective, key_context, next}, `decisions`, `open`,
  `resolutions` (RESOLVED), `follow_ups` (NEXT), `constraints` (checkpoint first, then the user's own
  rules). Latest checkpoint wins per section; earlier ones fill empty sections.
- Constraints are also read clause by clause from the raw user turns (rules stated up front).
- key_entities keep compound names whole ("SAT-CHAIN LLC", "SHA-256"), never license keys, and drop
  generic tokens (`ANCHOR_GENERIC_ENTITIES` / `ANCHOR_GENERIC_CONCEPTS`).
- Check with `node eval/run.js` (ratios) and by diffing anchors on `eval/corpus/*`.

### Backend/API
The backend (lisa-web-backend on Railway) answers on our own domains: API calls go to
`https://api.sat-chain.com` and the Nexus pages people open (pricing, app, payment success) are
`https://nexus.sat-chain.com`. Extension pages take both from `LISA_API_ORIGIN` / `LISA_APP_ORIGIN`
in `src/stripe/stripe-config.js`; the floating button (a content script) has its own
`LISA_FAB_API_ORIGIN` / `LISA_FAB_APP_ORIGIN`. The old `lisa-web-backend-production.up.railway.app`
stays in host_permissions and the CSP as a fallback. The CSP in manifest.json must allow connect-src
to every backend domain. License validation, subscription management, and cloud sync go through it.

## Active development

### ACM (Active Context Management)
Branch: `feature/acm`. Concept: keep AI conversations coherent as they grow
long, without requiring a handoff to a fresh conversation until the user
actually chooses one. Three layers — Monitor → Extend → Inject — all built
and working; Inject still has open edges (see below). No separate spec
doc — this section is the current source of truth; earlier inspiration
docs (an ACM spec/product doc, a "Phoenix" rebirth spec) were never
committed to the repo and have since been substantially superseded by
real testing and iteration — treat any old copies as historical context,
not current direction.

**Phase 1 — Monitor** (`src/content/acm-monitor.js`). Health dot on the
floating button (green/yellow/red/critical) from message-count
thresholds. API-first counting on Claude/ChatGPT via the existing
`claude-api-capture.js`/`chatgpt-api-capture.js` modules, DOM rescan
fallback elsewhere. Per-conversation state persisted to
`chrome.storage.local` under `lisa-acm-<conversationId>` (24h restore).

**Phase 2 — Extend** (checkpoint). A "Context Checkpoint" action copies a
structured prompt (DECISIONS/OPEN/RESOLVED/CONSTRAINTS/KEY CONTEXT) to
the clipboard for the user to paste into the live chat — this is Tier 2:
zero API cost, uses the session's own AI to summarize itself. The
monitor passively detects the AI's structured response (via the same
rescan hooks, no polling/blocking UI) and stores it in
`chrome.storage.local` under `lisa-acm-checkpoint-<conversationId>`
(rolling history, last 3). Smart toast suggestions fire once per
health-level transition (yellow/red/critical), not on every rescan.

**Phase 3 — Inject (Handoff)**. Floating button menu has a single
"Handoff" entry opening a two-step panel: ① Create/Update Checkpoint
(same prompt as Phase 2), ② Compress & Handoff (works with or without a
checkpoint — richer with one). Step ② keeps the first 2 and last ~4
messages verbatim and compresses only the middle, via a dedicated
service-worker action `compressForHandoff` that chains the *same*
pipeline the popup's own Compress button uses (`SemanticAnalyzer.analyze`
→ `LISACompressor.compress` → `buildLeanExport`, the last of which now
also keeps opening/closing verbatim for every export path, not just
handoff — see `src/shared/export-builders.js`). This parity was not
automatic — three duplicate/drifted copies of the lean-export logic
existed before being consolidated to call the one shared function.

Handoff works from every source platform: `_executeHandoff()` uses the
platform's API capture where one exists (`ACMMonitor._getApiCapture()` —
Claude, Claude Code, ChatGPT, Perplexity, Grok), else the same `LisaVParser`
page capture Markdown export uses. Destinations come from
`ACMMonitor.HANDOFF_RECEIVERS` — a per-*target* status map (the payload is
the same JSON whatever the source, so receiving is a property of the
target alone): ok = claude, chatgpt, gemini, grok, deepseek, huggingchat,
poe, claudecode, mistral, metaai, copilot, perplexity — all 12 confirmed
live as destinations after the three-stage injection + meta.ai URL fix
(any future non-ok status is labelled in the picker) — intersected
with the user's platform preferences (set in popup Settings, stored as
`acmPlatforms`). Picking a target opens a new tab next to the source tab
(`chrome.tabs.create` with `index`/`windowId` from `sender.tab`) and
attempts real file injection via the existing `injectFileAttachment`
path in `lisa-progressive.js` (the same one the library's manual inject
already used) — not just a clipboard copy. Confirmed working Claude→
Gemini, Claude→Grok and Claude→ChatGPT. **Injection into the new tab**
(`_autoInjectHandoff` in `lisa-progressive.js`, all platforms) runs three
stages: (1) inject the file — the platform's file input first where live
tests proved it (`FILE_INPUT_FIRST`: claude, gemini, grok, deepseek,
huggingchat, poe; Gemini's hidden input via `_injectViaFileInput`), else a
synthetic `paste` then `drop` carrying the File, each *verified* by the
page calling `preventDefault`, then the file input as an unverified last
try; (2) unless stage 1 was verified, a one-shot capture-phase paste
intercept turns the user's real Ctrl+V into a file paste; (3) the handoff
text is on the clipboard, so a Ctrl+V the page won't take as a file
pastes text. A page/extension can't put a real *file* on the OS
clipboard (Chrome allows text/HTML/PNG only) — stage 2 is the substitute.
Besides `preventDefault`, a step also counts as accepted when an
attachment chip showing the file name (its first 12 chars) appears on the page
within ~2s — Meta AI accepts a pasted file without calling
`preventDefault`, which made the next method run too (handoff arrived
twice). Every step logs `[LISA] Handoff: …` in the new tab. History: ChatGPT's
file path never ran before (TDZ bug, fixed); synthetic paste is confirmed
live on ChatGPT. Meta AI handoffs opened www.meta.ai, where LISA's content
scripts don't run (they match meta.ai) — NEW_CHAT_URLS now opens meta.ai.
A checkpoint reply among the last ~4 messages (asked for just before the handoff) stays in `closing`, marked
`type: "checkpoint"` (0.53.3), and `_instructions` say to continue from the newest checkpoint, closing first: before,
they pointed at the last one in `middle`, which could be hundreds of messages older.
The handoff file is named like a library save, `<Title>-lisa-<SourcePlatform>.json`.
Titles in all filenames go through `lisaSafeTitle()` (`src/shared/export-builders.js`;
the FAB, a content script, carries the same rule inline): letters, combining marks and
digits from every script are kept (French accents, Arabic, CJK, Cyrillic, Hindi vowel signs),
only punctuation/symbols/emoji dropped, cut at whole characters. The manual library inject (`injectFiles` without `_autoInject`) keeps its
original file input → drop → clipboard order.

### Claude Code capture (claude.ai/code/*)
API-first via `window.__LISA_CLAUDE_CODE_API_CAPTURE` in
`src/content/claude-code-parser.js`: pages through
`/v1/code/sessions/<session_id>/events` (header `anthropic-version:
2023-06-01`, 50 events/page, newest first, `?cursor=<next_cursor>`).
Only `user` events with typed text and the text blocks of `assistant`
events become messages (tool calls/results, progress, control and
sub-agent events are skipped; one assistant message per turn). Falls
back to the shared scroll sweep `window.__lisaClaudeCodeSweep` (same
file), which re-arms Claude Code's load-more-at-top paging until two
arrivals at the top bring nothing. Both `LisaVParser` (popup + FAB) and
`ClaudeCodeParser` use these — don't re-duplicate them. Console lines
`[LISA CC] …` show which path ran.

Events are cached per session (append-only log, newest-first paging
stops at the first known event), so repeat calls cost ~1 request. That
is what lets ACM run on Claude Code: `acm-monitor.js` (injected there via
the claude.ai/* entry) treats `/code/` as platform `claudecode`, an API
platform fed by the same capture module, and Handoff uses it as a
source. Conversation id is `claudecode-session_…` (lisa-progressive.js
and shared/conversation-id.js) — stable across reloads, so checkpoints
persist. Claude Code confirmed live as a handoff source (→ Claude, →
fresh Claude Code session; other targets reported working).

### Claude in Chrome conversations (claude.ai/chat/<v8 uuid>)
Conversations made with the Claude in Chrome extension open on claude.ai
but 404 on the REST `/chat_conversations/<id>` endpoints (ids are v8
UUIDs, `xxxxxxxx-xxxx-8xxx-…`), and their page DOM has no
`[data-test-render-count]` wrappers, so the DOM fallback finds ~1 message.
`extractViaAPI()` in `claude-api-capture.js` falls back on a REST 404 to
`extractViaRPC()`: Connect RPC with protobuf bodies (found live via
DevTools), `anthropic.bard.api.v1alpha.ConversationService/`:
`StreamTimeline` (server stream, `application/connect+proto`; its first
data frame = newest ~40 messages + a signed `csh1.…` cursor; aborted
after that frame), then `ReadConversationHistory` `{1 id, 2 cursor,
3 {6:1,22:1}}` (`application/proto`), one older page per call, each with
the next cursor, until none. Field map is in the code comment. Cursors are
server-signed — never construct them. Per-conversation cache: repeat calls
(ACM) cost the stream + 1 page. Message count is real turns (live: 107 —
user 53 / assistant 54) while the cursor's `c` counts ~1884 entries
including tool steps. Console: `[LISA] Claude RPC capture: N messages`.
DOM fallback for that layout: `LisaVParser.extractClaudeTranscriptRows()` —
rows are `[data-testid="transcript-row"][data-index]` with
`data-perf-row="human"|"assistant"`, text in `[data-testid="user-message"]` /
`[data-testid="assistant-message"]`; virtualized, so it climbs to the top
then sweeps down collecting by `data-index`. Used only when the page has no
`[data-test-render-count]`. Console: `[LISA] Claude transcript-row capture`.

### Copilot capture (copilot.com)
Copilot moved from copilot.microsoft.com to **copilot.com** (+ www); both
are matched everywhere (manifest, `/copilot\.(microsoft\.)?com/` checks).
Adding the new host is a new permission — CWS users get an approval
prompt on update. Conversation URLs are `/chat/conversation/<id>` (the id
regex skips the literal "conversation").

Markup, confirmed by live DOM inspection — note the misleading name:
- user turn: `[data-testid="chatQuestion"]`, text in `.fai-UserMessage__message`,
  which wraps **`[data-testid="chatOutput"]` = the user's own text, NOT the reply**
- assistant turn: `[data-testid="copilot-message-div"]` / `.fai-CopilotMessage`,
  text in `.fai-CopilotMessage__content`
The list is virtualized and **recycles a few DOM nodes** for different
messages while scrolling, so `lisaCopilotCollectAll()` (in
`copilot-parser.js`, shared by `CopilotParser` and `LisaVParser`) climbs to
the top, then sweeps down in small steps deduping by role + text — never
by node. No REST history endpoint is visible to the page (only
`client_health_ping` + telemetry), so DOM capture is the path. Console:
`[LISA] Copilot history: …` / `Copilot capture: N messages`. To debug,
dump one turn's outline (tags, data-testid, fai-* classes) from the page
console, or run `__lisaCopilotCollectAll()` + `LisaVParser` from the
LISA console context and compare COLLECTED vs EXPORTED.

### DeepSeek capture (chat.deepseek.com)
DOM only (`.ds-message`, virtualized): `extractDeepSeekMessages()` sweeps with `performScrollSweep` and merges the
progressive buffer in capture order (`seq`). Role: a `.ds-message` with a `.ds-markdown` body is the AI's, else the
user's (`getRoleFromElement`). Before 0.53.2 every buffered turn was 'assistant', so `toMessages()` merged a long
history into a handful of messages (popup export showed ~5).
Conversation URLs are `/a/chat/s/<id>`: the id regex skips the `s/` (it used to give every DeepSeek chat the
id "s", so stars, checkpoints and ACM state were shared between chats).

### Mistral capture (chat.mistral.ai)
DOM (`[data-message-author-role]`). SPA: on navigation to another conversation, the messages still on the page are
remembered as elements (`window.__lisaMistralStale`, a WeakSet; `lisaMistralCurrent()` in mistral-parser.js, used by
`extractMistralMessages`), never as a count, and never all skipped. Until 2026-10-25 a count was taken; Mistral now
replaces the old messages, so the count skipped the new conversation's own (exports and Markdown found 0 messages;
also in 0.53.1). A new chat getting its id (/chat → /chat/<id>) has no stale messages.
Code blocks: Mistral's `pre` carries a `code-block` class inside a wrapper, so the wrapper and the code both
match `parseMessageContent`'s code selector. Replacing the second one (already off the page) threw
"reading 'replaceChild'" and the whole capture returned 0 messages (live console, 2026-10-25). Elements no longer
in the clone are skipped, and the code text comes from the `pre`/`code` inside (no language label or Copy text).

### Perplexity capture (perplexity.ai)
API-first (`perplexity-api-main.js`, MAIN world, bridged by `perplexity-api-capture.js` as
`window.__LISA_PERPLEXITY_API_CAPTURE`; used by the parser, `LisaVParser`, ACM, ☆ and Handoff): `GET
<page origin>/rest/thread/<slug>?with_schematized_response=true&…&limit=50&offset=N&from_first=true` → `entries`
(`query_str` = question; answer = `blocks[]` with `intended_usage` `ask_text…`: `markdown_block.answer` (one string,
since 2026-09) or `markdown_block.chunks[]`), 20 entries a page. **Header `x-pplx-account` is required** (403 without
it; value = cookie `__Host-pplx-last-active-account`, readable by the page; found live 2026-10-27: its absence broke
capture, ACM, ☆ and Handoff, which fell back to the page = 1 message). After a 403/429 the MAIN script pauses 5 min
and the bridge doesn't retry (retries had earned a 429). Thread URLs are `/search/<uuid>` or `/search/<slug>` (title
words + id, with `.` and `_`); the id goes to the API whole (the old `[a-f0-9-]+` pattern cut slugs). Console:
`[LISA-MAIN] Perplexity API: N entries, M messages` / `403 at offset 0 (no account cookie)`.
The DOM fallback (`span.whitespace-pre-line`, `div.prose`) is out of date; not fixed without live markup.

### Grok capture (grok.com)
API-first via `window.__LISA_GROK_API_CAPTURE` in `src/content/grok-parser.js`
(found live via DevTools; no extra headers needed): `GET
/rest/app-chat/conversations/<id>/response-node?includeThreads=true` →
`responseNodes [{responseId, sender, parentResponseId?}]`, then `POST
…/load-responses {responseIds}` (batches of 50) → `responses [{message,
sender: 'human'|…, createTime, partial, isControl}]`. The page keeps only
the latest messages mounted (live: 7 of 112 captured by DOM), so the API
is the complete path. Edits/regenerations make a tree: the live branch is
followed from the newest leaf back to the root — an uncached (in-flight,
partial) response counts as newest. Finished responses are cached per
conversation, so ACM re-checks cost 1 request. `isControl` and partial
responses are skipped. Used by `GrokParser`, `LisaVParser`, ACM and
Handoff (`_getApiCapture`); DOM capture remains the fallback. Console:
`[LISA] Grok API capture: N messages (…)`. Conversation URLs: `/c/<id>`.

### Floating button: Options and Choose messages (advanced mode)
"⚙ Options" (under the folding **Advanced** group, next to the folding **Protect** group; kept for the page only in `this._pageOptions`, reset on reload so a filter never surprises a later save): **Include** = whole
conversation / my messages only / AI replies only, applied to Markdown, LISA-V and Inference Shield;
**Handoff format** = LISA (the compact JSON payload) or Markdown (the full conversation word for
word, `.md`). Handoff always sends both sides: a one-sided handoff gives the new AI a broken context.
An active filter shows as an amber "Saving: …" line at the top of the menu. "☑ Choose messages…"
lists the captured messages (`_captureConversation()`) with checkboxes (All / Mine / AI / None,
starting from Include) and saves or checks just those; the selection isn't remembered.
Partial exports say so everywhere: the title gets "(AI replies only)" / "(N selected messages)",
Markdown gets a "Partial export" line, and LISA-V is rebuilt from the chosen messages
(`LisaVParser.loadMessages()`) so `finalize()` hashes exactly them and records `filter`
`{include, label, kept, total}` in the meta block plus a PARTIAL EXPORT note in the instructions block.
`finalize()` sets the lite manifest's `blockCount` *before* computing the Merkle root (it used to
change it afterwards, so no export verified).

### Inference Shield hand-off (shield.sat-chain.com)
"Check with Inference Shield" opens the Shield app (a SAT-CHAIN product on the
same LISA key and credits) in a new tab next to the current one, from three
places: right-click on a selection (`check-with-shield` context menu; text via
`executeScript` + `getSelection()`, fallback `selectionText`), the floating
button ("🛡 Inference Shield": `_captureConversation()` +
`_conversationToMarkdown()`, the same helpers Handoff/Markdown use) and the
popup library (🛡 button, `checkSnapshotWithShield`). Text and sign-in never go
in the URL: the service worker keeps `{text, source}` in
`chrome.storage.session` under `shieldHandoff:<tabId>` (2 min, one-time) and
gives it, plus the license key or a non-interactive Google token, only to
(until 0.53.6) `src/content/shield-bridge.js` running top-frame on `SHIELD_ORIGIN`, which
`postMessage`s it to the page (same origin). Since 0.53.7 there is no bridge
script: the manifest's `externally_connectable` lets the Shield page ask the
extension itself (`chrome.runtime.sendMessage(<extension id>, {action:
'shieldHandoffTake'})`, answered by `onMessageExternal` for a top-level tab on
`SHIELD_ORIGIN` only), so LISA needs no access to the Shield site. Opening Shield
is free; Shield charges on Run. Changing the Shield domain needs a manifest change
(`externally_connectable` match) and a CWS update.

**Known pre-existing dead ends** (not from ACM work, found during a code
audit): `preCacheConversation` (sent from `lisa-floating-button.js` on
tab-hide) and `refreshUserTier` (sent from `success.html` post-checkout)
both have no handler anywhere — harmless no-ops, not regressions, just
unimplemented. `acm_getStatus` in `service-worker.js` has a handler but
no caller. Leave as-is unless picking them up deliberately.

## Roadmap / parked ideas

- **MCP Memory Server** (`lisa-web-backend/lisa_mcp.py`, guide in
  `MCP_SETUP.md` there) — early access. Next: public package (`uvx lisa-mcp`),
  `GET /api/snapshots/{id}` so tools stop downloading the whole library,
  per-request auth before any multi-user hosting. Search is by words (the backend's search by meaning
  was removed 2026-11-08: its model cost ~$34 of Railway RAM and nobody used it).
- **Ambiguity categories** — 10 targeted (Referential, Temporal, Priority,
  Completion, Social noise, Reasoning, Role, Dependency, State, Relevance).
  Live today: social noise (T1), referential (T1 NER only — compromise coref
  rewrite is disabled), relevance (T2 salience). The backend's T1.5 GLiNER + fastcoref was never on a live path and was
  removed 2026-11-08 (with torch).
  Plan: annotate, don't rewrite. Cheap T1 rules next (Role, Priority,
  Completion, Temporal), then have the paid AI Compress prompt emit
  category-tagged fields to cover all 10 in T2.
- **Agent relay (Amar's idea, parked; possible paid feature)** — automate the copy-paste loop
  between two AI agents working on one job, e.g. a Claude Code session (writes the plan and the
  prompt) and Claude in Chrome (acts in a web admin such as cPanel/WordPress, reports back). Today
  Amar carries each prompt and report by hand. LISA already captures conversations and hands them
  between platforms (Handoff), so the relay is that move in a loop: capture agent A's last message,
  deliver it to agent B, bring B's answer back. Open questions: can LISA read/write the Claude in
  Chrome side panel (another extension's page; likely not, so maybe via a claude.ai tab or a shared
  file), how the code session receives it, and safety: a human approves each hop, secrets never
  ride along, and each agent treats the other's text as data, not instructions (prompt injection).
  Monetize as credits per relayed round.
- **Second extension (Amar's idea, parked)** — LISA-format extraction /
  summarizing of *any* web page text for AI consumption (saving tokens on AI
  reading), the backend's original purpose before LISA focused on AI
  platforms. Free tier local like this extension, AI tier via the backend.
  Seed: the right-click "Copy as LISA Context", which now works on any page.
