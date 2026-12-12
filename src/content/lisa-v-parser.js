// LISA-V Parser - Verbatim conversation capture with code separation
// Outputs JSONL format for App compression

class LisaVParser {
  constructor() {
    this.blocks = [];
    const match = window.location.pathname.match(/\/(?:chat|code)\/([a-f0-9-]+)/);
    this.conversationId = match ? match[1] : null;
    // Set to true if an API-first capture failed even after retrying and
    // this parser fell back to the DOM — the caller can warn the user that
    // the message count/content may be incomplete (DOM parsing can miss
    // messages a virtualized long conversation has unmounted).
    this.usedFallbackCapture = false;
    this.apiMessageCount = null;
    this.filter = null; // set by loadMessages() for a partial export
  }

  // One retry before giving up on the API — a lot of API-capture failures
  // are a transient network/cookie-timing blip, not a real block, and
  // silently falling back to DOM parsing on the first failure is what
  // produced an undercounted export previously (218 vs the API's real 292
  // on the same conversation).
  async _captureViaApiWithRetry(captureModule, isShared) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = isShared
          ? await captureModule.extractSharedViaAPI()
          : await captureModule.extractViaAPI();
        if (result && result.messages && result.messages.length > 0) return result;
      } catch (err) {
        if (attempt === 1) console.warn('[LISA] API capture failed after retry:', err?.message || err);
      }
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 500));
    }
    return null;
  }

  // SHA-256 hash for code provenance
  async sha256(content) {
    const encoder = new TextEncoder();
    const data = encoder.encode(content);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 8);
  }

  // Detect platform from URL
  detectPlatform() {
    const host = window.location.hostname;
    if (window.location.pathname.includes('/code/')) return 'Claude Code';
    if (host.includes('claude.ai')) return 'Claude';
    if (host.includes('chatgpt.com')) return 'ChatGPT';
    if (host.includes('gemini.google.com')) return 'Gemini';
    if (host.includes('grok.com')) return 'Grok';
    if (host.includes('chat.mistral.ai')) return 'Mistral AI';
    if (host.includes('chat.deepseek.com')) return 'DeepSeek';
    if (/copilot\.(microsoft\.)?com/.test(host)) return 'Microsoft Copilot';
    if (host.includes('perplexity.ai')) return 'Perplexity';
    if (host.includes('poe.com')) return 'Poe';
    if (host.includes('huggingface.co')) return 'HuggingChat';
    if (host.includes('meta.ai')) return 'Meta AI';
    return 'unknown';
  }

  // Check if element is a code block
  isCodeBlock(element) {
    return element.tagName === 'PRE' || 
           element.tagName === 'CODE' ||
           element.classList?.contains('code-block') ||
           element.classList?.contains('hljs') ||
           element.classList?.contains('epitaxy-codeblock') ||
           element.classList?.contains('epitaxy-diff');
  }

  // Extract language from code block
  detectLanguage(element) {
    // Check class names for language hints
    const classes = element.className || '';
    const match = classes.match(/language-(\w+)|lang-(\w+)|(\w+)-code/);
    if (match) return match[1] || match[2] || match[3];
    
    // Check data attributes
    if (element.dataset?.language) return element.dataset.language;
    
    // Check child code element
    const codeEl = element.querySelector('code');
    if (codeEl) {
      const codeClasses = codeEl.className || '';
      const codeMatch = codeClasses.match(/language-(\w+)/);
      if (codeMatch) return codeMatch[1];
    }
    
    return 'text';
  }

  // Extract filename if present
  extractFilename(element) {
    // Look for filename in header or nearby elements
    const header = element.previousElementSibling;
    if (header?.textContent?.includes('.')) {
      const match = header.textContent.match(/[\w\-\/]+\.(js|ts|jsx|tsx|py|json|css|html|md|txt|yaml|yml|sh|sql|xml)/i);
      if (match) return match[0];
    }
    return null;
  }

  // Parse a single message element
  async parseMessageContent(element, role) {
    // Use shared HTML-to-markdown converter when available (all platforms)
    // Only for elements without code blocks — code needs separate t:'code' blocks for LISA-V
    const converter = window.__lisaHtmlToMarkdown;
    const hasCodeBlocks = element.querySelector('pre code, pre.code-block, [class*="code-block"], .epitaxy-codeblock, .epitaxy-diff');
    if (converter && !hasCodeBlocks) {
      const text = converter.extractAsMarkdown(element);
      if (text) {
        return [{
          t: role === 'user' ? 'u' : 'a_text',
          role: role,
          v: text
        }];
      }
    }
    // When code blocks exist: placeholder approach — preserve document order
    if (converter && hasCodeBlocks) {
      const clone = element.cloneNode(true);
      const codeSelector = 'pre code, pre.code-block, [class*="code-block"], .epitaxy-codeblock, .epitaxy-diff';
      const extractedCode = [];
      // Replace each code block with a text placeholder
      const codeEls = [...clone.querySelectorAll(codeSelector)];
      for (let i = 0; i < codeEls.length; i++) {
        const cb = codeEls[i];
        // A wrapper and the code inside it can both match (Mistral): once the wrapper
        // is replaced, the inner one is off the page; replacing it again threw and
        // lost the whole capture (0 messages).
        if (!clone.contains(cb)) continue;
        // The code's own text: not the wrapper's language label or Copy button.
        const codeEl = cb.matches('pre, code') ? cb : (cb.querySelector('pre code, pre, code') || cb);
        const codeTextEl = cb.querySelector('[data-code-text]');
        const codeContent = codeEl.textContent.trim() || (codeTextEl && codeTextEl.getAttribute('data-code-text')) || '';
        if (codeContent && codeContent.length >= 25) {
          extractedCode.push({
            marker: '%%LISA_CODE_' + i + '%%',
            block: {
              t: 'code',
              lang: this.detectLanguage(cb),
              file: this.extractFilename(cb),
              hash: await this.sha256(codeContent),
              v: codeContent
            }
          });
          // Replace code element with placeholder text node
          const pre = cb.closest('pre');
          const container = pre && clone.contains(pre) ? pre : cb;
          const placeholder = document.createTextNode('%%LISA_CODE_' + i + '%%');
          if (container.parentNode) container.parentNode.replaceChild(placeholder, container);
        } else {
          // Small code — remove so converter handles it as inline
          const container = cb.closest('pre') || cb;
          container.remove();
        }
      }
      const fullText = converter.extractAsMarkdown(clone);
      if (fullText && extractedCode.length > 0) {
        // Split on markers, interleave text and code blocks
        const result = [];
        let remaining = fullText;
        for (const ec of extractedCode) {
          const parts = remaining.split(ec.marker);
          if (parts[0] && parts[0].trim()) {
            result.push({ t: role === 'user' ? 'u' : 'a_text', role: role, v: parts[0].trim() });
          }
          result.push(ec.block);
          remaining = parts.slice(1).join(ec.marker);
        }
        if (remaining && remaining.trim()) {
          result.push({ t: role === 'user' ? 'u' : 'a_text', role: role, v: remaining.trim() });
        }
        if (result.length > 0) return result;
      } else if (fullText) {
        return [{ t: role === 'user' ? 'u' : 'a_text', role: role, v: fullText }];
      }
    }
        // Fallback: walk DOM manually
    const blocks = [];
    
    // Walk through child nodes
    const walkNode = async (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent.trim();
        if (text) {
          blocks.push({
            t: role === 'user' ? 'u' : 'a_text',
            role: role,
            v: text
          });
        }
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        // Skip UI noise: sr-only headings, hover bars, buttons, SVGs
        if (node.matches && node.matches('button, svg, [role="button"], .sr-only, [class*="opacity-0"]')) return;
        if (this.isCodeBlock(node)) {
          const codeTextEl = node.querySelector('[data-code-text]');
          const codeContent = node.textContent.trim() || (codeTextEl && codeTextEl.getAttribute('data-code-text')) || '';
          if (codeContent && codeContent.length >= 25) {
            blocks.push({
              t: 'code',
              lang: this.detectLanguage(node),
              file: this.extractFilename(node),
              hash: await this.sha256(codeContent),
              v: codeContent
            });
          }
        } else if (node.tagName === 'PRE') {
          const codeContent = node.textContent.trim();
          if (codeContent && codeContent.length >= 25) {
            blocks.push({
              t: 'code',
              lang: this.detectLanguage(node),
              file: this.extractFilename(node),
              hash: await this.sha256(codeContent),
              v: codeContent
            });
          }
        } else if (node.tagName === 'CODE') {
          // Inline code — keep as text with backticks, don't drop
          const codeText = node.textContent.trim();
          if (codeText) {
            blocks.push({
              t: role === 'user' ? 'u' : 'a_text',
              role: role,
              v: '`' + codeText + '`'
            });
          }
        } else {
          // Recurse into children
          for (const child of node.childNodes) {
            await walkNode(child);
          }
        }
      }
    };
    await walkNode(element);
    // Consolidate consecutive same-type text blocks
    const consolidated = [];
    for (const block of blocks) {
      const last = consolidated[consolidated.length - 1];
      if (last && last.t === block.t && (block.t === "u" || block.t === "a_text")) {
        last.v += "\n" + block.v;
      } else {
        consolidated.push({...block});
      }
    }
    return consolidated;
  }

  // Convert an API-captured message into LISA-V blocks
  async _apiMessageToBlocks(msg) {
    const blocks = [];
    const role = msg.role === 'user' ? 'user' : 'assistant';
    const blockType = role === 'user' ? 'u' : 'a_text';
    const content = msg.content || '';

    // Split content by code fences
    const fence = String.fromCharCode(96, 96, 96);
    const fenceRe = new RegExp('(' + fence + '[\\s\\S]*?' + fence + ')', 'g');
    const parts = content.split(fenceRe);

    for (const part of parts) {
      const codeRe = new RegExp('^' + fence + '(\\w*)\\n?([\\s\\S]*?)' + fence + '$');
      const codeMatch = part.match(codeRe);
      if (codeMatch) {
        const codeContent = codeMatch[2].trim();
        if (codeContent && codeContent.length >= 25) {
          blocks.push({
            t: 'code',
            lang: codeMatch[1] || 'text',
            file: null,
            hash: await this.sha256(codeContent),
            v: codeContent
          });
        }
      } else {
        const text = part.trim();
        if (text) {
          blocks.push({
            t: blockType,
            role: role,
            v: text
          });
        }
      }
    }

    // Consolidate consecutive same-type text blocks
    const consolidated = [];
    for (const block of blocks) {
      const last = consolidated[consolidated.length - 1];
      if (last && last.t === block.t && (block.t === 'u' || block.t === 'a_text')) {
        last.v += '\n' + block.v;
      } else {
        consolidated.push({...block});
      }
    }

    // Tool calls/results never appear in msg.content — claude-api-capture.js
    // extracts them into msg.artifacts separately. Without this, a message
    // that's purely a tool call (no accompanying prose) produced zero blocks
    // above and silently vanished from the export entirely, even though it
    // still counted as 1 message in the API's messageCount.
    //
    // Tool results are truncated here, at the source — a single search or
    // knowledge-base call can return multiple full document excerpts
    // (confirmed: one real conversation's project_knowledge_search result
    // alone ran to tens of thousands of characters). Left unbounded, that
    // text becomes part of this message's .content and flows uncompressed
    // into every downstream consumer: the raw-conversation token estimate,
    // the summarized "middle" of a handoff (summarize() still shrinks it,
    // but from a much larger base than necessary), and worst of all the
    // verbatim opening/closing window, which copies full raw content with
    // no summarization at all — a tool-heavy message landing there can
    // make a "compressed" export larger than the original conversation.
    const TOOL_RESULT_CHAR_CAP = 500;
    if (Array.isArray(msg.artifacts)) {
      for (const artifact of msg.artifacts) {
        if (artifact.type === 'tool_use') {
          const inputStr = JSON.stringify(artifact.input);
          const truncatedInput = inputStr.length > TOOL_RESULT_CHAR_CAP
            ? inputStr.slice(0, TOOL_RESULT_CHAR_CAP) + `...[truncated, ${inputStr.length} chars total]`
            : inputStr;
          consolidated.push({
            t: 'tool_use',
            role: role,
            v: `Tool call: ${artifact.name}\nInput: ${truncatedInput}`
          });
        } else if (artifact.type === 'tool_result') {
          const resultText = typeof artifact.content === 'string'
            ? artifact.content
            : JSON.stringify(artifact.content);
          const truncatedResult = resultText.length > TOOL_RESULT_CHAR_CAP
            ? resultText.slice(0, TOOL_RESULT_CHAR_CAP) + `...[truncated, ${resultText.length} chars total]`
            : resultText;
          consolidated.push({
            t: 'tool_result',
            role: role,
            v: `Tool result:\n${truncatedResult}`
          });
        }
      }
    }

    return consolidated;
  }
  // Main extraction method - platform agnostic
  _metaBlock(platform) {
    return {
      t: 'meta',
      id: `lisa-${Date.now()}`,
      ver: '1.0',
      platform: platform,
      title: this.getSmartTitle(),
      url: window.location.href,
      timestamp: new Date().toISOString()
    };
  }

  // A partial export (floating button Options / Choose messages): LISA-V built
  // from the chosen messages only. finalize() then hashes exactly these blocks
  // and records `filter` in the meta block, so nobody mistakes the file for the
  // whole conversation. `messages` are captured messages ({role, content,
  // artifacts?}), the same shape the API captures return.
  async loadMessages(messages, filter) {
    this.blocks = [this._metaBlock(this.detectPlatform())];
    for (const msg of messages) {
      this.blocks.push(...(await this._apiMessageToBlocks(msg)));
    }
    this.filter = filter || null;
    return this.blocks;
  }

  async extractConversation() {
    try {
    this.blocks = [];
    const platform = this.detectPlatform();
    
    // Add meta block
    this.blocks.push(this._metaBlock(platform));

    // Platform-specific message extraction
    let messages = [];
    
    if (platform === 'Claude Code' && window.__LISA_CLAUDE_CODE_API_CAPTURE) {
      // ---- API-FIRST CAPTURE (complete, no scroll sweep) ----
      const apiResult = await this._captureViaApiWithRetry(window.__LISA_CLAUDE_CODE_API_CAPTURE, false);
      if (apiResult) {
        this.apiMessageCount = apiResult.messageCount;
        console.log('[LISA] LISA-V using Claude Code API capture:', apiResult.messageCount, 'messages');
        for (const msg of apiResult.messages) {
          this.blocks.push(...(await this._apiMessageToBlocks(msg)));
        }
        return this.blocks;
      }
      console.warn('[LISA] Claude Code API capture failed after retry, falling back to scroll sweep');
      messages = await this.extractClaudeCodeMessages();
    } else if (platform === 'Claude Code') {
      messages = await this.extractClaudeCodeMessages();
    } else if (platform === 'Claude' && window.__LISA_CLAUDE_API_CAPTURE) {
      // ---- API-FIRST CAPTURE (instant, complete, no scroll sweep) ----
      const isShared = window.location.pathname.startsWith('/share/');
      const apiResult = await this._captureViaApiWithRetry(window.__LISA_CLAUDE_API_CAPTURE, isShared);
      if (apiResult) {
        this.apiMessageCount = apiResult.messageCount;
        console.log('[LISA] LISA-V using API capture:', apiResult.messageCount, 'messages');
        for (const msg of apiResult.messages) {
          const msgBlocks = await this._apiMessageToBlocks(msg);
          messages.push(msgBlocks);
        }
        // Add all message blocks and return early — skip DOM path
        for (const msg of messages) {
          this.blocks.push(...msg);
        }
        return this.blocks;
      }
      console.warn('[LISA] API capture failed for LISA-V after retry, falling back to DOM (message count may be incomplete)');
      this.usedFallbackCapture = true;
      messages = await this.extractClaudeMessages();
    } else if (platform === 'Claude') {
      messages = await this.extractClaudeMessages();
    } else if (platform === 'ChatGPT' && window.__LISA_CHATGPT_API_CAPTURE) {
      // ---- API-FIRST CAPTURE for ChatGPT ----
      const isShared = window.location.pathname.startsWith('/share/');
      const apiResult = await this._captureViaApiWithRetry(window.__LISA_CHATGPT_API_CAPTURE, isShared);
      if (apiResult) {
        this.apiMessageCount = apiResult.messageCount;
        console.log('[LISA] LISA-V using ChatGPT API capture:', apiResult.messageCount, 'messages');
        for (const msg of apiResult.messages) {
          const msgBlocks = await this._apiMessageToBlocks(msg);
          messages.push(msgBlocks);
        }
        for (const msg of messages) {
          this.blocks.push(...msg);
        }
        return this.blocks;
      }
      console.warn('[LISA] ChatGPT API capture failed after retry, falling back to DOM (message count may be incomplete)');
      this.usedFallbackCapture = true;
      messages = await this.extractChatGPTMessages();
    } else if (platform === 'Mistral AI') {
      messages = await this.extractMistralMessages();
    } else if (platform === 'ChatGPT') {
      messages = await this.extractChatGPTMessages();
    } else if (platform === 'Gemini') {
      messages = await this.extractGeminiMessages();
    } else if (platform === 'DeepSeek') {
      messages = await this.extractDeepSeekMessages();
    } else if (platform === 'Microsoft Copilot') {
      messages = await this.extractCopilotMessages();
    } else if (platform === 'Perplexity') {
      messages = await this.extractPerplexityMessages();
    } else if (platform === 'Poe') {
      messages = await this.extractPoeMessages();
    } else if (platform === 'HuggingChat') {
      messages = await this.extractHuggingChatMessages();
    } else if (platform === 'Meta AI') {
      messages = await this.extractMetaAIMessages();
    } else if (platform === 'Grok' && window.__LISA_GROK_API_CAPTURE) {
      // ---- API-FIRST CAPTURE (complete; the page keeps only the latest messages) ----
      const apiResult = await this._captureViaApiWithRetry(window.__LISA_GROK_API_CAPTURE, false);
      if (apiResult) {
        this.apiMessageCount = apiResult.messageCount;
        console.log('[LISA] LISA-V using Grok API capture:', apiResult.messageCount, 'messages');
        for (const msg of apiResult.messages) {
          this.blocks.push(...(await this._apiMessageToBlocks(msg)));
        }
        return this.blocks;
      }
      console.warn('[LISA] Grok API capture failed after retry, falling back to page capture');
      this.usedFallbackCapture = true;
      messages = await this.extractGrokMessages();
    } else if (platform === 'Grok') {
      messages = await this.extractGrokMessages();
    } else {
      // Generic fallback
      messages = await this.extractGenericMessages();
    }

    // Add all message blocks
    for (const msg of messages) {
      this.blocks.push(...msg);
    }
    return this.blocks;
    } catch (error) {
      console.error("[LISA] Extraction error:", error);
      return this.blocks;
    }
  }

  // Newer claude.ai transcript layout (live: Claude in Chrome conversations):
  // no [data-test-render-count]; each turn is a virtualized
  // [data-testid="transcript-row"] with a stable data-index and
  // data-perf-row="human"|"assistant". Rows mount/unmount while scrolling,
  // so sweep top → bottom collecting by data-index.
  async extractClaudeTranscriptRows() {
    const rows = new Map(); // data-index -> {role, el blocks}
    const collect = async () => {
      for (const row of document.querySelectorAll('[data-testid="transcript-row"][data-index]')) {
        const idx = parseInt(row.getAttribute('data-index'), 10);
        if (Number.isNaN(idx)) continue;
        const kind = row.getAttribute('data-perf-row');
        const role = kind === 'human' ? 'user' : 'assistant';
        const el = row.querySelector(role === 'user' ? '[data-testid="user-message"]' : '[data-testid="assistant-message"]');
        if (!el) continue;
        const prev = rows.get(idx);
        // Keep the longest version seen (a row can mount half-rendered).
        const len = el.textContent.length;
        if (prev && prev.len >= len) continue;
        const blocks = (await this.parseMessageContent(el, role)).filter(bl => bl.v && bl.v.trim());
        if (blocks.length && typeof blocks[0].v === 'string') {
          blocks[0].v = blocks[0].v.replace(/^(You said|Vous avez dit|Claude replied|Claude a répondu)\s*:?\s*/i, '');
        }
        if (blocks.length) rows.set(idx, { len, blocks });
      }
    };
    const first = document.querySelector('[data-testid="transcript-row"]');
    let scroller = first && first.parentElement;
    while (scroller && scroller !== document.body) {
      const s = getComputedStyle(scroller);
      if ((s.overflowY === 'auto' || s.overflowY === 'scroll') && scroller.scrollHeight > scroller.clientHeight + 50) break;
      scroller = scroller.parentElement;
    }
    if (!scroller || scroller === document.body) scroller = document.scrollingElement;
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const startTop = scroller.scrollTop;
    // Climb until the top stops growing (older rows load in as we arrive).
    let lastHeight = -1, stable = 0;
    for (let i = 0; i < 200 && stable < 3; i++) {
      scroller.scrollTop = 0;
      await wait(500);
      await collect();
      if (scroller.scrollHeight === lastHeight) stable++; else { stable = 0; lastHeight = scroller.scrollHeight; }
    }
    // Sweep down in overlapping steps.
    const step = Math.max(Math.floor(scroller.clientHeight * 0.5), 200);
    for (let top = 0, i = 0; i < 2000; i++) {
      await collect();
      if (top >= scroller.scrollHeight - scroller.clientHeight) break;
      top += step;
      scroller.scrollTop = top;
      await wait(250);
    }
    await collect();
    scroller.scrollTop = startTop;
    const out = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1].blocks);
    console.log('[LISA] Claude transcript-row capture: ' + out.length + ' messages');
    return out;
  }

  async extractClaudeMessages() {
    if (!document.querySelector('[data-test-render-count]') &&
        document.querySelector('[data-testid="transcript-row"][data-index]')) {
      return this.extractClaudeTranscriptRows();
    }
    // Scroll sweep for virtualised Claude conversations
    const progressive = window.lisaProgressive;
    const domCount = document.querySelectorAll('[data-test-render-count]').length;
    const currentConvId = window.location.pathname.match(/\/chat\/([a-f0-9-]+)/)?.[1] || '';
    const bufferConvId = progressive?.conversationId || '';
    const bufferMatchesConv = !currentConvId || !bufferConvId || bufferConvId.endsWith(currentConvId);
    const bufferReady = progressive && progressive.mode !== 'off' && progressive.buffer.size > domCount && bufferMatchesConv;
    if (!bufferReady) {
      let scroller = null;
      for (let attempt = 0; attempt < 10; attempt++) {
        const scrollables = [...document.querySelectorAll('div, main')].filter(el => {
          const s = getComputedStyle(el);
          return (s.overflowY === 'auto' || s.overflowY === 'scroll')
                 && el.scrollHeight > el.clientHeight + 200;
        });
        scroller = scrollables.sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || null;
        if (scroller) {
          console.debug('[LISA] Claude scroller found on attempt', attempt, '— scrollH:', scroller.scrollHeight);
          break;
        }
        console.debug('[LISA] Claude no scrollable container yet, attempt', attempt);
        await new Promise(r => setTimeout(r, 500));
      }
      if (!scroller) scroller = document.querySelector('main');
      if (scroller && progressive) {
        await progressive.performScrollSweep(scroller);
      } else if (scroller) {
        scroller.scrollTop = 0;
        await new Promise(r => setTimeout(r, 700));
      }
    }
    // Expand all collapsed "Show more" / "Afficher plus" messages before extraction
    const expandButtons = document.querySelectorAll('button');
    for (const btn of expandButtons) {
      const text = btn.textContent.trim().toLowerCase();
      if (text === 'show more' || text === 'afficher plus' || text === 'see more' || text === 'ver más' || text === 'mehr anzeigen') {
        btn.click();
      }
    }
    // Brief wait for DOM to expand
    if (expandButtons.length > 0) {
      await new Promise(r => setTimeout(r, 300));
    }

    const messages = [];
    const messageContainers = document.querySelectorAll("[data-test-render-count]");

    // Claude UI prefixes to strip (multilingual)
    const claudePrefixes = [
      /^Vous avez dit\s*:?\s*/i,
      /^You said\s*:?\s*/i,
      /^Claude a répondu\s*:?\s*/i,
      /^Claude replied\s*:?\s*/i,
      /^Afficher moins\s*/i,
      /^Show less\s*/i,
      /\d{1,2}:\d{2}\s*(AM|PM)\s*$/i
    ];
    const stripClaudePrefixes = (blocks) => {
      for (const block of blocks) {
        if (block.v) {
          for (const re of claudePrefixes) {
            block.v = block.v.replace(re, '');
          }
          // Strip trailing timestamps (e.g. "\n8:13 AM")
          block.v = block.v.replace(/\n\d{1,2}:\d{2}\s*(AM|PM)\s*$/i, '').trim();
          // Strip tool-use noise from assistant blocks
          block.v = block.v.replace(/A effectué une recherche[^\n]*/gi, '').trim();
          block.v = block.v.replace(/Performed a search[^\n]*/gi, '').trim();
          block.v = block.v.replace(/Relevant chats\s*/gi, '').trim();
          block.v = block.v.replace(/Searching memory[^\n]*/gi, '').trim();
        }
      }
      return blocks.filter(b => b.v && b.v.length > 0);
    };

    const seen = new Set();
    for (const container of messageContainers) {
      const hasStreaming = container.querySelector("[data-is-streaming]") !== null;
      const hasUserBg = container.querySelector(".bg-bg-300") !== null;
      const hasRightAlign = container.querySelector("[class*='justify-end']") !== null ||
                            container.querySelector("[class*='items-end']") !== null;

      const isUser = !hasStreaming && (hasUserBg || hasRightAlign);

      const role = isUser ? "user" : "assistant";
      const blocks = await this.parseMessageContent(container, role);
      const cleaned = stripClaudePrefixes(blocks);
      if (cleaned.length > 0) {
        const key = cleaned.map(b => (b.v || "").replace(/\s+/g, " ")).join("").substring(0, 200);
        if (!seen.has(key)) {
          seen.add(key);
          messages.push(cleaned);
        }
      }
    }
    // Prepend virtualised messages from progressive buffer
    if (window.lisaProgressive && window.lisaProgressive.buffer.size > 0) {
      const domKeys = new Set(
        messages.flatMap(mb => mb.map(b => (b.v || '').replace(/\s+/g, ' ').substring(0, 200)))
      );
      const missing = Array.from(window.lisaProgressive.buffer.values())
        .filter(b => {
          const key = (b.v || '').replace(/\s+/g, ' ').substring(0, 200);
          return !domKeys.has(key);
        })
        .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
        .map(b => [{ t: b.t, role: b.role, v: b.v }]);
      if (missing.length > 0) messages.unshift(...missing);
    }

    return messages;
  }
  // Claude Code-specific extraction
  async extractClaudeCodeMessages() {
    const items = new Map();

    function collectVisible() {
      const allEls = document.querySelectorAll('[data-epitaxy-entry]');
      for (const el of allEls) {
        const entryId = el.getAttribute('data-epitaxy-entry');
        const entryIdx = parseInt(el.getAttribute('data-epitaxy-entry-index') || '0', 10);
        const itemIdx = el.getAttribute('data-epitaxy-item-index');
        if (!entryId) continue;
        const key = entryId + '|' + (itemIdx || '0');
        if (items.has(key)) {
          // Refresh position only — indices can shift when Claude Code
          // prepends older history; the final down-sweep re-sees every
          // entry with its final index.
          items.get(key).entryIdx = entryIdx;
          continue;
        }
        const role = entryId.startsWith('msg_') ? 'assistant' : 'user';
        const rows = el.querySelectorAll('.group\\/message-row');
        const targets = rows.length > 0 ? [...rows] : [el];
        // Clone immediately — virtualizer recycles originals
        const clones = targets.map(t => {
          const c = t.cloneNode(true);
          c.querySelectorAll('.sr-only, [class*="group/tool"], button, svg, [role="button"], [class*="opacity-0"], time').forEach(e => e.remove());
          return c;
        });
        items.set(key, { entryId, entryIdx, itemIdx: parseInt(itemIdx || '0', 10), role, clones });
      }
    }

    // Shared sweep lives in claude-code-parser.js (loaded earlier in the
    // claude.ai/code/* manifest entry) so this path and ClaudeCodeParser
    // can't drift apart. If it's somehow missing, take what's mounted.
    if (typeof window.__lisaClaudeCodeSweep === 'function') {
      await window.__lisaClaudeCodeSweep(collectVisible);
    } else {
      collectVisible();
    }

    // Group by entryId
    const entryGroups = new Map();
    for (const item of items.values()) {
      if (!entryGroups.has(item.entryId)) {
        entryGroups.set(item.entryId, { role: item.role, entryIdx: item.entryIdx, items: [] });
      }
      entryGroups.get(item.entryId).items.push(item);
    }

    // Sort entries by entryIdx, items within each by itemIdx
    const sorted = [...entryGroups.values()].sort((a, b) => a.entryIdx - b.entryIdx);
    const messages = [];
    for (const group of sorted) {
      group.items.sort((a, b) => a.itemIdx - b.itemIdx);
      const allBlocks = [];
      for (const item of group.items) {
        for (const clone of item.clones) {
          const blocks = await this.parseMessageContent(clone, group.role);
          allBlocks.push(...blocks);
        }
      }
      // Dedup identical blocks (user entries have duplicate message-rows in DOM)
      const seen = new Set();
      const dedupedBlocks = allBlocks.filter(b => {
        const key = (b.v || '').trim().substring(0, 200);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (dedupedBlocks.length > 0) messages.push(dedupedBlocks);
    }
    return messages;
  }

  // ChatGPT-specific extraction
  async extractMistralMessages() {
    const messages = [];
    const allElements = document.querySelectorAll('[data-message-author-role]');
    // Leftovers from the previous conversation are skipped (mistral-parser.js)
    const currentElements = typeof window.__lisaMistralCurrent === 'function'
      ? window.__lisaMistralCurrent(allElements) : Array.from(allElements);
    if (currentElements.length !== allElements.length) {
      console.debug('[LISA] Mistral: skipping', allElements.length - currentElements.length, 'stale messages, extracting', currentElements.length);
    }
    for (const container of currentElements) {
      const role = container.getAttribute('data-message-author-role') || 'assistant';
      const blocks = await this.parseMessageContent(container, role);
      if (blocks.length > 0) {
        messages.push(blocks);
      }
    }
    return messages;
  }

  async extractChatGPTMessages() {
    const messages = [];
    // Scroll fallback if buffer has no advantage over current DOM
    const progressive = window.lisaProgressive;
    const domCount = document.querySelectorAll('[data-message-author-role]').length;
    const currentConvId = window.location.pathname.match(/\/c\/([a-f0-9-]+)/)?.[1] || '';
    const bufferConvId = progressive?.conversationId || '';
    const bufferMatchesConv = !currentConvId || !bufferConvId || bufferConvId.endsWith(currentConvId);
    const bufferReady = progressive && progressive.mode !== 'off' && progressive.buffer.size > domCount && bufferMatchesConv;
    if (!bufferReady) {
      // Poll for scrollable container — ChatGPT hydrates lazily
      let scroller = null;
      for (let attempt = 0; attempt < 10; attempt++) {
        const scrollables = [...document.querySelectorAll('div, main')].filter(el => {
          const s = getComputedStyle(el);
          return (s.overflowY === 'auto' || s.overflowY === 'scroll')
                 && el.scrollHeight > el.clientHeight + 200;
        });
        scroller = scrollables.sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || null;
        if (scroller) {
          console.debug('[LISA] scroller found on attempt', attempt, '— scrollH:', scroller.scrollHeight, 'clientH:', scroller.clientHeight);
          break;
        }
        console.debug('[LISA] no scrollable container yet, attempt', attempt);
        await new Promise(r => setTimeout(r, 500));
      }
      if (!scroller) scroller = document.querySelector('main');
      if (scroller && window.lisaProgressive) {
        await window.lisaProgressive.performScrollSweep(scroller);
      } else if (scroller) {
        scroller.scrollTop = 0;
        await new Promise(r => setTimeout(r, 700));
      }
    }
    const messageContainers = document.querySelectorAll('[data-message-author-role]');
    for (const container of messageContainers) {
      const role = container.getAttribute('data-message-author-role') || 'assistant';
      const blocks = await this.parseMessageContent(container, role);
      if (blocks.length > 0) {
        messages.push(blocks);
      }
    }
    // Prepend virtualised messages from progressive buffer
    if (window.lisaProgressive && window.lisaProgressive.buffer.size > 0) {
      const domKeys = new Set(
        messages.flatMap(mb => mb.map(b => (b.v || '').replace(/\s+/g, ' ').substring(0, 200)))
      );
      const missing = Array.from(window.lisaProgressive.buffer.values())
        .filter(b => {
          const key = (b.v || '').replace(/\s+/g, ' ').substring(0, 200);
          return !domKeys.has(key);
        })
        .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
        .map(b => [{ t: b.t, role: b.role, v: b.v }]);
      if (missing.length > 0) messages.unshift(...missing);
    }
    return messages;
  }

  // Gemini-specific extraction
  async extractGeminiMessages() {
    const messages = [];
    // Scroll sweep for virtualised Gemini conversations
    const progressive = window.lisaProgressive;
    const domCount = document.querySelectorAll('.conversation-container').length;
    const currentConvId = window.location.pathname.match(/\/app\/([a-zA-Z0-9-]+)/)?.[1] || '';
    const bufferConvId = progressive?.conversationId || '';
    const bufferMatchesConv = !currentConvId || !bufferConvId || bufferConvId.endsWith(currentConvId);
    const bufferReady = progressive && progressive.mode !== 'off' && progressive.buffer.size > domCount && bufferMatchesConv;
    if (!bufferReady) {
      // Gemini uses a custom INFINITE-SCROLLER element for chat history
      let scroller = document.querySelector('infinite-scroller.chat-history') ||
                     document.querySelector('infinite-scroller');
      if (!scroller) {
        // Fallback: search all elements including custom tags
        for (let attempt = 0; attempt < 10; attempt++) {
          const scrollables = [...document.querySelectorAll('*')].filter(el => {
            return el.scrollHeight > el.clientHeight + 200 && el.scrollHeight > 500;
          });
          scroller = scrollables.sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || null;
          if (scroller) {
            console.debug('[LISA] Gemini scroller found on attempt', attempt, '—', scroller.tagName, 'scrollH:', scroller.scrollHeight);
            break;
          }
          console.debug('[LISA] Gemini no scrollable container yet, attempt', attempt);
          await new Promise(r => setTimeout(r, 500));
        }
      } else {
        console.debug('[LISA] Gemini infinite-scroller found — scrollH:', scroller.scrollHeight);
      }
      if (scroller) {
        // Scroll to top to lazy-load older messages
        const step = Math.floor(scroller.clientHeight / 2);
        let lastH = scroller.scrollHeight;
        let stableCount = 0;
        scroller.scrollTop = 0;
        await new Promise(r => setTimeout(r, 500));
        for (let i = 0; i < 200; i++) {
          scroller.scrollTop = 0;
          await new Promise(r => setTimeout(r, 300));
          const curH = scroller.scrollHeight;
          if (curH === lastH) { stableCount++; if (stableCount >= 4) break; }
          else { stableCount = 0; lastH = curH; }
        }
        // Return to bottom
        scroller.scrollTop = scroller.scrollHeight;
        await new Promise(r => setTimeout(r, 300));
        console.debug('[LISA] Gemini scroll sweep complete — scrollH:', scroller.scrollHeight);
      }
    }
    const turns = document.querySelectorAll('.conversation-container');

    // Gemini's screen-reader labels ("You said", "Gemini said", "Show thinking", …),
    // multilingual. They can sit after a newline, Markdown marks or one another,
    // so strip them repeatedly from the start of each block.
    const geminiPrefix = /^[\s\u200b#>*_-]*(?:Vous avez dit|You said|Afficher le raisonnement|Show thinking|Gemini a dit|Gemini said|Has dicho|Dijiste|Gemini ha dicho|Gemini dijo|Du hast gesagt|Gemini hat gesagt|Gemini sagte)\s*:?/i;

    const stripPrefixes = (blocks) => {
      for (const block of blocks) {
        if (block.v) {
          let v = block.v;
          for (let k = 0; k < 4 && geminiPrefix.test(v); k++) v = v.replace(geminiPrefix, '');
          block.v = v.trim();
        }
      }
      return blocks.filter(b => b.v && b.v.length > 0);
    };

    for (const turn of turns) {
      // User message
      const userQuery = turn.querySelector('[class*="user-query"]');
      if (userQuery) {
        const blocks = await this.parseMessageContent(userQuery, 'user');
        const cleaned = stripPrefixes(blocks);
        if (cleaned.length > 0) messages.push(cleaned);
      }

      // Assistant response — target presented-response-container to skip empty header/footer
      const response = turn.querySelector('.presented-response-container') || turn.querySelector('[class*="response-container"]');
      if (response) {
        const blocks = await this.parseMessageContent(response, 'assistant');
        const cleaned = stripPrefixes(blocks);
        if (cleaned.length > 0) messages.push(cleaned);
      }
    }

    return messages;
  }

  // Generic fallback extraction
  async extractCopilotMessages() {
    const messages = [];
    // Shared turn finder in copilot-parser.js (loaded first on Copilot pages):
    // copilot.com's data-testid markup, old class names as fallback.
    const allMessages = typeof window.__lisaCopilotCollectAll === 'function'
      ? await window.__lisaCopilotCollectAll()
      : (typeof window.__lisaCopilotTurns === 'function' ? window.__lisaCopilotTurns() : []);

    const seen = new Set();
    for (const msg of allMessages) {
      const blocks = await this.parseMessageContent(msg.el, msg.role);
      if (blocks.length > 0) {
        const key = blocks.map(b => b.v || '').join('').substring(0, 100);
        if (seen.has(key)) continue;
        seen.add(key);
        messages.push(blocks);
      }
    }
    return messages;
  }

  async extractGrokMessages() {
    const messages = [];
    // Scroll sweep for virtualised Grok conversations
    const progressive = window.lisaProgressive;
    const domCount = document.querySelectorAll('.relative.group.flex.flex-col.justify-center.w-full').length;
    const bufferReady = progressive && progressive.mode !== 'off' && progressive.buffer.size > domCount;
    if (!bufferReady) {
      let scroller = null;
      for (let attempt = 0; attempt < 10; attempt++) {
        const scrollables = [...document.querySelectorAll('div, main')].filter(el => {
          const s = getComputedStyle(el);
          return (s.overflowY === 'auto' || s.overflowY === 'scroll')
                 && el.scrollHeight > el.clientHeight + 200;
        });
        scroller = scrollables.sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || null;
        if (scroller) {
          console.debug('[LISA] Grok scroller found on attempt', attempt, '— scrollH:', scroller.scrollHeight);
          break;
        }
        console.debug('[LISA] Grok no scrollable container yet, attempt', attempt);
        await new Promise(r => setTimeout(r, 500));
      }
      if (!scroller) scroller = document.querySelector('main');
      if (scroller && progressive) {
        await progressive.performScrollSweep(scroller);
      } else if (scroller) {
        scroller.scrollTop = 0;
        await new Promise(r => setTimeout(r, 700));
      }
    }
    const messageWrappers = document.querySelectorAll('.relative.group.flex.flex-col.justify-center.w-full');
    
    for (const wrapper of messageWrappers) {
      const hasItemsEnd = wrapper.className.includes('items-end');
      const hasItemsStart = wrapper.className.includes('items-start');
      
      let role = null;
      if (hasItemsEnd) role = 'user';
      else if (hasItemsStart) role = 'assistant';
      
      if (!role) continue;
      
      const messageBubble = wrapper.querySelector('[class*="message-bubble"]');
      if (!messageBubble) continue;
      
      const blocks = await this.parseMessageContent(messageBubble, role);
      if (blocks.length > 0) {
        messages.push(blocks);
      }
    }
    
    return messages;
  }

  async extractPerplexityMessages() {
    // Try API capture first for full conversation history
    const apiCapture = window.__LISA_PERPLEXITY_API_CAPTURE;
    if (apiCapture) {
      try {
        const apiResult = await apiCapture.extractViaAPI();
        if (apiResult && apiResult.messages && apiResult.messages.length > 0) {
          const messages = [];
          for (const msg of apiResult.messages) {
            messages.push([{
              t: msg.role === 'user' ? 'u' : 'a_text',
              role: msg.role,
              v: msg.content
            }]);
          }
          return messages;
        }
      } catch (e) {
        console.debug('[LISA] Perplexity API failed, falling back to DOM:', e);
      }
    }
    // Fallback: DOM extraction
    const messages = [];
    // Scope to conversation container to avoid sidebar noise
    const container = document.querySelector('.scrollable-container') || document;
    // Walk all user queries and assistant responses in DOM order
    // (Perplexity may start with an assistant response before any user query)
    const allEls = container.querySelectorAll('span[class*="whitespace-pre-line"], div.prose');
    for (const el of allEls) {
      const isUser = el.tagName === 'SPAN' && el.className.includes('whitespace-pre-line');
      const role = isUser ? 'user' : 'assistant';
      const blocks = await this.parseMessageContent(el, role);
      if (blocks.length > 0) messages.push(blocks);
    }
    return messages;
  }

  async extractPoeMessages() {
    const messages = [];
    const container = document.querySelector('[class*="ChatMessagesScrollWrapper_scrollableContainer"]') || document;
    // Scroll to load virtualized messages
    if (container.scrollTop !== undefined) {
      // Poe uses flex-direction: column-reverse — scrollTop goes negative to scroll up
      const isReversed = getComputedStyle(container).flexDirection === 'column-reverse';
      let stableCount = 0;
      let lastHeight = container.scrollHeight;
      const step = container.clientHeight * 0.8;
      for (let i = 0; i < 50; i++) {
        if (isReversed) {
          container.scrollTop = container.scrollTop - step;
        } else {
          container.scrollTop = Math.max(0, container.scrollTop - step);
        }
        container.dispatchEvent(new Event('scroll', { bubbles: true }));
        await new Promise(r => setTimeout(r, 400));
        if (container.scrollHeight !== lastHeight) {
          stableCount = 0;
          lastHeight = container.scrollHeight;
        } else {
          stableCount++;
          const atEnd = isReversed
            ? Math.abs(container.scrollTop) >= (container.scrollHeight - container.clientHeight - 10)
            : container.scrollTop <= 0;
          if (stableCount >= 3 && atEnd) break;
        }
      }
      container.scrollTop = isReversed ? 0 : container.scrollHeight;
      await new Promise(r => setTimeout(r, 500));
    }
    // Each ChatMessage is one user or assistant message
    const chatMsgs = container.querySelectorAll('[class*="ChatMessage_chatMessage"]');
    const converter = window.__lisaHtmlToMarkdown;
    for (const msg of chatMsgs) {
      const isUser = !!msg.querySelector('[class*="rightSideMessageBubble"]');
      let el = null;
      if (isUser) {
        el = msg.querySelector('[class*="Message_messageTextContainer"]');
      } else {
        el = msg.querySelector('[class*="Markdown_markdownContainer"]');
      }
      if (el) {
        if (converter) {
          // Use shared HTML-to-markdown for clean text extraction
          const role = isUser ? 'user' : 'assistant';
          const cleanText = converter.extractAsMarkdown(el);
          if (cleanText) {
            messages.push([{
              t: role === 'user' ? 'u' : 'a_text',
              role: role,
              v: cleanText
            }]);
          }
        } else {
          const blocks = await this.parseMessageContent(el, isUser ? 'user' : 'assistant');
          if (blocks.length > 0) messages.push(blocks);
        }
      }
    }
    return messages;
  }
  async extractHuggingChatMessages() {
    const messages = [];
    const scroller = document.querySelector('.scrollbar-custom');
    if (scroller) {
      const isReversed = getComputedStyle(scroller).flexDirection === 'column-reverse';
      let stableCount = 0;
      let lastHeight = scroller.scrollHeight;
      const step = scroller.clientHeight * 0.8;
      for (let i = 0; i < 50; i++) {
        if (isReversed) {
          scroller.scrollTop = scroller.scrollTop - step;
        } else {
          scroller.scrollTop = Math.max(0, scroller.scrollTop - step);
        }
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        await new Promise(r => setTimeout(r, 400));
        if (scroller.scrollHeight !== lastHeight) {
          stableCount = 0;
          lastHeight = scroller.scrollHeight;
        } else {
          stableCount++;
          const atEnd = isReversed
            ? Math.abs(scroller.scrollTop) >= (scroller.scrollHeight - scroller.clientHeight - 10)
            : scroller.scrollTop <= 0;
          if (stableCount >= 3 && atEnd) break;
        }
      }
      scroller.scrollTop = isReversed ? 0 : scroller.scrollHeight;
      await new Promise(r => setTimeout(r, 500));
    }
    const allMsgs = document.querySelectorAll('[data-message-type="user"], [data-message-role="assistant"]');
    for (const msg of allMsgs) {
      const isUser = msg.dataset.messageType === 'user';
      let el = null;
      if (isUser) {
        el = msg.querySelector('.whitespace-pre-wrap, .whitespace-pre-line') || msg;
      } else {
        el = msg.querySelector('.prose');
      }
      if (el) {
        const blocks = await this.parseMessageContent(el, isUser ? 'user' : 'assistant');
        if (blocks.length > 0) messages.push(blocks);
      }
    }
    return messages;
  }
  async extractMetaAIMessages() {
    const messages = [];
    const scroller = document.querySelector('.overflow-y-auto, [class*="overscroll-y-contain"]');
    if (scroller) {
      const isReversed = getComputedStyle(scroller).flexDirection === 'column-reverse';
      let stableCount = 0;
      let lastHeight = scroller.scrollHeight;
      const step = scroller.clientHeight * 0.8;
      for (let i = 0; i < 50; i++) {
        if (isReversed) {
          scroller.scrollTop = scroller.scrollTop - step;
        } else {
          scroller.scrollTop = Math.max(0, scroller.scrollTop - step);
        }
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        await new Promise(r => setTimeout(r, 400));
        if (scroller.scrollHeight !== lastHeight) {
          stableCount = 0;
          lastHeight = scroller.scrollHeight;
        } else {
          stableCount++;
          const atEnd = isReversed
            ? Math.abs(scroller.scrollTop) >= (scroller.scrollHeight - scroller.clientHeight - 10)
            : scroller.scrollTop <= 0;
          if (stableCount >= 3 && atEnd) break;
        }
      }
      scroller.scrollTop = isReversed ? 0 : scroller.scrollHeight;
      await new Promise(r => setTimeout(r, 500));
    }
    const allMsgs = document.querySelectorAll('[data-message-type="user"], [data-testid="assistant-message"]');
    for (const msg of allMsgs) {
      const isUser = msg.dataset.messageType === 'user';
      let el = null;
      if (isUser) {
        el = msg.querySelector('span[class*="break-words"][class*="text-response"]')
          || msg.querySelector('span.break-words');
        if (el) {
          const blocks = await this.parseMessageContent(el, isUser ? 'user' : 'assistant');
          if (blocks.length > 0) messages.push(blocks);
        }
      } else {
        const clone = msg.cloneNode(true);
        clone.querySelectorAll('button, svg, [role="button"]').forEach(e => e.remove());
        const mdEls = clone.querySelectorAll('.markdown-content, [class*="markdown-content"]');
        const allBlocks = [];
        for (const mdEl of mdEls) {
          const text = mdEl.textContent?.trim() || '';
          if (text === 'Show thinking' || text === 'Hide thinking' || text.length === 0) continue;
          const blocks = await this.parseMessageContent(mdEl, 'assistant');
          if (blocks.length > 0) allBlocks.push(...blocks);
        }
        if (allBlocks.length > 0) messages.push(allBlocks);
      }
    }
    return messages;
  }
  async extractDeepSeekMessages() {
    const messages = [];
    // Scroll sweep for virtualised DeepSeek conversations
    const progressive = window.lisaProgressive;
    const domCount = document.querySelectorAll('.ds-message').length;
    const currentConvId = window.location.pathname.match(/\/(?:chat|c)\/(?:s\/)?([a-zA-Z0-9-]+)/)?.[1] || '';
    const bufferConvId = progressive?.conversationId || '';
    const bufferMatchesConv = !currentConvId || !bufferConvId || bufferConvId.endsWith(currentConvId);
    const bufferReady = progressive && progressive.mode !== 'off' && progressive.buffer.size > domCount && bufferMatchesConv;
    if (!bufferReady) {
      let scroller = null;
      for (let attempt = 0; attempt < 10; attempt++) {
        const scrollables = [...document.querySelectorAll('div, main')].filter(el => {
          const s = getComputedStyle(el);
          return (s.overflowY === 'auto' || s.overflowY === 'scroll')
                 && el.scrollHeight > el.clientHeight + 200;
        });
        scroller = scrollables.sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || null;
        if (scroller) {
          console.debug('[LISA] DeepSeek scroller found on attempt', attempt, '— scrollH:', scroller.scrollHeight);
          break;
        }
        console.debug('[LISA] DeepSeek no scrollable container yet, attempt', attempt);
        await new Promise(r => setTimeout(r, 500));
      }
      if (!scroller) scroller = document.querySelector('.ds-scroll-area, main');
      if (scroller && progressive) {
        await progressive.performScrollSweep(scroller);
      } else if (scroller) {
        scroller.scrollTop = 0;
        await new Promise(r => setTimeout(r, 700));
      }
    }
    const messageContainers = document.querySelectorAll('.ds-message');

    for (const container of messageContainers) {
      // Assistant messages have .ds-markdown content, user messages don't
      const hasMarkdown = container.querySelector('.ds-markdown') !== null;
      const role = hasMarkdown ? 'assistant' : 'user';
      const blocks = await this.parseMessageContent(container, role);
      if (blocks.length > 0) {
        messages.push(blocks);
      }
    }
    // Prepend virtualised messages from progressive buffer
    if (window.lisaProgressive && window.lisaProgressive.buffer.size > 0) {
      const domKeys = new Set(
        messages.flatMap(mb => mb.map(b => (b.v || '').replace(/\s+/g, ' ').substring(0, 200)))
      );
      const missing = Array.from(window.lisaProgressive.buffer.values())
        .filter(b => {
          const key = (b.v || '').replace(/\s+/g, ' ').substring(0, 200);
          return !domKeys.has(key);
        })
        .sort((a, b) => (a.seq || 0) - (b.seq || 0) || a.capturedAt.localeCompare(b.capturedAt))
        .map(b => [{ t: b.t, role: b.role, v: b.v }]);
      if (missing.length > 0) messages.unshift(...missing);
    }

    return messages;
  }

  async extractGenericMessages() {
    const messages = [];
    
    // Try common patterns
    const selectors = [
      '[role="article"]',
      '[class*="message"]',
      '[class*="Message"]',
      '[class*="chat"]',
      '.user-message, .assistant-message, .bot-message'
    ];
    
    for (const selector of selectors) {
      const elements = document.querySelectorAll(selector);
      if (elements.length > 0) {
        for (const el of elements) {
          const isUser = el.classList?.contains('user') ||
                        el.getAttribute('data-role') === 'user';
          const role = isUser ? 'user' : 'assistant';
          const blocks = await this.parseMessageContent(el, role);
          if (blocks.length > 0) {
            messages.push(blocks);
          }
        }
        break;
      }
    }
    
    return messages;
  }

  // Extract relationships between concepts (code dependencies, topic flows)
  extractRelationships() {
    const relationships = [];
    const codeBlocks = this.blocks.filter(b => b.t === "code");
    const textBlocks = this.blocks.filter(b => b.t === "a_text" || b.t === "u");
    
    // Code file dependencies
    const files = codeBlocks.map(b => b.file).filter(f => f);
    for (let i = 1; i < codeBlocks.length; i++) {
      if (codeBlocks[i].file && codeBlocks[i-1].file) {
        relationships.push({
          t: "relationship",
          subject: codeBlocks[i-1].file,
          predicate: "followed_by",
          object: codeBlocks[i].file
        });
      }
    }
    
    // Detect imports/dependencies in code
    for (const block of codeBlocks) {
      const importMatches = block.v.match(/import\s+[\w{}\s,]+\s+from\s+["']([^"']+)["']/g) || [];
      const requireMatches = block.v.match(/require\(["']([^"']+)["']\)/g) || [];
      
      for (const imp of [...importMatches, ...requireMatches]) {
        const module = imp.match(/["']([^"']+)["']/)?.[1];
        if (module && block.file) {
          relationships.push({
            t: "relationship",
            subject: block.file,
            predicate: "imports",
            object: module
          });
        }
      }
    }
    
    // Detect API calls (fetch, axios, POST/GET/PUT/DELETE endpoints)
    const allText = this.blocks.map(b => b.v || "").join("\n");
    const apiPatterns = [
      /fetch\(['"]([^'"]+)['"]/g,
      /(?:POST|GET|PUT|DELETE|PATCH)\s+(\/api\/[\w\-\/]+)/g,
      /\.(?:post|get|put|delete|patch)\(['"]([^'"]+)['"]/g
    ];
    
    for (const block of codeBlocks) {
      if (!block.file) continue;
      for (const pattern of apiPatterns) {
        const re = new RegExp(pattern.source, pattern.flags);
        let match;
        while ((match = re.exec(block.v)) !== null) {
          const endpoint = match[1];
          if (endpoint && endpoint.length > 3) {
            relationships.push({
              t: "relationship",
              subject: block.file,
              predicate: "calls",
              object: endpoint
            });
          }
        }
      }
    }
    
    // Detect git commit → file relationships
    const commitPattern = /(?:commit|committed|pushed)\s+(?:to\s+)?(?:[`'"]?)([a-f0-9]{7,40})(?:[`'"]?)/gi;
    const commitMatches = allText.matchAll(commitPattern);
    const mentionedFiles = [...new Set(codeBlocks.map(b => b.file).filter(f => f))];
    
    for (const match of commitMatches) {
      const commitHash = match[1];
      for (const file of mentionedFiles) {
        relationships.push({
          t: "relationship",
          subject: commitHash,
          predicate: "implements",
          object: file
        });
      }
    }
    
    // Detect branch → commit relationships
    const branchPattern = /(?:branch|origin\/)([\w\-\/]+)/gi;
    const branchMatches = allText.matchAll(branchPattern);
    const commitHashes = [...allText.matchAll(/([a-f0-9]{7,40})/g)].map(m => m[1]);
    
    for (const match of branchMatches) {
      const branch = match[1];
      if (branch === 'main' || branch === 'master' || branch.length < 3) continue;
      for (const hash of [...new Set(commitHashes)].slice(0, 5)) {
        relationships.push({
          t: "relationship",
          subject: branch,
          predicate: "contains",
          object: hash
        });
      }
    }
    
    // Deduplicate relationships
    const seen = new Set();
    return relationships.filter(r => {
      const key = r.subject + r.predicate + r.object;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  // Generate handoff "next" blocks with resolution tracking
  // Generate handoff "next" blocks with resolution tracking
  generateNextBlocks() {
    const tasks = [];
    const allBlocks = this.blocks;
    const allText = allBlocks.filter(b => b.t === "a_text" || b.t === "u").map(b => b.v || "").join("\n");

    // Resolution signals — if these appear AFTER a task mention, mark it resolved
    const resolutionPatterns = [
      /\u2705/g,                          // ✅ emoji
      /\bfixed\b/gi,
      /\bdone\b/gi,
      /\bdeployed\b/gi,
      /\bcommitted\b/gi,
      /\bresolved\b/gi,
      /\bcompleted\b/gi,
      /\bworking now\b/gi,
      /\bmerged\b/gi,
      /\bshipped\b/gi,
      /\bpushed\b/gi,
      /Syntax OK/gi,
      /SYNTAX OK/gi
    ];

    // Task detection patterns — capture full actionable sentences
    const todoPatterns = [
      { regex: /(?:^|\n)\s*TODO:?\s+([A-Za-z].{9,299})/gi, type: "todo", priority: "high" },
      { regex: /(?:^|\n)\s*FIXME:?\s+([A-Za-z].{9,299})/gi, type: "fixme", priority: "high" },
      { regex: /(?:we |I )?(?:need to|must)\s+(?:implement|add|fix|create|update|remove|refactor|deploy|test|verify)\s+(.{10,300})/gi, type: "planned", priority: "medium" },
      { regex: /(?:not yet|still needs?)\s+(?:fixed|implemented|done|deployed|tested|resolved):?\s*(.{10,300})?/gi, type: "pending", priority: "medium" },
      { regex: /(?:^|\n)\s*(?:Bug|Issue|BUG|ISSUE):?\s+(.{10,300})/gm, type: "bug", priority: "high" }
    ];

    // Extract tasks with their position in conversation
    for (const { regex, type, priority } of todoPatterns) {
      const re = new RegExp(regex.source, regex.flags);
      let match;
      while ((match = re.exec(allText)) !== null) {
        const rawAction = (match[1] || '').trim().replace(/[.,;:]+$/, "");
        const action = rawAction.length > 200
          ? rawAction.substring(0, rawAction.lastIndexOf(" ", 200)).trim() || rawAction.substring(0, 200)
          : rawAction;
        if (action.length < 10) continue;

        // --- Universal filters: catch false positives from all user types ---

        // Filter 1: Code/regex fragments (original)
        if (/[\\\/{}()\[\]|^$*+?].*[\\\/{}()\[\]|^$*+?]/.test(action)) continue;
        if (/^[^a-zA-Z]*$/.test(action)) continue;
        if ((action.match(/[^a-zA-Z0-9\s.,!?;:\-]/g) || []).length > action.length * 0.3) continue;

        // Filter 2: Terminal/grep output — line starts with file path or $ prompt
        const lineStart = allText.lastIndexOf("\n", match.index);
        const lineContext = allText.substring(lineStart + 1, match.index + action.length);
        if (/^\/[\w\-\.\/]+:\d+:/.test(lineContext)) continue;        // grep output: /path/file.js:42:
        if (/^\s*\$\s/.test(lineContext)) continue;                    // terminal prompt: $ command
        if (/^@\w+.*\$/.test(lineContext)) continue;                   // codespaces prompt: @user $ 

        // Filter 3: Array/object literals — task text is inside quotes in an array
        if (/^['"\[]/.test(action)) continue;                          // starts with quote or bracket
        if (/['"],\s*$/.test(action)) continue;                        // ends with quote-comma (array item)
        if (/^\s*['"].*['"],?\s*$/.test(action.split("\n")[0])) continue; // single quoted string

        // Filter 4: Code patterns — variable assignments, function calls, imports
        if (/^[a-z_$][\w$]*\s*[:=({]/.test(action)) continue;         // variable = / obj: / func(
        if (/^(const|let|var|function|class|import|export|return)\s/.test(action)) continue;
        if (/^(grep|sed|awk|cat|echo|cd|git|npm|pip|node|python)\s/.test(action)) continue;

        tasks.push({
          action,
          type,
          priority,
          position: match.index
        });
      }
    }

    // Check each task for resolution — wider window (2000 chars) to catch
    // resolutions that happen further downstream in the conversation
    const resolvedTasks = [];
    const openTasks = [];

    for (const task of tasks) {
      const textAfterTask = allText.substring(task.position);
      const isResolved = resolutionPatterns.some(pattern => {
        const re = new RegExp(pattern.source, pattern.flags);
        return re.test(textAfterTask.substring(0, 2000));
      });

      if (isResolved) {
        resolvedTasks.push(task);
      } else {
        openTasks.push(task);
      }
    }

    // Detect unanswered questions from last user message
    const lastUserMsg = [...allBlocks].reverse().find(b => b.t === "u");
    if (lastUserMsg?.v?.includes("?") && lastUserMsg.v.length > 15) {
      const questionText = lastUserMsg.v.trim().substring(0, 200);
      // Check if assistant responded after this question
      const lastUserIdx = allBlocks.lastIndexOf(lastUserMsg);
      const hasResponse = allBlocks.slice(lastUserIdx + 1).some(b => b.t === "a_text");
      if (!hasResponse) {
        openTasks.push({
          action: questionText,
          type: "unanswered_question",
          priority: "high",
          position: allText.length
        });
      }
    }

    
    // Build next blocks — open items first, then resolved
    const nextBlocks = [];
    const seen = new Set();
    
    for (const task of openTasks) {
      const key = task.action.toLowerCase().substring(0, 50);
      if (seen.has(key)) continue;
      seen.add(key);
      nextBlocks.push({
        t: "next",
        action: task.action,
        type: task.type,
        priority: task.priority,
        status: "open",
        owner: "next_instance",
        auto_detected: true
      });
    }
    
    for (const task of resolvedTasks) {
      const key = task.action.toLowerCase().substring(0, 50);
      if (seen.has(key)) continue;
      seen.add(key);
      nextBlocks.push({
        t: "next",
        action: task.action,
        type: task.type,
        priority: task.priority,
        status: "resolved",
        owner: "resolved",
        auto_detected: true
      });
    }
    
    // Return max 8 blocks: prioritize open items, then include resolved for context
    const openItems = nextBlocks.filter(b => b.status === "open").slice(0, 5);
    const resolvedItems = nextBlocks.filter(b => b.status === "resolved").slice(0, 3);
    return [...openItems, ...resolvedItems];
  }


  // Generate lightweight manifest for top of file (truncation detection)
  generateLiteManifest(totalBlockCount) {
    return {
      t: "manifest",
      lite: true,
      blockCount: totalBlockCount,
      timestamp: new Date().toISOString()
    };
  }

  // Generate summary block — executive brief for receiving AI instances
  generateSummaryBlock(nextBlocks) {
    const completed = [];
    const open = [];
    for (const block of nextBlocks) {
      if (block.resolved) {
        completed.push(block.action);
      } else {
        open.push(block.action);
      }
    }
    return {
      t: "summary",
      completed,
      open,
      warnings: []
    };
  }
  // Interleave checkpoint blocks every N turns for truncation resilience
  generateCheckpoints(conversationBlocks, interval = 15) {
    const result = [];
    let turnCount = 0;
    let sinceLastCheckpoint = [];
    let checkpointIndex = 0;
    for (const block of conversationBlocks) {
      result.push(block);
      if (block.t === 'u' || block.t === 'a_text') {
        sinceLastCheckpoint.push(block);
        turnCount++;
        if (turnCount % interval === 0) {
          result.push(this.buildCheckpointBlock(sinceLastCheckpoint, checkpointIndex, turnCount));
          checkpointIndex++;
          sinceLastCheckpoint = [];
        }
      }
    }
    return result;
  }

  buildCheckpointBlock(blocks, index, turnCount) {
    const text = blocks.map(b => b.v || '').join(' ');
    const stopwords = new Set(['this','that','with','from','have','been','will','would','could',
      'should','their','there','they','what','when','where','which','more','also','into',
      'your','about','just','like','some','than','then','them','these','those','were','very','well']);
    const freq = {};
    (text.toLowerCase().match(/\b[a-z]{4,}\b/g) || []).forEach(w => {
      if (!stopwords.has(w)) freq[w] = (freq[w] || 0) + 1;
    });
    const topConcepts = Object.entries(freq).sort((a,b) => b[1]-a[1]).slice(0, 5).map(([w]) => w);
    const lastUser      = [...blocks].reverse().find(b => b.t === 'u');
    const lastAssistant = [...blocks].reverse().find(b => b.t === 'a_text');
    return {
      t: 'checkpoint',
      role: 'system',
      checkpoint_index: index,
      turns_covered: turnCount,
      v: {
        segment_concepts:     topConcepts,
        last_user_turn:       (lastUser?.v      || '').substring(0, 150).replace(/\n/g, ' ').trim(),
        last_assistant_turn:  (lastAssistant?.v || '').substring(0, 150).replace(/\n/g, ' ').trim(),
        note: `Checkpoint ${index + 1} — context preserved through turn ${turnCount}.`
      }
    };
  }

  // Auto-generate anchor block — context summary for receiving AI
  generateAnchorBlock(conversationBlocks, nextBlocks, metaBlock) {
    const userBlocks      = conversationBlocks.filter(b => b.t === 'u');
    const assistantBlocks = conversationBlocks.filter(b => b.t === 'a_text');
    const codeBlocks      = conversationBlocks.filter(b => b.t === 'code');

    // Frequency analysis over all text content
    const allText = conversationBlocks
      .filter(b => b.v && (b.t === 'u' || b.t === 'a_text'))
      .map(b => b.v).join(' ');

    const stopwords = new Set(['this','that','with','from','have','been','will','would','could','should',
      'their','there','they','what','when','where','which','more','also','into','your','about',
      'just','like','some','than','then','them','these','those','were','very','well','said','does']);

    const wordFreq = {};
    (allText.toLowerCase().match(/[a-z]{4,}/g) || []).forEach(w => {
      if (!stopwords.has(w)) wordFreq[w] = (wordFreq[w] || 0) + 1;
    });
    const dominantConcepts = Object.entries(wordFreq)
      .sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w]) => w);

    // Key entities: capitalized terms + acronyms
    const entities = new Set();
    (allText.match(/[A-Z][a-zA-Z]{2,}/g) || []).forEach(e => entities.add(e));
    (allText.match(/[A-Z]{2,}/g) || []).forEach(e => entities.add(e));

    // Session register inference
    const techTerms    = ['function','class','algorithm','model','deploy','api','error','database','code','system'];
    const emotionTerms = ['feel','love','trust','believe','hope','fear','want','understand','care','human'];
    const lower = allText.toLowerCase();
    const techScore    = techTerms.filter(t => lower.includes(t)).length;
    const emotionScore = emotionTerms.filter(t => lower.includes(t)).length;
    const codeRatio    = codeBlocks.length / Math.max(conversationBlocks.length, 1);
    let register = 'conversational';
    if (codeRatio > 0.1 || techScore > 5)           register = 'technical';
    else if (emotionScore > 3 && techScore < 3)     register = 'philosophical';
    else if (techScore > 3  && emotionScore > 3)    register = 'mixed';

    // Core topic: page title stripped of platform suffix, or first user message
    let coreTopic = (typeof document !== 'undefined' ? document.title : '')
      .replace(/ [-|] (Claude|ChatGPT|Gemini|Grok|Mistral|DeepSeek|Copilot|Perplexity|Poe|HuggingChat|Meta AI).*/i, '').trim();
    if (!coreTopic || coreTopic.length < 5) {
      coreTopic = (userBlocks[0]?.v || '').substring(0, 100).replace(/\n/g, ' ').trim();
    }

    // Open tasks
    const openTasks = nextBlocks.filter(b => !b.resolved).map(b => b.action).filter(Boolean);

    return {
      t: 'anchor',
      role: 'system',
      v: {
        core_topic:        coreTopic,
        platform:          metaBlock.platform || 'unknown',
        message_count:     { user: userBlocks.length, assistant: assistantBlocks.length },
        dominant_concepts: dominantConcepts,
        key_entities:      [...entities].slice(0, 10),
        session_register:  register,
        open_tasks:        openTasks,
        generated_by:      'LISA v' + ((() => { try { return chrome.runtime.getManifest().version; } catch (e) { return ''; } })())
      }
    };
  }

  // Build complete LISA-V with relationships and next blocks
  async finalize() {
    // --- Phase 1: Generate all derived blocks ---
    const relationships = this.extractRelationships();
    const nextBlocks = this.generateNextBlocks();

    // --- Phase 2: Rebuild blocks in truncation-proof order ---
    const conversationBlocks = [...this.blocks];
    this.blocks = [];

    // Line 1: meta (always first element)
    const metaIndex = conversationBlocks.findIndex(b => b.t === "meta");
    const metaBlock = metaIndex >= 0
      ? conversationBlocks.splice(metaIndex, 1)[0]
      : { t: "meta", id: "unknown", platform: "unknown", ver: "1.0", timestamp: new Date().toISOString() };
    if (this.apiMessageCount != null) metaBlock.apiMessageCount = this.apiMessageCount;
    if (this.filter) metaBlock.filter = this.filter;
    this.blocks.push(metaBlock);

    // Line 2: lite manifest — receiving AI knows file scope immediately
    const liteManifestIndex = this.blocks.length;
    this.blocks.push(this.generateLiteManifest(0)); // placeholder, updated below

    // Line 3: summary — executive brief (completed vs open tasks)
    this.blocks.push(this.generateSummaryBlock(nextBlocks));

    // Line 4: anchor — auto-generated context for receiving AI
    this.blocks.push(this.generateAnchorBlock(conversationBlocks, nextBlocks, metaBlock));
    // Line 5: instructions — tells any unfamiliar AI what to do with this file
    this.blocks.push({
      t: 'instructions',
      role: 'system',
      v: 'LISA-V verbatim export. Block types: u=user message, a_text=assistant response, code=code block, next=action item, rel=relationship. Read the anchor block above for session context and dominant concepts. Continue the conversation from the last turn. Integrity verified via per-block SHA-256 hashes and merkle root in the final manifest block.' +
        (this.filter ? ` PARTIAL EXPORT: only ${this.filter.kept} of ${this.filter.total} messages (${this.filter.label}) are included; this is not the whole conversation.` : '')
    });
    // Lines 6-N: next blocks — open tasks before any conversation content
    this.blocks.push(...nextBlocks);

    // Lines N+1+: conversation content with checkpoints every 15 turns
    this.blocks.push(...this.generateCheckpoints(conversationBlocks));

    // Relationships after conversation
    this.blocks.push(...relationships);

    // Lite manifest gets its final count before hashing: changing a block after
    // the Merkle root is computed made every export fail verification.
    this.blocks[liteManifestIndex].blockCount = this.blocks.length + 1;

    // Full manifest at bottom for integrity verification
    const merkleRoot = await this.getMerkleRoot();
    this.blocks.push({
      t: "manifest",
      merkleRoot: merkleRoot,
      blockCount: this.blocks.length + 1,
      timestamp: new Date().toISOString()
    });

    // Closing sys block
    this.blocks.push({
      t: "sys",
      v: "Session captured. " + this.blocks.length + " blocks. Ready for handoff."
    });

    return this;
  }

  // Export as JSONL string
  // Calculate Merkle root of all blocks
  async getMerkleRoot() {
    if (this.blocks.length === 0) return null;
    let hashes = [];
    for (const block of this.blocks) {
      hashes.push(await this.sha256(JSON.stringify(block)));
    }
    while (hashes.length > 1) {
      const next = [];
      for (let i = 0; i < hashes.length; i += 2) {
        const left = hashes[i];
        const right = hashes[i + 1] || left;
        next.push(await this.sha256(left + right));
      }
      hashes = next;
    }
    return hashes[0];
  }

  toJSONL() {
    return this.blocks.map(block => JSON.stringify(block)).join('\n');
  }

  // Export as object array
  toArray() {
    return this.blocks;
  }
  // Flatten blocks into messages format for backend compatibility
  getSmartTitle() {
    const platform = this.detectPlatform();
    if (platform === 'Claude Code') {
      const titlebar = document.querySelector('.epitaxy-titlebar');
      if (titlebar) {
        // Try child div first (works for extension compress/MD)
        const titleDiv = titlebar.querySelector('span.flex.min-w-0.items-center > div:first-child');
        if (titleDiv && titleDiv.textContent.trim().length > 0) {
          return titleDiv.textContent.trim();
        }
        // Fallback: innerText first line (LISA-V / changed DOM)
        const firstLine = (titlebar.innerText || '').split('\n')[0].trim();
        if (firstLine.length > 0) {
          return firstLine;
        }
      }
    }
    return document.title;
  }

  toMessages() {
    const messages = [];
    let currentRole = null;
    let currentContent = [];
    
    for (const block of this.blocks) {
      if (block.t === 'meta' || block.t === 'manifest' || block.t === 'sys' || 
          block.t === 'next' || block.t === 'relationship' || block.t === 'anchor' || 
          block.t === 'instructions' || block.t === 'summary' || block.t === 'checkpoint' || block.t === 'entities') continue;
      
      const role = block.t === 'u' ? 'user' : (block.t === 'code' ? (currentRole || 'assistant') : 'assistant');
      
      if (role !== currentRole && currentRole !== null) {
        messages.push({
          role: currentRole,
          content: currentContent.join('\n').trim(),
          index: messages.length
        });
        currentContent = [];
      }
      
      currentRole = role;
      if (block.t === 'code') {
        const lang = block.lang || '';
        const file = block.file ? `// ${block.file}\n` : '';
        currentContent.push(`\n\`\`\`${lang}\n${file}${block.v || ''}\n\`\`\`\n`);
      } else {
        currentContent.push(block.v || '');
      }
    }
    
    // Push last message
    if (currentRole && currentContent.length > 0) {
      messages.push({
        role: currentRole,
        content: currentContent.join('\n').trim(),
        index: messages.length
      });
    }
    
    return {
      platform: this.detectPlatform(),
      conversationId: this.conversationId,
      url: window.location.href,
      title: this.getSmartTitle(),
      extractedAt: new Date().toISOString(),
      messageCount: messages.length,
      messages: messages,
      // apiMessageCount is only ever set after a successful API capture
      // (see extractConversation() above) — this was previously missing
      // entirely, so SemanticAnalyzer.analyze()'s rawExtraction._captureMethod
      // || 'dom' fallback always labeled the result 'dom' even when the
      // capture had genuinely succeeded via API moments earlier.
      _captureMethod: this.apiMessageCount != null ? 'api' : 'dom'
    };
  }

  // Get stats
  getStats() {
    const codeBlocks = this.blocks.filter(b => b.t === 'code');
    const userMessages = this.blocks.filter(b => b.t === 'u');
    const assistantMessages = this.blocks.filter(b => b.t === 'a_text');
    
    const stats = {
      totalBlocks: this.blocks.length,
      codeBlocks: codeBlocks.length,
      userMessages: userMessages.length,
      assistantMessages: assistantMessages.length,
      languages: [...new Set(codeBlocks.map(b => b.lang))]
    };
    if (this.apiMessageCount != null) stats.apiMessageCount = this.apiMessageCount;
    return stats;
  }


  /**
   * Local disambiguation using compromise.js (Tier 1 — offline)
   * Enriches blocks with entity recognition and pronoun resolution.
   * Runs only if compromise.js (nlp) is available.
   */
  disambiguate() {
    if (typeof nlp === 'undefined' || typeof LocalDisambiguator === 'undefined') return;
    try {
      const allText = this.blocks
        .filter(b => b.t === 'u' || b.t === 'a_text')
        .map(b => b.v || '')
        .join(' ');
      if (!allText || allText.length < 50) return;
      const entities = LocalDisambiguator.extractEntities(allText);
      const entityIndex = {
        people: entities.people,
        organizations: entities.orgs,
        places: entities.places,
        topics: entities.topics
      };
      let totalReplacements = 0;
      for (const block of this.blocks) {
        if (block.t !== 'u' && block.t !== 'a_text') continue;
        if (!block.v || block.v.length < 10) continue;
        const result = LocalDisambiguator.resolvePronouns(block.v);
        if (result.resolved) {
          block.v = result.text;
          totalReplacements += result.replacements;
        }
      }
      if (entities.people.length + entities.orgs.length + entities.places.length + entities.topics.length > 0) {
        this.blocks.push({
          t: 'entities',
          v: entityIndex,
          method: 'compromise-local'
        });
      }
      if (totalReplacements > 0) {
        console.debug(`[LISA] Local disambiguation: ${totalReplacements} pronoun replacements, ${Object.values(entityIndex).flat().length} entities found`);
      }
    } catch (err) {
      console.warn('[LISA] Local disambiguation failed:', err.message);
    }
  }
}
// Make available globally
window.LisaVParser = LisaVParser;

// Listen for extraction requests via LISA-V
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'copyToClipboard') {
    navigator.clipboard.writeText(request.text).then(() => {
      sendResponse({ success: true });
    }).catch(err => {
      // Fallback: textarea copy
      const ta = document.createElement('textarea');
      ta.value = request.text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      sendResponse({ success: true });
    });
    return true;
  }
  if (request.action === 'extractViaLisaV') {
    (async () => {
      try {
        const parser = new LisaVParser();
        await parser.extractConversation();
        await parser.finalize();
        const messagesData = parser.toMessages();
        sendResponse({ success: true, data: messagesData });
      } catch (error) {
        console.error('[LISA] LISA-V extraction error:', error);
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true; // Keep channel open for async
  }
});
