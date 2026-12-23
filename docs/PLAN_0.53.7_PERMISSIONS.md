# 0.53.7: ask for each site when it is needed (planned and built 2026-12-23)

**Status:** built on `claude/focused-ptolemy-i4j4f0` (Amar: it ships as 0.53.7, not 0.54.0). What was built and
tested, and what differs from the plan below: `docs/CWS_0.53.7.md`.

Why: extension users told Amar that LISA asks for too much at install. Today Chrome shows, before anyone has
used LISA: "Read and change your data on" 18 addresses (12 AI platforms, Copilot three times, claude.ai/code,
plus LISA's own api/nexus/shield/Railway addresses), "Manage your downloads" and "Display notifications".
Someone who only uses ChatGPT grants all of it.

Goal: the install asks for almost nothing; each AI site is asked for, by name, the first time the person wants
LISA there. Nothing LISA does today goes away.

## What changes

1. **AI sites become optional.** `host_permissions` loses the AI platforms; they move to
   `optional_host_permissions` (claude.ai, chatgpt.com, gemini.google.com, grok.com, chat.mistral.ai,
   chat.deepseek.com, copilot.microsoft.com + copilot.com + www.copilot.com, *.perplexity.ai, huggingface.co/chat,
   meta.ai, poe.com). The static `content_scripts` entries for them are removed from the manifest (a static entry
   counts as a host permission and is warned about) and registered at run time instead:
   `chrome.scripting.registerContentScripts` with the same files in the same order (load order rule unchanged),
   `world: "MAIN"` for perplexity-api-main.js, `persistAcrossSessions: true`. One table in the service worker
   (`LISA_SITES`: id, label, origins, script list) replaces the 13 manifest entries; the manifest-entry comments
   in CLAUDE.md move to it. Registration is re-synced with `chrome.permissions.getAll()` on install, on start and
   on `chrome.permissions.onAdded/onRemoved` (a site the person removes in chrome://extensions stops at once).
2. **Where people grant a site** (Chrome only asks from an extension page, after a click):
   - **First run page** (opens after install): "Which AIs do you use?" with the 12 as checkboxes, one button,
     one Chrome prompt naming just the chosen sites. Also sets the Handoff targets (`acmPlatforms`), which today
     are a separate setting.
   - **Popup on a supported site that isn't enabled:** a banner "Enable LISA on chatgpt.com" (one click, one
     prompt); the page then gets the floating button without a reload where possible (inject once), else
     "reload the page".
   - **Settings → Sites:** each AI with its state, Enable / Remove.
   - **Handoff to a site not enabled:** the floating button (a web page script, it can't ask) says so and opens
     the popup's Enable step; until then Handoff falls back to the clipboard, as it already does when injection
     fails.
3. **LISA's own addresses leave the list.** The backend already accepts calls from the store extension's origin
   (CORS `allow_origin_regex` for `chrome-extension://dmgnookddagimdcggdlbjmaobmoofhbj`, `main.py`), and the
   Gateway works this way since 0.53.5 with no host permission. So api.sat-chain.com, nexus.sat-chain.com and the
   Railway address go (CSP `connect-src` keeps them). Unpacked copies have another id: add it to the backend
   regex, or give the manifest a `key` for development. **Shield:** the page bridge (`shield-bridge.js`) needs
   shield.sat-chain.com today. Proposed: replace it with `externally_connectable` (the Shield page asks the
   extension for its hand-off with `chrome.runtime.sendMessage`; only that origin may), which needs no host
   permission and no warning. Same message shape; needs a small change in Shield's `app.html` (repo
   Inference-Shield), deployed before 0.54.0 reaches users, the old bridge message kept until then.
4. **Notifications become optional**, asked when someone ticks the Gateway warnings box. The context-menu
   messages ("Selection saved", "No text selected"…) become a toast on the page (the click already gives
   `activeTab`), so they don't need the permission. Without it the Gateway warnings still show the badge and the
   card on claude.ai.
5. **Downloads:** the popup can save files without the permission (a link download). The service worker's save
   (right-click "save selection") would go through the page or the popup. Drop the permission only if every path
   still saves with a file name; otherwise keep it (a small line).

## Found on the way

- `identity` + `oauth2` (Google sign-in): every call is `interactive: false` and nothing ever asks interactively,
  so the extension can't get a new Google token. No install warning, so it doesn't change what users see; decide
  separately whether to remove it or add a real "Sign in with Google".
- huggingface.co/chat, meta.ai and poe.com are not in `host_permissions` today; their content scripts give the
  access (and the warning). The new table covers them like the others.

## People who already have LISA

- An update that asks for less never shows a prompt and never disables the extension.
- Expected: sites they granted stay granted when they move to optional. To be **tested before upload**: install
  0.53.6, update to 0.54.0 in the same profile, check `chrome.permissions.getAll()` and that the floating button
  still appears on each site.
- Safety net either way: after an update from below 0.54.0, if a site they had used (platforms in their library)
  isn't granted, the popup shows "Re-enable LISA on: …" with one button. Early adopters keep everything else, as
  today.

## Result at install

Before: 18 addresses + downloads + notifications. After: no site at all (with the Shield change), possibly
"Manage your downloads". The rest is asked one site or one feature at a time.

## Work and checks

- Extension: manifest, `LISA_SITES` + registration in the service worker, first-run page, popup banner and
  Settings → Sites, FAB Handoff message, notifications/toasts, downloads. New texts in all 8 language files.
- Shield: `externally_connectable` hand-off (small change in app.html, deployed first).
- Store: privacy practices answers and the description's permission paragraph; 9 listings.
- Tests: `node --check`, a Playwright run of the unpacked extension (first-run page, grant one site, the floating
  button appears only there, remove it), the update test above; then Amar on all 12 platforms, as for 0.53.2.
- Version 0.53.7 (Amar's choice). `LISA_CHANGELOG['0.53.7']`: one line, e.g. "LISA now asks for each AI
  site only when you want it there (Settings → Sites)".
