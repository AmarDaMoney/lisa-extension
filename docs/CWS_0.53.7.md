# 0.53.7: AI sites asked for one at a time (built 2026-12-23)

Why: Extension users found the install request too much (Amar, 2026-12-23). Until 0.53.6 Chrome asked, before
anyone used LISA: "Read and change your data on" 18 addresses, "Manage your downloads" and "Display notifications".

## What Chrome asks now

| | 0.53.6 | 0.53.7 |
|---|---|---|
| At install | 18 addresses (12 AI sites + LISA's own), downloads, notifications | **no site, no downloads, no notifications** |
| An AI site | granted at install | asked by name when the person enables it (welcome page, popup, Settings → AI sites) |
| Notifications | at install | asked when the Gateway warnings are switched on |
| Downloads | at install | not needed: files are saved by a link download (popup) or from the page (right-click) |
| LISA's own addresses (api, nexus, Railway, shield) | at install | not needed: the backend accepts the extension's calls by CORS; Shield asks LISA itself (`externally_connectable`) |

Install warnings left: none from host permissions. `identity`, `contextMenus`, `clipboardWrite`, `storage`,
`unlimitedStorage`, `activeTab`, `scripting` give no install warning.

## How it works

- `src/shared/lisa-sites.js` (`LISA_SITES`): each site, its addresses and its scripts, copied from the old manifest
  entries (same files, same order, Perplexity's MAIN-world script; checked entry by entry against 0.53.6's manifest).
- Service worker (`lisaSyncSites`): registers the scripts of the granted sites (`chrome.scripting.registerContentScripts`,
  persistent), on install, on start and on `chrome.permissions.onAdded/onRemoved`; a site just granted gets LISA in its
  open tabs without a reload (`lisaInjectOpenTabs`).
- Welcome page `src/welcome/welcome.html`, opened once after install: "Which AI sites do you use?", one Chrome prompt for
  the chosen ones; they also become the Handoff targets when none were set.
- Popup: "Enable LISA on <site>" banner on a supported site that isn't enabled; Settings → 🌐 AI sites (Enable / Remove).
- Handoff to a site not enabled: the floating button copies the handoff, opens the tab and says to paste it (and how
  to enable the site so it is attached next time); the site is marked "(not enabled)" in the list.
- Right-click results (saved, copied, no text selected…) show as a small card on the page instead of a notification.

## People updating from 0.53.6 (tested in Chromium: install 0.53.6, then 0.53.7 in the same profile)

- Kept: every site that was a host permission (Claude, ChatGPT, Gemini, Grok, Mistral, DeepSeek, Copilot,
  Perplexity) and notifications. Their scripts register and the LISA button appears, nothing to do.
- Lost: **HuggingChat, Meta AI and Poe** (0.53.6 had them only in its content-script list, not as host permissions).
  The popup offers them back once ("Do you use HuggingChat, Meta AI, Poe? … Enable them / I don't use them"), and the
  popup on one of those sites shows its Enable banner.
- No prompt and no pause on update (an update that asks for less never shows one).

## Tests run (headless Chromium with the unpacked build, sites served as stand-in pages)

Fresh install: welcome page opens, nothing granted, no scripts, no LISA button on chatgpt.com, popup banner and
Settings list correct. Update from 0.53.6: as above. Shield hand-off through `externally_connectable` (taken once,
second take empty). Handoff to Poe (not enabled): `needsPermission`, then the tab opens. Right-click "Export
selection": the file downloads from the page and the card shows. Translations: every new text in the 8 languages.
**Not testable here:** clicking Chrome's own permission prompt (automation can't), the live AI sites.

## Before upload (order matters)

1. ✅ **Done 2026-12-23 (live, confirmed by Amar).** **Inference Shield**: deploy the `app.html` change (Inference-Shield, branch `claude/focused-ptolemy-i4j4f0`): the
   page asks LISA for the hand-off. Old extensions keep working (the page still accepts the old bridge's message).
   Without it, "Check with Inference Shield" from 0.53.7 opens Shield with an empty box.
2. ✅ **Done 2026-12-23 (live, checked).** **Backend CORS** (only for testing unpacked): the backend accepts calls from the store extension id only. An unpacked
   copy has another id, so license, credits and sync fail when Amar tests unpacked. Change: allow any extension origin
   (`chrome-extension://[a-p]{32}`, as LISA Gateway already does). The store build doesn't need it.
3. Amar tests unpacked: welcome page (pick 2–3 sites, accept Chrome's prompt), the LISA button on them, popup banner on
   a site not picked, Settings → AI sites Remove/Enable, a Handoff to a picked and to an unpicked site, right-click save,
   Check with Inference Shield (an unpacked copy: first run `localStorage.setItem('lisaExtensionId', '<its id>')` in the Shield page's console and reload), Gateway warnings toggle (asks for notifications).
4. Upload. In the Developer Dashboard → Privacy practices: remove the justifications for `downloads`,
   `notifications` (now optional) and the LISA host permissions; justify the optional host permissions:
   > Optional: LISA asks for an AI site (claude.ai, chatgpt.com, …) only when the user enables it, to read the
   > conversation on that page when the user exports, compresses, hands off or stars a message. No site is requested
   > at install.
   Optional `notifications`:
   > Optional: asked only when the user turns on LISA Gateway usage warnings, to show a desktop warning before a
   > Claude usage limit is reached.
5. After approval: fast-forward `main`, set the backend `/api/version` to 0.53.7.

Store description: one line under PRIVACY FIRST is suggested in every listing:
"✅ LISA asks for each AI site only when you want it there: nothing at install".
