// LISA - Semantic Compression Engine
// Background Service Worker (Manifest V3)
// v0.53.0 - LISA Suite: Check with Inference Shield, one credit balance across the suite

// The version shown and written into exports comes from manifest.json only (0.53.5 shipped with "0.53.4" typed
// in five places because they were bumped by hand).
const LISA_VERSION = chrome.runtime.getManifest().version;

// Shared snapshot schema — one definition of where content lives.
// Must load before any code that reads snapshots.
importScripts('../shared/snapshot-shim.js');

// Reused by the ACM handoff pipeline so it matches the popup's own
// Compress button exactly (SemanticAnalyzer.analyze -> compress ->
// buildLeanExport) instead of a lighter lookalike. Neither file touches
// document/window, so both load safely with no DOM in this context.
importScripts('../utils/semantic-analyzer.js');
importScripts('../shared/checkpoint-detect.js');
importScripts('../shared/export-builders.js');
// The AI sites LISA works on and their content scripts (0.53.7: asked for one site at a time).
importScripts('../shared/lisa-sites.js');
// Interface languages: the right-click menu titles (see shared/i18n.js).
importScripts('../shared/i18n.js', '../shared/i18n/fr.js', '../shared/i18n/es.js', '../shared/i18n/de.js', '../shared/i18n/ar.js', '../shared/i18n/ru.js', '../shared/i18n/zh.js', '../shared/i18n/ja.js', '../shared/i18n/ko.js');

// Safe text extraction — m.content can be a string, an array of
// content blocks (Claude API), or an object. Only strings pass through;
// arrays get their text parts joined; objects are skipped.
function msgText(m) {
  const raw = m && (m.content || m.text || m.v);
  if (!raw) return '';
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    return raw
      .filter(b => b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string')
      .map(b => b.text)
      .join('\n');
  }
  return '';
}

// Tokens too generic to anchor a conversation: time zones, format and
// protocol acronyms, and everyday words that TextRank promotes in chats
// about tools ("stop", "text").
const ANCHOR_GENERIC_ENTITIES = new Set(['UTC','GMT','API','APIS','URL','URLS','JSON','HTTP','HTTPS','HTML','PDF',
  'CLI','SDK','UI','UX','ID','IDS','FAQ','ETA','ASAP','FYI','TBD','EOD','PST','PDT','EST','EDT','CET','CEST','BST',
  'WARNING','TODO','LLM','LLMS']);
const ANCHOR_GENERIC_CONCEPTS = new Set(['stop','text','message','messages','time','today','thing','things','way',
  'question','questions','answer','reply','note','notes','list','word','words','page','section','item','items',
  'people','lot','stuff','minute','minutes','hour','hours','day','days','week']);

// key_entities without generic tokens or duplicates. (Acronyms that only
// occur inside a compound name are already dropped per message.)
function anchorEntities(values, max = 12) {
  // One entry per name: case-insensitive, and the longest form wins
  // ("SAT-CHAIN" folds into "SAT-CHAIN LLC").
  const unique = [];
  for (const v of values) {
    const k = v.toLowerCase();
    if (!unique.some(u => u.toLowerCase() === k)) unique.push(v);
  }
  return unique.filter(v => !ANCHOR_GENERIC_ENTITIES.has(v) &&
      !unique.some(w => w !== v && w.toLowerCase().startsWith(v.toLowerCase() + ' ')))
    .slice(0, max);
}

function anchorConcepts(terms, max) {
  return terms.filter(t => !t.split(' ').every(w => ANCHOR_GENERIC_CONCEPTS.has(w))).slice(0, max);
}

class LISACompressor {
  constructor() {
    this.compressionRatio = null;
  }

  // Semantic tokenization - identifies key concepts and structures
  tokenize(text) {
    if (!text) text = '';
    const tokens = {
      entities: this.extractEntities(text),
      concepts: this.extractConcepts(text),
      relationships: this.extractRelationships(text),
      intent: this.extractIntent(text),
      context: this.extractContext(text)
    };
    return tokens;
  }

  extractEntities(text) {
    const entities = [];
    // Common uppercase words that aren't real acronyms
    const acronymNoise = new Set(['OK','NO','IF','OR','ON','IN','AT','IS','IT','DO','SO','UP',
      'AM','PM','GET','SET','PUT','RUN','END','ADD','FIX','LOG','THE','AND','BUT','FOR','NOT',
      'ALL','HAS','HAD','LET','NEW','TRY','USE','VAR','WAS','GOT','DID','MAY','SAY','NOW',
      'TOP','KEY','MAP','MAX','MIN','DOM','DIV','CSS','TAB','ROW','COL','ERR','MSG','BTN',
      'SRC','OBJ','REF','OUT','RAW','OLD','RED','HIT','BAD','BIG','LOW','DONE','FOUND',
      'TRUE','FALSE','NULL','VOID','ELSE','THEN','FROM','WITH','THIS','THAT','NEXT','LAST',
      'FILE','LINE','NODE','NAME','TYPE','DATA','EACH','PUSH','PULL','STEP','TEST','WAIT',
      'QUICK','INDEX','ACTIVE','WORKING','MEMORY','INJECTION','REBIRTH','SMARTER','FULL',
      'STATE','SNAPSHOT','MODE','ADAPTIVE','CONVERSATION','RECENT','EARLIER','CONTEXT',
      'OPEN','CLOSE','START','BLOCK','CHECK','BUILD','MATCH','ABORT','REPLACE','UPDATE','ALSO','MAKE','JUST',
      'SAME','LIKE','GOOD','WANT','NEED','KEEP','LOOK','SHOW','GIVE','TAKE','COME','MANY','MUCH','VERY',
      'DELETE','DEPLOY','COMMIT','MERGE','FETCH','PATCH','RESET','DEBUG','PARSE','PRINT',
      'THROW','CATCH','BREAK','RETURN','SELECT','CREATE','INSERT','REMOVE','EXPORT','IMPORT',
      'TODO','FIXME','HACK','NOTE','ERROR','WARN','INFO',
      'EOF','PYEOF','RAWEOF','HEREDOC','ENDIF','ENDFOR','STDOUT','STDERR','ARGV',
      // LISA checkpoint section headers
      'CURRENT','OBJECTIVE','DECISIONS','RESOLVED','CONSTRAINTS','CAN','WILL','MUST','SHOULD']);
    const patterns = {
      urls: /https?:\/\/[^\s\"'<>)\]]+/g,
      emails: /[\w.-]+@[\w.-]+\.\w+/g,
      mentions: /@[a-zA-Z]\w{1,30}/g,
      hashtags: /#\w+/g,
      // Names kept whole: hyphenated ("SAT-CHAIN", "Inference-Shield"),
      // optionally with a company suffix ("SAT-CHAIN LLC", "Acme Inc").
      compoundNames: /\b[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+(?:\s(?:LLC|Inc|Ltd|GmbH|Corp|PLC|SAS|SARL)\b)?|\b[A-Z][A-Za-z0-9&]+\s(?:LLC|Inc|Ltd|GmbH|Corp|PLC|SAS|SARL)\b/g,
      technicalTerms: /\b[A-Z][A-Za-z0-9]+(?:[A-Z][a-z]+)+\b/g,
      // Not a file name's stem: CLAUDE.md, HANDOFF.md are files, not acronyms.
      acronyms: /\b[A-Z]{3,}\b(?!\.[a-z]{1,5}\b)/g
    };
    const compounds = [];
    // License keys are credentials, not names: never let them (or their
    // parts, "PAYG") become entities.
    text = String(text).replace(/\bLISA-(?:PAYG|PRO|TEAM|ENT)-[A-Z0-9]{8,}\b/gi, ' ');
    let withoutCompounds = text;
    for (const [type, pattern] of Object.entries(patterns)) {
      let matches = [...new Set(text.match(pattern) || [])];
      if (type === 'compoundNames') {
        // Never a license key, a hash-like token or a version string.
        // Every hyphen part capitalized or numeric ("SHA-256", "Inference-Shield"),
        // so sentence-initial words like "Two-session" or "Step-by-step" stay out.
        matches = matches.filter(m => m.length <= 40 && !/[A-Za-z0-9]{16,}/.test(m) &&
          m.split(/\s/)[0].split('-').every(part => /^[A-Z0-9]/.test(part)) &&
          m.split(/[-\s]/).some(part => /[A-Za-z]{2,}/.test(part)));  // not a regex range like A-Z
        compounds.push(...matches);
        withoutCompounds = compounds.reduce((t, c) => t.split(c).join(' '), text);
      }
      if (type === 'acronyms') matches = matches.filter(m => !acronymNoise.has(m) && m.length >= 3 &&
        // Only a part of a compound name here ("SAT" in "SAT-CHAIN LLC"), never on its own.
        !(compounds.some(c => c.split(/[-\s]/).includes(m)) && !new RegExp('(?<![\\w-])' + m + '(?![\\w-])').test(withoutCompounds)));
      if (type === 'technicalTerms') matches = matches.filter(m => m.length <= 40);
      if (type === 'hashtags') matches = matches.filter(m => !/^#[0-9a-fA-F]{3,8}$/.test(m) && !/^#\d+$/.test(m));
      if (type === 'mentions') matches = matches.filter(m => !/^@(?:staticmethod|classmethod|property|override|abstractmethod|dataclass|pytest|app|router|api|param|returns?|deprecated|todo|fixme|hack|suppress|noinspection)$/i.test(m));
      if (matches.length > 0) {
        entities.push({ type, values: matches.slice(0, 15) });
      }
    }
    return entities;
  }

  extractConcepts(text) {
    // TextRank: graph-based keyphrase extraction (PageRank over word co-occurrence)
    // Words that co-occur with other important words rank high, not just frequent ones
    const stopWords = new Set([
      // Determiners, pronouns, prepositions
      'the','is','at','which','on','a','an','and','or','but','in','with','to','for','of','as',
      'by','from','this','that','then','than','what','when','where','who','how','why',
      'will','would','could','should','have','been','were','here','there','just','also',
      'very','some','more','into','your','you','yours','their','them','they','those','these',
      'our','his','her','its','my','mine','we','she','he','him','myself','itself',
      // Common verbs and adverbs
      'done','being','like','only','already','about','many','much','think','right','worth',
      'still','even','well','good','want','need','know','make','take','give','given','come',
      'goes','going','went','said','says','tell','told','ask','asked','does','doing',
      'see','saw','look','show','showed','shown','now','new','before','after','full','exact',
      'next','last','back','same','each','sure','run','set','get','put','got','let',
      'try','keep','find','call','called','using','work','check','start','end','turn',
      'really','actually','basically','simply','perhaps','maybe','rather','quite','pretty',
      'again','both','own','such','other','another','either','neither','enough','almost',
      'always','never','often','sometimes','usually','might','must','shall','able','seem',
      'become','became','mean','means','meant','read','wrote','write','written','send','sent',
      'move','moved','left','leave','add','added','edit','edited','change','changed',
      'open','close','opened','closed','pass','passed','pull','push','follow','whole',
      'point','part','case','place','long','different','through','while','because','since',
      'until','during','above','below','over','under','around',
      // Chat noise
      'dear','dont','cant','wont','isnt','didnt','thats','yeah','yes','nope',
      'are','was','has','had','not','can','may','way','use','used',
      'line','things','every','between','first','second','third','bit','lot','couple',
      'ok','okay','thanks','thank','please','sorry','hey','hello','hi',
      // JS/code keywords (survive code-block stripping as discussion terms)
      'const','function','return','await','async','true','false','null','undefined',
      'catch','throw','class','super','export','import','typeof','instanceof',
      'file','files','string','number','object','array','value','result','output','input',
      'something','anything','everything','nothing','someone','anyone','everyone',
      'gonna','wanna','gotta','kinda','sorta','thing','stuff','went','just',
      'all','real','two','per','one','three','four','five','big','small','few','little'
    ]);
    // Step 1: pre-clean code artifacts
    const cleanedText = text
      .replace(/```[\s\S]*?```/g, ' ')           // fenced code blocks
      .replace(/`[^`]+`/g, ' ')                    // inline code
      .replace(/\b\w+\([^)]*\)/g, ' ')            // function calls like foo()
      .replace(/[{};=<>()\[\]]/g, ' ')              // code punctuation
      .replace(/\/\//g, ' ')                        // comment slashes
      .replace(/\bhttps?:\/\/\S+/g, ' ')            // URLs
      .replace(/\b[a-z]+[A-Z][a-zA-Z]*/g, (m) =>  // split camelCase
        m.replace(/([a-z])([A-Z])/g, '$1 $2'))
      .replace(/\//g, ' ');                         // split slash-joined words

    // Common contraction fragments and short noise
    const contractionNoise = new Set(['ll', 've', 're', 'don', 'won', 'isn', 'didn', 'couldn',
      'shouldn', 'wouldn', 'hasn', 'hadn', 'aren', 'weren', 'ain', 'hes', 'shes',
      'ill', 'ive', 'youre', 'theyre', 'weve', 'youve', 'youll', 'theyll',
      'pls', 'thx', 'gonna', 'wanna', 'gotta', 'kinda', 'sorta']);

    // Helper: extract candidate words from a text chunk
    const extractCandidates = (chunk) => {
      const rawWords = chunk.toLowerCase().split(/\s+/);
      const result = [];
      for (const raw of rawWords) {
        const word = raw.replace(/[^\w]/g, '');
        if (word.length > 2 && word.length <= 25 && !stopWords.has(word)
            && !contractionNoise.has(word)
            && !/\d{3,}/.test(word) && !word.includes('_')
            && !/^[a-f0-9]{8,}$/.test(word)) {
          result.push(word);
        }
      }
      return result;
    };

    // Step 2: split into sentences, extract candidates per sentence
    const sentences = cleanedText.split(/(?<=[.!?])\s+|\n+/).filter(s => s.trim().length > 0);
    const sentenceCandidates = sentences.map(s => extractCandidates(s));
    const allCandidates = sentenceCandidates.flat();
    if (allCandidates.length === 0) return [];

    // Frequency-based stopword detection: words in >25% of sentences are generic
    if (sentences.length >= 4) {
      const wordSentenceCount = {};
      for (const sc of sentenceCandidates) {
        const unique = new Set(sc);
        for (const w of unique) wordSentenceCount[w] = (wordSentenceCount[w] || 0) + 1;
      }
      const threshold = sentences.length * 0.25;
      const freqStopWords = new Set(
        Object.entries(wordSentenceCount).filter(([, c]) => c > threshold).map(([w]) => w)
      );
      if (freqStopWords.size > 0) {
        for (let i = 0; i < sentenceCandidates.length; i++) {
          sentenceCandidates[i] = sentenceCandidates[i].filter(w => !freqStopWords.has(w));
        }
        // Rebuild flat list
        allCandidates.length = 0;
        allCandidates.push(...sentenceCandidates.flat());
        if (allCandidates.length === 0) return [];
      }
    }

    // Step 3: build co-occurrence graph within sentence boundaries (window size = 4)
    const WINDOW = 4;
    const edges = {};   // edges[a][b] = co-occurrence count
    const degree = {};  // total edge weight per node
    for (const candidates of sentenceCandidates) {
      for (let i = 0; i < candidates.length; i++) {
        const a = candidates[i];
        for (let j = i + 1; j < Math.min(i + WINDOW, candidates.length); j++) {
          const b = candidates[j];
          if (a === b) continue;
          if (!edges[a]) edges[a] = {};
          if (!edges[b]) edges[b] = {};
          edges[a][b] = (edges[a][b] || 0) + 1;
          edges[b][a] = (edges[b][a] || 0) + 1;
          degree[a] = (degree[a] || 0) + 1;
          degree[b] = (degree[b] || 0) + 1;
        }
      }
    }

    // Step 4: run PageRank (10 iterations, damping = 0.85)
    const nodes = Object.keys(edges);
    if (nodes.length === 0) return [];
    const DAMPING = 0.85;
    const ITERATIONS = 10;
    let scores = {};
    const initScore = 1.0 / nodes.length;
    nodes.forEach(n => scores[n] = initScore);

    for (let iter = 0; iter < ITERATIONS; iter++) {
      const newScores = {};
      for (const node of nodes) {
        let sum = 0;
        const neighbors = edges[node] || {};
        for (const [neighbor, weight] of Object.entries(neighbors)) {
          if (degree[neighbor] > 0) {
            sum += (weight / degree[neighbor]) * (scores[neighbor] || 0);
          }
        }
        newScores[node] = (1 - DAMPING) / nodes.length + DAMPING * sum;
      }
      scores = newScores;
    }

    // Step 5: detect multi-word keyphrases within sentence boundaries
    const scoreValues = Object.values(scores);
    const medianScore = scoreValues.sort((a, b) => a - b)[Math.floor(scoreValues.length / 2)] || 0;
    const threshold = medianScore * 0.8;
    const phraseCounts = {};
    for (const candidates of sentenceCandidates) {
      for (let i = 0; i < candidates.length - 1; i++) {
        const a = candidates[i], b = candidates[i + 1];
        if ((scores[a] || 0) >= threshold && (scores[b] || 0) >= threshold) {
          const bigram = a + ' ' + b;
          phraseCounts[bigram] = (phraseCounts[bigram] || 0) + 1;
          // Check trigram
          if (i + 2 < candidates.length) {
            const c = candidates[i + 2];
            if ((scores[c] || 0) >= threshold) {
              const trigram = a + ' ' + b + ' ' + c;
              phraseCounts[trigram] = (phraseCounts[trigram] || 0) + 1;
            }
          }
        }
      }
    }
    // Promote phrases that appear 2+ times — sum component scores
    const phraseScores = {};
    const absorbedWords = new Set();
    for (const [phrase, count] of Object.entries(phraseCounts)) {
      if (count >= 2) {
        const parts = phrase.split(' ');
        phraseScores[phrase] = parts.reduce((sum, p) => sum + (scores[p] || 0), 0);
        parts.forEach(p => absorbedWords.add(p));
      }
    }
    // Dedup overlapping phrases — if two phrases share 2+ words, keep the higher-scoring one
    const sortedPhrases = Object.entries(phraseScores).sort((a, b) => b[1] - a[1]);
    const keptPhrases = {};
    const droppedPhraseWords = new Set();
    for (const [phrase, score] of sortedPhrases) {
      const parts = phrase.split(' ');
      const overlapCount = parts.filter(p => droppedPhraseWords.has(p)).length;
      if (overlapCount >= 2) continue;
      keptPhrases[phrase] = score;
      parts.forEach(p => droppedPhraseWords.add(p));
    }

    // Merge: deduplicated phrases + unabsorbed single words
    const merged = { ...keptPhrases };
    for (const [word, score] of Object.entries(scores)) {
      if (!absorbedWords.has(word)) merged[word] = score;
    }

    // Step 6: sort by score, return top 10
    const sorted = Object.entries(merged)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
    const maxScore = sorted[0]?.[1] || 1;
    return sorted.map(([term, score]) => ({
      term,
      weight: Math.max(1, Math.round((score / maxScore) * 10))
    }));
  }

  extractRelationships(text) {
    const relationships = [];
    
    const relationPatterns = [
      { pattern: /(\w+)\s+(?:requires?|depends on|needs)\s+(\w+)/gi, type: 'requires' },
      { pattern: /(\w+)\s+(?:implements?|builds|provides)\s+(\w+)/gi, type: 'implements' },
      { pattern: /(\w+)\s+(?:excludes?|replaces|overrides)\s+(\w+)/gi, type: 'excludes' },
      { pattern: /(\w+)\s+(?:references?|calls|uses|imports?)\s+(\w+)/gi, type: 'references' },
      { pattern: /(\w+)\s+(?:triggers?|causes?|leads? to|fires?)\s+(\w+)/gi, type: 'triggers' },
      { pattern: /(\w+)\s+(?:supports?|enables?|allows?)\s+(\w+)/gi, type: 'supports' },
      { pattern: /(\w+)\s+(?:contradicts?|conflicts? with|breaks?)\s+(\w+)/gi, type: 'contradicts' },
      { pattern: /(\w+)\s+(?:supersedes?|upgrades?|extends?)\s+(\w+)/gi, type: 'supersedes' }
    ];

    relationPatterns.forEach(({ pattern, type }) => {
      const matches = [...text.matchAll(pattern)];
      matches.forEach(match => {
        const subj = (match[1] || '').toLowerCase();
        const obj = (match[2] || '').toLowerCase();
        if (subj.length < 3 || obj.length < 3) return;
        const noise = new Set(['the','this','that','then','here','now','not','all','its','has','was','are','had','can','may','been','done','true','false','null','just','also','very','some','more','and','or','but','you','your','they','them','both','right','already','being','even','still','only','well','any','each','whenever','both','our','those','these']);
        if (noise.has(subj) || noise.has(obj)) return;
        relationships.push({
          type,
          subject: match[1],
          object: match[2]
        });
      });
    });

    return relationships;
  }

  extractIntent(text) {
    // Short text: check all sentences for question marks (user messages)
    // Long text: only check first sentence (avoids rhetorical Qs in assistant replies)
    const sentences = (text || '').split(/[.!?\n]/).map(s => s.trim()).filter(Boolean);
    const firstSentence = sentences[0] || '';
    const isShort = text.length < 500;
    const hasQuestion = isShort
      ? (sentences.some(s => /\?/.test(s)) || /(?:what|how|why|when|where|who|can|could|would|should)\b/i.test(text))
      : (/\?$/.test(firstSentence) || /^(?:what|how|why|when|where|who|can|could|would|should)/i.test(text));
    const intents = {
      question: hasQuestion,
      instruction: /^(?:please|could you|can you|would you|let's|make|create|build)/i.test(text),
      statement: true,
      agreement: /^(?:yes|sure|okay|agreed|right|correct)/i.test(text),
      disagreement: /^(?:no|not|incorrect|wrong|disagree)/i.test(text)
    };

    return Object.entries(intents)
      .filter(([, value]) => value)
      .map(([key]) => key)[0] || 'statement';
  }

  extractContext(text) {
    return {
      hasCode: /```|`\w+`/.test(text),
      hasUrls: /https?:\/\//.test(text),
      hasNumbers: /\d+/.test(text),
      length: text.length,
      sentences: text.split(/[.!?]+/).length
    };
  }

  // Working Memory Register — extract cognitive state from conversation
  extractWorkingMemory(messages) {
    const memory = {
      objectives: [],
      resolved: [],
      blocked: [],
      next: [],
      decisions: []
    };
    const seen = { objectives: new Set(), resolved: new Set(), blocked: new Set(), next: new Set(), decisions: new Set() };

    // Shape guard: compressed snapshots store `summary`, not `content`.
    // Without this, every message yields '' and the register returns
    // silently empty - indistinguishable from an uneventful session.
    const usable = messages.filter(m => msgText(m).length >= 15).length;
    if (messages.length > 0 && usable === 0) {
      const note = 'Unavailable - snapshot is compressed; original text not retained.';
      memory.objectives.push(note);
      memory.resolved.push({ text: note, source: 'guard' });
      memory.blocked.push({ text: note, source: 'guard' });
      memory.next.push({ text: note, source: 'guard' });
      memory.decisions.push({ text: note, source: 'guard' });
      return memory;
    }

    // Scan all messages for cognitive state signals
    for (let i = 0; i < messages.length; i++) {
      const text = msgText(messages[i]);
      if (!text || text.length < 15) continue;
      const lines = text.split('\n');
      const isRecent = i >= Math.floor(messages.length * 0.7);
      let inFence = false;

      for (let li = 0; li < lines.length; li++) {
        const trimmed = lines[li].trim();

        // Fence tracking: never scan inside code blocks
        if (/^```/.test(trimmed)) { inFence = !inFence; continue; }
        if (inFence) continue;
        if (!trimmed || trimmed.length < 10) continue;

        // POSITIVE RULE: scan only lines the author marked as structure
        const bulletMatch = /^(?:[-*\u2022\u2192\u2713\u2714\u2705\u26a0]|\[[ xX]\]|\d+\.)\s+/.exec(trimmed);
        const labelMatch = bulletMatch ? null
          : /^(?:blocked|todo|next|issue|waiting on|decision|fixed|done|resolved|shipped)\s*:/i.exec(trimmed);
        if (!bulletMatch && !labelMatch) continue;

        const marker = (bulletMatch || labelMatch)[0].toLowerCase();
        const body = trimmed.slice(marker.length).trim();
        if (body.length < 8 || body.length > 200) continue;
        const key = body.substring(0, 40).toLowerCase();

        // Resolved: completion markers, all messages
        if (/^[\u2713\u2714\u2705]/.test(marker) || /^\[[x]\]/.test(marker)
            || /^(?:fixed|done|resolved|shipped)\s*:/.test(marker)) {
          if (!seen.resolved.has(key)) {
            seen.resolved.add(key);
            memory.resolved.push({ text: body, source: 'extracted' });
          }
        }
        // Blocked: recency-gated
        else if (isRecent && (/^[\u26a0]/.test(marker) || /^(?:blocked|issue|waiting on)\s*:/.test(marker)
                 || /\b(?:blocked|stuck|waiting on|failing|broken|not working)\b/i.test(body))) {
          if (!seen.blocked.has(key)) {
            seen.blocked.add(key);
            memory.blocked.push({ text: body, source: 'extracted' });
          }
        }
        // Decisions: all messages, strong signals only
        else if (/^decision\s*:/.test(marker)
                 || /\b(?:we'?ll use|let'?s (?:replace|use|go with|keep|drop|add|build|make|switch)|decided to|agreed to|going with|the plan is)\b/i.test(body)) {
          if (!seen.decisions.has(key)) {
            let rationale = '';
            if (li < lines.length - 1) {
              const nextLine = lines[li + 1].trim();
              if (/^(?:because|since|the reason|that way|so that|this (?:means|ensures|prevents|avoids))/i.test(nextLine)) {
                rationale = nextLine;
              }
            }
            seen.decisions.add(key);
            memory.decisions.push({ text: rationale ? body + ' \u2014 ' + rationale : body, source: 'extracted' });
          }
        }
        // Next: recency-gated
        else if (isRecent && (/^(?:todo|next)\s*:/.test(marker) || /^\[ \]/.test(marker)
                 || /\b(?:next session|next step|still need to|remaining|upcoming)\b/i.test(body))) {
          if (!seen.next.has(key)) {
            seen.next.add(key);
            memory.next.push({ text: body, source: 'extracted' });
          }
        }
      }
    }
    // Extract current objective from last few user messages
    for (let i = messages.length - 1; i >= Math.max(0, messages.length - 10); i--) {
      if (messages[i].role !== 'user') continue;
      const text = msgText(messages[i]);
      if (!text || text.length < 15 || text.length > 300) continue;
      // Skip code outputs and confirmations
      if (/^(?:done|ok|yes|sure|syntax|match|both|empty|✅)/i.test(text.trim())) continue;
      if (/\b(?:let'?s|want to|can we|how about|I'?d like|please|build|create|add|fix|implement)\b/i.test(text)) {
        const clean = text.trim().split('\n')[0].substring(0, 150);
        if (!seen.objectives.has(clean.substring(0, 40))) {
          seen.objectives.add(clean.substring(0, 40));
          memory.objectives.push(clean);
          if (memory.objectives.length >= 3) break;
        }
      }
    }

    // Deduplicate: remove items from "next" that appear in "resolved"
    const resolvedLower = new Set(memory.resolved.map(r => r.text.toLowerCase().substring(0, 30)));
    memory.next = memory.next.filter(n => !resolvedLower.has(n.text.toLowerCase().substring(0, 30)));

    // Cap each category
    memory.objectives = memory.objectives.slice(0, 3);
    memory.resolved = memory.resolved.slice(-10);
    memory.blocked = memory.blocked.slice(-5);
    memory.next = memory.next.slice(-8);
    memory.decisions = memory.decisions.slice(-8);

    return memory;
  }

  // Artifact classifier — detect code block type from language hint + content
  classifyArtifact(lang, content) {
    lang = (lang || '').toLowerCase().trim();
    const c = (content || '').trim();
    // Shell commands
    if (lang === 'bash' || lang === 'sh' || lang === 'shell' || lang === 'zsh') {
      if (/^(git |npm |pip |cd |mkdir |rm |cp |mv |chmod |curl |wget |docker )/.test(c)) return 'command';
      if (/^(sed |grep |cat |head |tail |wc |find |awk )/.test(c)) return 'command';
      if (/^cat\s*>/.test(c) || /<<\s*'?[A-Z]+/.test(c)) return 'script';
      return 'command';
    }
    // Config files
    if (lang === 'json' || lang === 'yaml' || lang === 'yml' || lang === 'toml' || lang === 'ini' || lang === 'env') return 'config';
    if (/^{/.test(c) && /"[^"]+"\s*:/.test(c) && !lang) return 'config';
    // Output/logs
    if (!lang && (/^(Match count|Syntax OK|✅|❌|Total:|Error:|Warning:)/m.test(c) || /^\s*\d+[\s:]/m.test(c))) return 'output';
    // Diffs/patches
    if (lang === 'diff' || lang === 'patch' || /^[-+]{3}\s/.test(c) || /^@@\s/.test(c)) return 'patch';
    // SQL
    if (lang === 'sql' || /^(SELECT|INSERT|CREATE|ALTER|DROP|UPDATE)\s/i.test(c)) return 'query';
    // CSS
    if (lang === 'css' || lang === 'scss' || lang === 'less') return 'style';
    // HTML/markup
    if (lang === 'html' || lang === 'xml' || lang === 'svg') return 'markup';
    // Code (general)
    if (lang === 'javascript' || lang === 'js' || lang === 'typescript' || lang === 'ts' ||
        lang === 'python' || lang === 'py' || lang === 'python3' || lang === 'java' ||
        lang === 'c' || lang === 'cpp' || lang === 'rust' || lang === 'go') return 'code';
    // Infer from content if no language tag
    if (!lang) {
      if (/^(function |const |let |var |class |import |export |async |def |if \(|for \()/m.test(c)) return 'code';
      if (/^\$\s/.test(c)) return 'command';
    }
    return lang ? 'code' : 'text';
  }

  // Stable message ID — deterministic short hash from content + index
  messageId(text, index) {
    const input = (index || 0) + ':' + (text || '').substring(0, 200);
    let hash = 0;
    for (let i = 0; i < input.length; i++) {
      hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0;
    }
    return 'msg-' + (hash >>> 0).toString(36).padStart(6, '0');
  }

  // Density scorer for content analysis
  // Returns numeric score — higher means denser content. Used by the
  // percentile split to rank turns against each other, not against a
  // fixed threshold.
  scoreDensity(text) {
    if (!text || text.length < 10) return 0;
    let score = 0;
    // Code blocks (triple backtick)
    const codeBlocks = (text.match(/```/g) || []).length / 2;
    score += Math.min(codeBlocks, 3) * 3;
    // Inline code spans
    if (/`[^`]+`/.test(text)) score += 1;
    // LaTeX / math expressions
    if (/\\[[(]|\$\$.+?\$\$|\.(?:frac|sum|int|max|min)\b/s.test(text)) score += 3;
    // Numbered or bulleted lists (3+ items)
    const listItems = (text.match(/(?:^|\n)\s*(?:\d+[.)]\s|-\s|\*\s)/g) || []).length;
    if (listItems >= 3) score += 2;
    // Long message (500+ chars = substantive)
    if (text.length >= 500) score += 1;
    if (text.length >= 1500) score += 1;
    if (text.length >= 3000) score += 1;
    // URLs (reference material)
    const urls = (text.match(/https?:\/\//g) || []).length;
    if (urls >= 1) score += 1;
    // Technical terms (CamelCase or UPPER_CASE identifiers)
    const techTerms = (text.match(/\b[A-Z][a-z]+(?:[A-Z][a-z]+)+\b/g) || []).length;
    if (techTerms >= 3) score += 1;
    // File paths
    if (/(?:src|lib|dist|bin)\/\w+/.test(text)) score += 1;
    // Unfenced code: indented blocks or code-like syntax without backticks
    const indentedLines = (text.match(/(?:^|\n)(?:    |\t)\S.*/g) || []).length;
    if (indentedLines >= 4) score += 2;
    // Code syntax patterns (function/const/class/import/if/for without backticks)
    const codeSyntax = (text.match(/(?:^|\n)\s*(?:function |const |let |var |class |import |export |if \(|for \(|return |=>|\{$|\}$)/gm) || []).length;
    if (codeSyntax >= 3) score += 3;
    return score;
  }

  compress(conversation) {
    const compressed = {
      metadata: {
        lisaVersion: LISA_VERSION,
        platform: conversation.platform,
        conversationId: conversation.conversationId,
        originalUrl: conversation.url,
        title: conversation.title,
        compressedAt: new Date().toISOString(),
        messageCount: conversation.messageCount
},
      semanticTokens: []
    };

    conversation.messages.forEach(message => {
      const content = message.content || message.v || '';
      // Platform notices delivered as user turns are never the user's words.
      const role = (typeof lisaExportRole === 'function') ? lisaExportRole({ role: message.role, content: msgText(message) }) : message.role;
      const tokens = this.tokenize(content);
      
      // Lean token object — drop empty arrays, context block, per-concept weight
        const lean = { intent: tokens.intent };
        if (tokens.entities && tokens.entities.length > 0) lean.entities = tokens.entities;
        if (tokens.concepts && tokens.concepts.length > 0) lean.concepts = tokens.concepts.map(({ weight, ...c }) => c);
        if (tokens.relationships && tokens.relationships.length > 0) lean.relationships = tokens.relationships;

        const token = {
          role,
          index: message.index,
          tokens: lean,
          summary: this.summarize(content)
        };
        // Changes the assistant made (what, where, to what value) must
        // survive summarizing: a summary that keeps "delete the variable"
        // but drops "set X = Y" loses the state a continuation needs.
        // A checkpoint restates the session; its lines go to anchor.checkpoint, not changes.
        const isCheckpoint = typeof detectCheckpointInMessage === 'function' && !!detectCheckpointInMessage({ role, content: msgText(message), index: message.index });
        if (role === 'assistant' && !isCheckpoint) {
          const actions = this.extractActions(msgText(message));
          if (actions.length) {
            token.actions = actions;
            const summaryLower = token.summary.toLowerCase();
            const missing = actions.filter(a => !summaryLower.includes(a.toLowerCase().slice(0, 40)));
            if (missing.length) token.summary = (token.summary ? token.summary.replace(/\s*$/, ' ') : '') + 'Changed: ' + missing.join('; ') + (/[.!?]$/.test(missing[missing.length - 1]) ? '' : '.');
          }
        }
        compressed.semanticTokens.push(token);
    });

    // ── Step 6: Global trim pass ──
    // Short noise turns (confirmations, 'ok', syntax checks) retain 74% of
    // their chars in per-turn summarize but carry near-zero recall signal.
    // Trim them post-hoc to reclaim ~25% of summary output.
    const shortConfirm = /^(?:ok|okay|got it|thanks|yes|no|sure|right|correct|alright|perfect|great|good|noted|ack|mt|lgtm|ty|thx|yep|yup|nope|k)[.!,]?$/i;
    compressed.semanticTokens.forEach((token, idx) => {
      const raw = conversation.messages[idx];
      const content = raw?.content || raw?.v || '';
      const trimmed = content.trim();
      // Short confirmations → empty
      if (shortConfirm.test(trimmed)) {
        token.summary = '';
        return;
      }
    });

    // ── Entity aliasing: PARKED (Sep 16 2026) ──
    // Claude Code audit found aliasing actively harmful:
    // - request.json() matched as filename → glossary entry r.json = request.json
    // - Rewrites commands: python3 -m py_compile m.py
    // - Runs before generateSemanticAnchor → corrupts files_changed
    // - On current corpus, glossary lines cost more tokens than substitutions save
    // Revisit only after: run after anchor; exclude code spans/commands/method calls;
    // only alias when (mentions-1)*(fullLen-shortLen) > glossary line cost;
    // only for NER entities or multi-word phrases >=12 chars.

    const originalSize = JSON.stringify(conversation).length;
    const compressedSize = JSON.stringify(compressed).length;
    compressed.metadata.compressionRatio = (originalSize / compressedSize).toFixed(2);
    compressed.anchor = this.generateSemanticAnchor(compressed, conversation.messages);
    compressed._instructions = 'LISA semantic export. Each semanticTokens entry = one conversation turn with entities, weighted concepts, relationships, and intent. Read anchor for session context. Use semanticTokens[].summary for condensed turns. Upload to any AI and say: read this LISA file and continue the conversation.';

    return compressed;
  }

  // Masks secret values in a change line: values of KEY/SECRET/TOKEN/
  // PASSWORD-style names, LISA license keys, API-key-shaped strings.
  redactSecrets(text) {
    return text
      .replace(/\b([A-Z][A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASS|PRIVATE|CREDENTIALS?)[A-Z0-9_]*)\s*=\s*(?:"[^"]*"|'[^']*'|\S+)/g, '$1=<secret>')
      .replace(/\bLISA-(?:PAYG|PRO|TEAM|ENT)-[A-Z0-9]{8,}\b/gi, 'LISA-…(key)')
      .replace(/\b(?:sk|pk|rk|whsec|re|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{16,}\b/g, '<secret>')
      .replace(/\b[A-Za-z0-9+\/_-]{40,}={0,2}(?![\w.\/])/g, m => /[0-9]/.test(m) && /[A-Za-z]/.test(m) && !/^[0-9a-f]{40}$/.test(m) ? '<secret>' : m);
  }

  // Sentences in which the assistant reports a change it made, with its
  // target: a backticked identifier, a CONSTANT_NAME, NAME=value, a file,
  // or a commit. Questions and conditionals ("if you want, I can delete…")
  // are proposals, not changes. Max 3 per message, secrets masked.
  extractActions(text) {
    if (!text || typeof text !== 'string') return [];
    const body = text.replace(/^[ \t]*```[\s\S]*?^[ \t]*```[ \t]*$/gm, ' ');
    const sentences = body.split(/\n+|(?<=[.!?])\s+(?=[A-Z*`(])/).map(s => s.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/\*\*/g, '').trim());
    // The verb must be in action position: at the start ("Pushed …"), after
    // a subject ("I set …", "We've added …") or passive ("is pinned to …").
    // Otherwise "rule set" or "the added cost" would count as changes.
    const verb = /(?:^|\b(?:I|we|I've|we've|I have|we have|I've also|I also|also|is|are|was|were|been|now)\s+)(?:set|changed|updated|fixed|deleted|removed|added|created|renamed|pushed|deployed|redeployed|enabled|disabled|switched|pinned|bumped|moved|replaced|rotated|merged|reverted|installed|configured|committed)\b/i;
    const target = /`[^`]{2,80}`|\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\b[a-z][a-z0-9]*_[a-z0-9_]+\b|\b[a-z]+[A-Z]\w*\(\)|\b[\w.-]+\s*=\s*\S+|\b[\w.\/-]+\.(?:js|ts|py|json|md|html|css|toml|txt|ya?ml)\b|\b[0-9a-f]{7,40}\b/;
    const notDone = /\?$|\b(?:if|would|could|should|shall|whether|want me to|do you|can I|let me know|to undo|next step)\b/i;
    const out = [];
    for (const s of sentences) {
      if (s.length < 15 || s.length > 260 || !verb.test(s) || !target.test(s) || notDone.test(s)) continue;
      const line = this.redactSecrets(s.replace(/`([^`]+)`/g, '$1')).replace(/\s+/g, ' ').trim();
      if (!out.includes(line)) out.push(line);
      if (out.length === 3) break;
    }
    return out;
  }

  summarize(text) {
    if (!text) return '';
    if (typeof text !== 'string') {
      try { text = JSON.stringify(text); } catch(e) { return ''; }
    }
    // Strip ChatGPT citation syntax
    text = text.replace(/filecite\w+/g, '');
    // Extract commit messages from code blocks before stripping.
    // "git commit -m 'fix: webhook verification'" carries resolution
    // signal that the fence-strip regex below would destroy.
    const commitPattern = /git\s+(?:-c\s+\S+\s+)?commit\s+(?:-[a-z]\s+)*-m\s+["']([^"']{10,}?)["']/gi;
    let cmMatch;
    const extractedCommits = [];
    while ((cmMatch = commitPattern.exec(text)) !== null) {
      extractedCommits.push(cmMatch[1].trim());
    }
    // Extract code deltas from patch-shaped blocks before fence strip.
    // Heredoc edits, content.replace, sed, unified-diff + lines, str_replace.
    // Preserves the NEW side capped at ~6 lines / 300 chars.
    const extractedDeltas = [];
    // Python heredoc: new = """...""" or new_content = """..."""
    const heredocNew = /(?:new(?:_\w+)?\s*=\s*(?:"""|'''))([\s\S]*?)(?:"""|''')/gi;
    let hdMatch;
    while ((hdMatch = heredocNew.exec(text)) !== null) {
      const delta = hdMatch[1].trim().split('\n').slice(0, 6).join('\n').substring(0, 300);
      if (delta.length > 20) extractedDeltas.push('Change applied: ' + delta);
    }
    // Unified diff + lines (consecutive lines starting with +)
    const diffPattern = /(?:^\+(?!\+\+).*(?:\n|$)){2,}/gm;
    let diffMatch;
    while ((diffMatch = diffPattern.exec(text)) !== null) {
      const lines = diffMatch[0].split('\n').filter(l => l.startsWith('+')).map(l => l.substring(1));
      const delta = lines.slice(0, 6).join('\n').substring(0, 300);
      if (delta.length > 20) extractedDeltas.push('Diff applied: ' + delta);
    }
    // Fences must open and close a line of their own. Matching them
    // inline let a sentence that merely mentions two fence sequences
    // delete itself and everything between - which corrupted the
    // State Snapshot whenever this code was discussed with an AI.
    text = text.replace(/^[ \t]*```[a-z0-9]*[ \t]*\r?$[\s\S]*?^[ \t]*```[ \t]*\r?$/gmi, ' ');
    // Clean fence residue — orphan opening fences that had no closing pair,
    // and blank-line runs left behind by stripped blocks.
    text = text.replace(/^[ \t]*```[a-z0-9]*[ \t]*$/gm, '');
    text = text.replace(/\n{3,}/g, '\n\n');
    // Re-inject extracted commit messages as scorable sentences
    if (extractedCommits.length > 0) {
      text = text + ' ' + extractedCommits.join('. ') + '.';
    }
    // Re-inject extracted code deltas as scorable sentences
    if (extractedDeltas.length > 0) {
      text = text + ' ' + extractedDeltas.join('. ') + '.';
    }
    // Unwrap inline spans - keep the text, drop the delimiters.
    // These carry the technical nouns of the sentence (identifiers,
    // filenames, field names); deleting them left fluent summaries
    // about nothing.
    text = text.replace(/`([^`]+)`/g, '$1');
    // Strip console/log output noise. Two patterns were dropped: '>' is a
    // markdown blockquote far more often than a shell prompt, and \d+[:|]
    // matched numbered points and clock times as readily as grep -n output.
    // Together they removed 938 chars from one 2,649-char turn - quoted
    // material and enumerated arguments, not noise. '$' now requires the
    // trailing space of a shell prompt.
    text = text.replace(/^\s*(?:matches:|replaced|aborted|syntax|\$\s|\[LISA).*/gm, '');
    // Strip bash/command lines. The command word alone is not enough -
    // "git handles this differently" is a sentence, not a command. Require
    // something command-shaped after it: a flag, a path, or a quoted arg.
    text = text.replace(/^\s*(?:sed|grep|python3?|node|git|cat|head|tail|wc|cd|bash)\s+(?:-{1,2}[a-z]|[.~/]|["'][^"']*["']|[a-z0-9_.-]+\.[a-z0-9]{1,4}\b).*/gmi, '');
    // Collapse unfenced code/log dumps that bypass fence stripping.
    // Grep output (Line NNN: / NNN:), tracebacks, raw code lines.
    // Replace consecutive dump lines with a one-line description.
    text = text.replace(/(?:^\s*(?:Line \d+:|\d+[:|]\s|\s{4,}\S|Traceback|File "|>>>).*(?:\n|$)){2,}/gm, (match) => {
      const lines = match.trim().split('\n').filter(l => l.trim());
      const first = lines[0].trim().substring(0, 60);
      return '(showed ' + lines.length + ' lines: ' + first + '...). ';
    });
    text = text.trim();
    // Deduplicate before scoring. A sentence repeated in the source -
    // a draft and its revision, a quoted reply - scores identically
    // twice and lands in the output twice, side by side.
    const seenSentence = new Set();
    // Normalize list items and headings into sentence boundaries
    // so the splitter treats each item as a separate sentence.
    // Strip item markers (1. / - / * / ##) — they glue to the previous sentence otherwise.
    text = text.replace(/\n\s*\d+[.)]+\s+/g, '. ');
    text = text.replace(/\n\s*[-*•]\s+/g, '. ');
    text = text.replace(/\n\s*#{1,4}\s+/g, '. ');
    // Split on sentence boundaries — not inside numbers (v0.51), abbreviations, or markdown
    const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z"*\[(`])/).filter(s => {
      const t = s.trim();
      if (t.length <= 10) return false;
      const k = t.toLowerCase().replace(/\s+/g, ' ');
      if (seenSentence.has(k)) return false;
      seenSentence.add(k);
      return true;
    });
    
    if (sentences.length <= 2) {
      // End at sentence boundary, not mid-word
      const cut = text.substring(0, 500);
      const lastPeriod = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
      return lastPeriod > 50 ? cut.substring(0, lastPeriod + 1) : cut;
    }
    
    // Score sentences using TextRank word scores — sentences with central concepts rank highest
    const conceptScores = this.extractConcepts(text);
    const scoreMap = {};
    conceptScores.forEach(c => scoreMap[c.term] = c.weight);
    // Also score multi-word matches
    const phraseTerms = conceptScores.filter(c => c.term.includes(' ')).map(c => c.term);

    const scored = sentences.map((s, i) => {
      const words = s.toLowerCase().split(/\s+/).map(w => w.replace(/[^\w]/g, ''));
      // Sum TextRank scores for words in this sentence
      let score = words.reduce((sum, w) => sum + (scoreMap[w] || 0), 0);
      // Bonus for multi-word phrases found in this sentence
      const sLower = s.toLowerCase();
      phraseTerms.forEach(p => { if (sLower.includes(p)) score += (scoreMap[p] || 0); });
      // Normalize by sentence length to avoid bias toward long sentences
      score = score / Math.max(words.length, 1);
      // Position bonus: last sentence carries resolution, first is often throat-clearing
      if (i === 0) score += 0.2;
      if (i === sentences.length - 1) score += 0.5;
      // Technical signal bonus (acronyms, camelCase)
      if (/\b[A-Z]{2,}\b/.test(s)) score += 0.2;
      if (/[A-Z][a-z]+[A-Z]/.test(s)) score += 0.2;
      // Penalize short filler
      if (s.trim().length < 20) score -= 1;
      return { text: s.trim(), score, index: i };
    });
    
    // Recap-turn detection: turns with ≥3 numbered items hold consolidated
    // answers/decisions. Retain all items instead of applying the normal budget.
    const numberedItems = (text.match(/(?:^|\n)\s*\d+[.)]/g) || []).length;
    const isRecap = numberedItems >= 3;
    // Adaptive sentence budget — "Got it" gets 1 sentence,
    // a 4000-char design turn gets 6. Flat 4 wasted slots on
    // trivial turns and starved substantive ones.
    const n = sentences.length;
    const slots = isRecap ? Math.min(n, 12) : (n <= 3 ? Math.min(n, 2) : n <= 8 ? 3 : n <= 20 ? 4 : 6);
    const charLimit = isRecap ? 2400 : (slots <= 2 ? 400 : slots <= 4 ? 800 : 1200);
    const top = scored.sort((a, b) => b.score - a.score).slice(0, slots);
    top.sort((a, b) => a.index - b.index);
    
    // Join selected sentences — never cut mid-sentence
    // Strip trailing sentence-enders before joining to avoid '..' artifacts
    let result = '';
    for (const s of top) {
      const clean = s.text.replace(/[.!?]+$/, '');
      const next = result ? result + '. ' + clean : clean;
      if (next.length > charLimit) break;
      result = next;
    }
    // Ensure final sentence ends with a period
    if (result && !/[.!?]$/.test(result)) result += '.';
    return result || top[0].text.substring(0, charLimit);
  }

  reconstruct(compressed) {
    const messages = compressed.semanticTokens.map(token => {
      let content = token.summary;
      
      if (token.tokens.entities) {
        token.tokens.entities.forEach(entity => {
          content += `\n[${entity.type}: ${entity.values.join(', ')}]`;
        });
      }

      return {
        role: token.role,
        content: content,
        reconstructed: true
      };
    });

    return {
      platform: compressed.metadata.platform,
      conversationId: compressed.metadata.conversationId,
      messages: messages,
      metadata: {
        originalUrl: compressed.metadata.originalUrl,
        reconstructedAt: new Date().toISOString(),
        compressionRatio: compressed.metadata.compressionRatio
      }
    };
  }

  generateRawAnchor(conversation) {
    const messages = conversation.messages || [];
    const userMsgs      = messages.filter(m => m.role === 'user');
    const assistantMsgs = messages.filter(m => m.role === 'assistant');
    // Sample first + last 5 messages for concept extraction
    const sample = [...messages.slice(0, 5), ...messages.slice(-5)];
    const allText = sample.map(m => msgText(m)).join(' ');
    // Reuse TextRank for consistent concept extraction
    const concepts = this.extractConcepts(allText);
    const dominantConcepts = anchorConcepts(concepts.map(c => c.term), 6);
    const coreTopic = conversation.title ||
      (userMsgs[0]?.content || userMsgs[0]?.v || '').substring(0, 100).replace(/\n/g, ' ').trim();
    return {
      core_topic:        coreTopic,
      platform:          conversation.platform || 'unknown',
      message_count:     { user: userMsgs.length, assistant: assistantMsgs.length },
      dominant_concepts: dominantConcepts,
      generated_by:      'LISA v' + LISA_VERSION,
      key_entities:    anchorEntities(this.extractEntities(allText).flatMap(e => e.values)),
      note:              'Lightweight anchor — raw verbatim format'
    };
  }

  generateSemanticAnchor(compressed, rawMessages) {
    const tokens = compressed.semanticTokens || [];
    const msgs = rawMessages || [];
    const userTokens      = tokens.filter(t => t.role === 'user');
    const assistantTokens = tokens.filter(t => t.role === 'assistant');
    const systemCount     = tokens.filter(t => t.role === 'system').length;
    const conceptMap = {};
    tokens.forEach(t => {
      (t.tokens?.concepts || []).forEach(c => {
        conceptMap[c.term] = (conceptMap[c.term] || 0) + (c.weight || 1);
      });
    });
    const dominantConcepts = anchorConcepts(Object.entries(conceptMap)
      .sort((a, b) => b[1] - a[1]).map(([term]) => term), 8);
    const entitySet = new Set();
    tokens.forEach(t => {
      (t.tokens?.entities || []).forEach(e => (e.values || []).forEach(v => entitySet.add(v)));
    });
    const intentCount = {};
    tokens.forEach(t => { const i = t.tokens?.intent; if (i) intentCount[i] = (intentCount[i]||0)+1; });
    const sessionIntent = Object.entries(intentCount).sort((a,b)=>b[1]-a[1])[0]?.[0] || 'statement';
    // Check raw messages for code — summaries strip code blocks, so
    // t.tokens.context.hasCode and codePattern on summary both fail.
    // Raw message content is the reliable source of truth.
    const codePattern = /\`\`\`|\bfunction\b|\bconst\b|=>|\bimport\b|\brequire\(/;
    const rawCodeCount = msgs.filter(m => codePattern.test(m.content || m.v || '')).length;
    const summaryCodeCount = tokens.filter(t => codePattern.test(t.summary || '')).length;
    const hasCodeRatio = Math.max(rawCodeCount, summaryCodeCount) / Math.max(tokens.length, 1);
    const techConcepts    = ['code','function','error','deploy','api','model','class','data','system','commit','git','bug','fix','regex','export','import','backend','frontend','endpoint','database','server','config','module','parser','pipeline','extension','popup','payload','token','schema','query','route'];
    const emotionConcepts = ['feel','love','trust','hope','care','human','understand','want','believe'];
    const techScore    = dominantConcepts.filter(c => techConcepts.includes(c)).length;
    const emotionScore = dominantConcepts.filter(c => emotionConcepts.includes(c)).length;
    let register = 'conversational';
    if (hasCodeRatio > 0.15 || techScore >= 2)    register = 'technical';
    else if (emotionScore > 2 && techScore < 2)   register = 'philosophical';
    else if (techScore > 2   && emotionScore > 2) register = 'mixed';
    const coreTopic = compressed.metadata?.title ||
      (userTokens[0]?.summary || '').substring(0, 100).trim();
    const sessionEvents = this.extractSessionEvents(tokens, rawMessages);
    // Shape session events by register — include only what's
    // meaningful for this conversation type.
    // Technical: files/decisions/open_tasks/constraints (full set)
    // Conversational: resolutions + follow_ups (no files)
    // Philosophical/research: conclusions + open_questions (no files)
    const anchor = {
      core_topic:        coreTopic,
      platform:          compressed.metadata?.platform || 'unknown',
      message_count:     { user: userTokens.length, assistant: assistantTokens.length },
      dominant_concepts: dominantConcepts,
      key_entities:      anchorEntities([...entitySet]),
      session_intent:    sessionIntent,
      session_register:  register,
      generated_by:      'LISA v' + LISA_VERSION
    };
    if (register === 'technical') {
      anchor.files_changed = sessionEvents.files_changed;
      anchor.decisions     = sessionEvents.decisions;
      anchor.open_tasks    = sessionEvents.open_tasks;
      anchor.constraints   = sessionEvents.constraints;
    } else if (register === 'philosophical') {
      anchor.conclusions    = sessionEvents.decisions;
      anchor.open_questions = sessionEvents.open_tasks;
      anchor.constraints    = sessionEvents.constraints;
    } else {
      // conversational, mixed, support
      anchor.resolutions = sessionEvents.decisions;
      anchor.follow_ups  = sessionEvents.open_tasks;
      anchor.constraints = sessionEvents.constraints;
    }
    if (systemCount) anchor.message_count.system = systemCount;
    // What the assistant changed, where and to what value (secrets masked).
    const changes = tokens.filter(t => t.actions).flatMap(t => t.actions.map(change => ({ change, at: t.index })));
    if (changes.length) anchor.changes = changes.slice(-15);
    this.applyCheckpoints(anchor, rawMessages);
    return anchor;
  }

  // A LISA checkpoint reply (CURRENT STATE / OBJECTIVE / DECISIONS / OPEN /
  // RESOLVED / CONSTRAINTS / KEY CONTEXT / NEXT) is the conversation's own
  // statement of where it stands: its sections go into the anchor as they
  // are instead of being guessed by NLP. The latest checkpoint wins section
  // by section; earlier ones fill sections it leaves empty. Existing fields
  // keep their item shapes, with source: 'checkpoint'.
  applyCheckpoints(anchor, rawMessages) {
    if (typeof detectCheckpointInMessage !== 'function' || !rawMessages) return;
    const found = [];
    rawMessages.forEach((m, i) => {
      const text = msgText(m);
      const cp = text && detectCheckpointInMessage({ role: m.role, content: text, index: m.index ?? i });
      if (cp) found.push({ cp, at: m.index ?? i });
    });
    if (!found.length) return;
    const pick = (key) => {
      for (let k = found.length - 1; k >= 0; k--) {
        const v = found[k].cp[key];
        if (Array.isArray(v) ? v.length : v) return { value: v, at: found[k].at };
      }
      return null;
    };
    const items = (key) => pick(key) || { value: [], at: null };
    const latest = found[found.length - 1];
    const state = pick('currentState'), objective = pick('objective');
    anchor.checkpoint = {
      at: latest.at,
      count: found.length,
      current_state: state ? state.value : '',
      objective: objective ? objective.value : '',
      key_context: items('keyContext').value,
      next: items('next').value
    };
    const asProposals = (key, extra = {}) => { const { value, at } = items(key); return value.map(p => ({ proposal: p, at, source: 'checkpoint', ...extra })); };
    const decisions = asProposals('decisions');
    const open = asProposals('open');
    const resolved = asProposals('resolved');
    const next = asProposals('next');
    const constraintsCp = items('constraints');
    const constraints = constraintsCp.value.map(text => ({ text, at: constraintsCp.at, by: 'assistant', source: 'checkpoint' }));
    if (decisions.length) anchor.decisions = decisions;
    if (open.length) anchor.open = open;
    if (resolved.length) anchor.resolutions = resolved;
    if (next.length || open.length) anchor.follow_ups = next.length ? next : open;
    if (constraints.length) {
      // Checkpoint constraints first; rules the user stated that it doesn't repeat follow.
      const seen = new Set(constraints.map(c => c.text.toLowerCase()));
      const rest = (anchor.constraints || []).filter(c => c.by === 'user' && !seen.has(c.text.toLowerCase()));
      anchor.constraints = [...constraints, ...rest].slice(0, 16);
    }
    if (anchor.session_register === 'technical') {
      if (open.length) anchor.open_tasks = open;
    } else if (anchor.session_register === 'philosophical') {
      if (resolved.length) anchor.conclusions = resolved;
      if (open.length) anchor.open_questions = open;
    }
  }

  // ── Session-Level Event Extractor (Tier 1) ──
  // Reads all summaries as a sequence and extracts structured events.
  // Universal: works across technical, support, research, and business sessions.
  extractSessionEvents(tokens, rawMessages) {
    const summaries = tokens.map(t => ({ role: t.role, index: t.index, text: t.summary || t.content || '' }));

    // ── Proposal → Confirmation detection ──
    const proposalPatterns = [
      // English
      /\b(?:let'?s|should|recommend|suggest|propose|going with|switch to|go with|pick|choose)\b/i,
      // English — imperative/technical proposals
      /^(?:the fix|fix:|need to|two edits|three edits|edit \d|add |remove |replace |drop |change |wire |apply )/i,
      // French
      /\b(?:on (?:fait|va|devrait|pourrait)|je (?:propose|sugg\u00e8re|recommande)|utilisons|essayons|passons \u00e0|choisissons)\b/i
    ];
    const confirmPatterns = [
      // English
      /\b(?:yes|yeah|yep|ok|okay|agreed|perfect|done|sounds good|that works|go ahead|confirmed|exactly|right|correct|makes sense|good call|ship it|lgtm)\b/i,
      /^✅|^👍|^\+1/,
      /\b(?:committed|pushed|committed and pushed|passes|it works|working now|merged)\b/i,
      // French
      /\b(?:oui|d'accord|parfait|exactement|on fait [\u00e7c]a|c'est bon|entendu|valid\u00e9|correct|bonne id\u00e9e)\b/i
    ];

    const decisions = [];
    const openProposals = [];

    for (let i = 0; i < summaries.length; i++) {
      const turn = summaries[i];
      // Extract first meaningful sentence for testing AND capture
      const firstSentence = (turn.text.match(/^[^.!?\n]+[.!?]?/) || [turn.text])[0].substring(0, 120).trim();
      if (firstSentence.length < 30) continue; // Skip fragments
      const isProposal = proposalPatterns.some(p => p.test(firstSentence));
      if (isProposal) {
        const nextTurn = summaries[i + 1];
        const isConfirmed = nextTurn && confirmPatterns.some(p => p.test(nextTurn.text));
        if (isConfirmed) {
          decisions.push({
            proposal: firstSentence,
            confirmed_at: nextTurn.index,
            by: nextTurn.role
          });
        } else {
          openProposals.push({
            proposal: firstSentence,
            at: turn.index,
            by: turn.role
          });
        }
      }
    }

    // Open tasks: proposals in the last 5 turns with no confirmation
    const lastFiveTurnIndex = summaries.length >= 5 ? summaries[summaries.length - 5].index : 0;
    const open_tasks = openProposals.filter(p => p.at >= lastFiveTurnIndex).slice(0, 5);

    // ── Files changed: directory-prefixed + root-level files ──
    const filePattern = /(?:^|\s)((?:src|lib|app|pages|components|utils|server|public|eval|templates|static)\/[\w\-\/]+\.(?:json|jsx|tsx|js|ts|css|html|py|md|txt|yaml|yml)\b)/gm;
    // Root-level files: common names only — avoids false positives from
    // package names or variable references in prose. Whitelist approach
    // is safer than a broad regex.
    const rootFilePattern = /(?:^|\s)((?:main|app|index|server|manage|setup|config|settings|wsgi|asgi|Makefile|Dockerfile|Procfile|nixpacks|requirements|package|package-lock|tsconfig|manifest|README|CHANGELOG|LICENSE|Gemfile|Cargo|Pipfile)\.(?:json|py|js|ts|toml|txt|yaml|yml|lock|md|cfg)\b)/gm;
    // Bare filenames in markdown context: **popup.js**, `service-worker.js`
    // Summaries often strip directory prefixes but keep bold/backtick markers.
    const bareFilePattern = /(?:\*\*|`)([\w][\w.-]*\.(?:json|jsx|tsx|js|ts|py|css|html|md|txt|yaml|yml)\b)(?:\*\*|`)/gm;
    const fileSet = new Set();
    summaries.forEach(s => {
      const matches = s.text.match(filePattern);
      if (matches) matches.forEach(m => fileSet.add(m.trim()));
      const rootMatches = s.text.match(rootFilePattern);
      if (rootMatches) rootMatches.forEach(m => fileSet.add(m.trim()));
      let bareMatch;
      const bareRe = new RegExp(bareFilePattern.source, bareFilePattern.flags);
      while ((bareMatch = bareRe.exec(s.text)) !== null) {
        fileSet.add(bareMatch[1]);
      }
    });

    // Files from raw text (code blocks survive here but not in summaries)
    if (rawMessages && typeof SemanticAnalyzer !== 'undefined') {
      const allRawText = rawMessages.map(m => m.content || '').join('\n');
      const rawFiles = SemanticAnalyzer.extractFilePaths(allRawText);
      rawFiles.forEach(f => fileSet.add(f));
    }

    // ── Constraints: universal markers ──
    const constraintPatterns = [
      // English
      /\b(?:always|never|must|don'?t forget|non-negotiable|required|mandatory|critical)\b[^.;\n]{3,80}/gi,
      // French
      /\b(?:toujours|jamais|il faut|obligatoire|ne pas oublier|imp\u00e9ratif|critique)\b[^.;\n]{3,80}/gi
    ];
    const constraints = [];
    // Rules the user states ("Rules: never …; ask before …; … only …") live
    // in their own raw words; the summary keeps one or two at best. Read
    // every user turn clause by clause first.
    if (rawMessages) {
      const ruleMarker = /\b(?:never|always|must|don'?t|do not|only|ask (?:me )?(?:first|before)|before \w+ing|no [\w-]+(?: [\w-]+)? unless|make sure|without asking|required|mandatory|non-negotiable|jamais|toujours|il faut|obligatoire|ne pas)\b/i;
      rawMessages.forEach((m, i) => {
        if (m.role !== 'user' || (typeof lisaSystemNotice === 'function' && lisaSystemNotice(msgText(m)))) return;
        const clauses = msgText(m)
          .replace(/^[ \t]*```[\s\S]*?^[ \t]*```[ \t]*$/gm, ' ')
          .replace(/\s*\n\s*(?![-*•]|\d+[.)])/g, ' ')
          .split(/;|\n|(?<=[.!])\s+(?=[A-Z])|(?:^|\s)(?:Rules|Constraints|Règles):\s*/);
        clauses.forEach(raw => {
          let text = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/^(?:Rules|Constraints|Règles)\s*:\s*/i, '').trim();
          // Cut at a closing parenthesis the clause never opened ("…unless asked): repo, repo").
          const opens = (text.match(/\(/g) || []).length;
          const firstClose = text.indexOf(')');
          if (firstClose !== -1 && opens === 0) text = text.slice(0, firstClose);
          text = text.trim().replace(/[.,:]$/, '');
          if (text.length < 15 || text.length > 200 || /\?$/.test(text) || !ruleMarker.test(text)) return;
          // Pasted code or logs, and stories about what happened, aren't rules.
          if (/\d{3,}\s{2,}|[{}]|=>|\/\/|\b(?:const|let|var|function|return|document\.|def|import)\b/.test(text)) return;
          if (/\b(?:was|were|been|did|because|verified|showed|found|noticed|returned|produced|oops)\b/i.test(text)) return;
          if (!constraints.some(c => c.text.toLowerCase() === text.toLowerCase())) constraints.push({ text, at: m.index ?? i, by: 'user' });
        });
      });
    }
    summaries.forEach(s => {
      if (s.role === 'system') return;
      constraintPatterns.forEach(p => {
        const re = new RegExp(p.source, p.flags);
        let match;
        while ((match = re.exec(s.text)) !== null) {
          const text = match[0].trim();
          const narrativeNoise = /\b(was|were|been|did|because|since|when|verified|showed|found|noticed|returned|produced)\b/i;
          if (text.length > 20 && !narrativeNoise.test(text) && !/[|"\\]/.test(text) && !constraints.some(c => c.text === text)) {
            constraints.push({ text, at: s.index, by: s.role });
          }
        }
      });
    });

    return {
      decisions: decisions.slice(0, 10),
      open_tasks,
      files_changed: [...fileSet].slice(0, 20),
      constraints: constraints.slice(0, 12)
    };
  }
}

class LISAHasher {
  constructor() {
    this.algorithm = 'SHA-256';
  }

  async generateHash(compressedData) {
    const dataString = JSON.stringify(compressedData);
    const encoder = new TextEncoder();
    const data = encoder.encode(dataString);

    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

    return {
      hash: hashHex,
      algorithm: this.algorithm,
      generatedAt: new Date().toISOString(),
      dataSize: dataString.length
    };
  }

  async verify(compressedData, expectedHash) {
    const generated = await this.generateHash(compressedData);
    return generated.hash === expectedHash;
  }
}

// Initialize engines
const compressor = new LISACompressor();
const hasher = new LISAHasher();

// ============================================
// AUTO-SNAPSHOT MANAGER
// ============================================

// Free library size (Amar, 2026-10-25): local features are unlimited, the library
// holds 25 conversations until the user adds a key (a free key, by email, unlocks it).
const LISA_FREE_LIBRARY_LIMIT = 25;

// A key in Settings (any valid key; a free PAYG key counts, whatever its balance), or
// an early adopter: installed before 0.53.2, so they keep what they had (unlimited
// library, Choose messages, Options) without a key (Amar, 2026-10-25).
async function lisaHasKey() {
  try {
    const r = await chrome.storage.sync.get(['licenseKey', 'userTier', 'isPayg', 'lisaEarlyAdopter']);
    if (r.lisaEarlyAdopter === true) return true;
    return !!r.licenseKey && (r.userTier === 'premium' || r.isPayg === true);
  } catch (_) {
    return false;
  }
}

class SnapshotManager {
  constructor() {
    this.MAX_SNAPSHOTS = 200;
    this.INDEX_KEY = 'lisaSnapshotsIndex';
    this.OLD_KEY = 'lisaSnapshots';
    this.SETTINGS_KEY = 'lisaAutoSaveSettings';
    this._migrated = false;
  }

  // Index fields — everything the popup needs for listing
  _toIndexEntry(snapshot) {
    return {
      id: snapshot.id,
      schema: snapshot.schema || 1,
      platform: snapshot.platform,
      url: snapshot.url,
      title: snapshot.title,
      messageCount: snapshot.messageCount,
      savedAt: snapshot.savedAt,
      source: snapshot.source,
      format: snapshot.format || null,
      version: snapshot.version || 1,
      parentId: snapshot.parentId || null,
      rootId: snapshot.rootId || snapshot.id,
      hash: snapshot.hash || null
    };
  }

  // One-time migration from monolithic array to index + individual keys
  async _migrate() {
    if (this._migrated) return;
    this._migrated = true;
    const data = await chrome.storage.local.get([this.OLD_KEY, this.INDEX_KEY]);
    if (data[this.INDEX_KEY]) return; // already migrated
    const old = data[this.OLD_KEY];
    if (!old || !Array.isArray(old) || old.length === 0) return;
    console.debug('[LISA] Migrating ' + old.length + ' snapshots to indexed storage...');
    const index = [];
    const writes = {};
    for (const snap of old) {
      index.push(this._toIndexEntry(snap));
      writes['lisa_snap_' + snap.id] = snap;
    }
    writes[this.INDEX_KEY] = index;
    await chrome.storage.local.set(writes);
    await chrome.storage.local.remove(this.OLD_KEY);
    console.debug('[LISA] Migration complete: ' + index.length + ' snapshots indexed');
  }

  async decrementFreePool() {
    // The welcome pool is gone: local saves are free and unlimited (2026-10-25).
  }

  async saveSnapshot(conversation, source = 'auto') {
    try {
      await this._migrate();
      const data = await chrome.storage.local.get(this.INDEX_KEY);
      const index = data[this.INDEX_KEY] || [];

      // Check if this is an update to existing conversation (same URL)
      const existing = index.find(s => s.url === conversation.url && s.source === source);

      // Without a key the library holds LISA_FREE_LIBRARY_LIMIT conversations. A new
      // version of a conversation already saved is always allowed, and nothing is
      // ever deleted to make room.
      if (!existing) {
        const conversations = new Set(index.map(s => s.rootId || s.id));
        if (conversations.size >= LISA_FREE_LIBRARY_LIMIT && !(await lisaHasKey())) {
          const full = new Error(`Your library is full: ${LISA_FREE_LIBRARY_LIMIT} conversations without a key. Get a free key in Settings to keep more. Nothing was deleted.`);
          full.code = 'LIBRARY_FULL';
          throw full;
        }
      }

      const msgs = conversation.messages || [];
      // Resolve format once — single source of truth for top-level and capture
      const resolvedFormat = conversation.format || (msgs.length > 0 ? 'raw' : null);
      const snapshot = {
        id: 'snap-' + Date.now(),
        schema: 2,
        platform: conversation.platform || this.getPlatformName(conversation.url),
        url: conversation.url,
        title: conversation.title || 'Untitled',
        messageCount: conversation.messageCount || msgs.length,
        savedAt: new Date().toISOString(),
        source: source,
        format: resolvedFormat,
        capture: {
          messages: msgs,
          format: resolvedFormat || 'raw',
          content: conversation.content || null
        },
        derived: {
          markdown: conversation.markdownContent || null,
          semanticTokens: conversation.semanticTokens || null,
          actionVectors: conversation.action_vectors || null,
          reconstructionProtocol: conversation.reconstruction_protocol || null
        },
      };

      if (existing) {
        snapshot.version = (existing.version || 1) + 1;
        snapshot.parentId = existing.id;
        snapshot.rootId = existing.rootId || existing.id;
      } else {
        snapshot.version = 1;
        snapshot.parentId = null;
        snapshot.rootId = snapshot.id;
      }

      // Inject lightweight anchor if not already present
      if (!conversation.anchor && msgs.length > 0) {
        snapshot.anchor = compressor.generateRawAnchor(conversation);
      } else if (conversation.anchor) {
        snapshot.anchor = conversation.anchor;
      }

      // Pre-store LISA tokenization for instant semantic analysis
      try {
        if (msgs.length > 0) {
          snapshot.derived.lisaTokens = msgs.map((m, i) => {
            const text = msgText(m);
            if (!text || text.length < 10) return null;
            const tokens = compressor.tokenize(text);
            return {
              index: i,
              role: m.role || 'assistant',
              summary: compressor.summarize(text),
              intent: tokens.intent,
              entities: (tokens.entities || []).length > 0 ? tokens.entities : undefined,
              concepts: (tokens.concepts || []).slice(0, 8),
              relationships: (tokens.relationships || []).length > 0 ? tokens.relationships.slice(0, 5) : undefined
            };
          }).filter(Boolean);
          console.debug('[LISA] Pre-tokenized ' + snapshot.derived.lisaTokens.length + ' messages');
        }
      } catch (tokenError) {
        console.warn('[LISA] Pre-tokenization failed:', tokenError);
      }

      // Generate content hash
      try {
        snapshot.hash = await this.hashContent(JSON.stringify(conversation));
      } catch (hashError) {
        snapshot.hash = null;
      }

      // Update index (add to front)
      index.unshift(this._toIndexEntry(snapshot));

      // Enforce cap — remove oldest entries + their data
      if (index.length > this.MAX_SNAPSHOTS) {
        const removed = index.splice(this.MAX_SNAPSHOTS);
        const removeKeys = removed.map(s => 'lisa_snap_' + s.id);
        await chrome.storage.local.remove(removeKeys);
      }

      // Write index + individual snapshot atomically
      await chrome.storage.local.set({
        [this.INDEX_KEY]: index,
        ['lisa_snap_' + snapshot.id]: snapshot
      });

      console.debug('[LISA] Snapshot saved: ' + snapshot.platform + ' - ' + snapshot.title + ' (v' + snapshot.version + ')');
      return snapshot;
    } catch (error) {
      console.error('[LISA] Failed to save snapshot:', error);
      throw error;
    }
  }

  async getSnapshots() {
    await this._migrate();
    const data = await chrome.storage.local.get(this.INDEX_KEY);
    return data[this.INDEX_KEY] || [];
  }

  async getSnapshot(id) {
    await this._migrate();
    const key = 'lisa_snap_' + id;
    const data = await chrome.storage.local.get(key);
    return data[key] || null;
  }

  async deleteSnapshot(id) {
    await this._migrate();
    const data = await chrome.storage.local.get(this.INDEX_KEY);
    const index = data[this.INDEX_KEY] || [];
    const filtered = index.filter(s => s.id !== id);
    await chrome.storage.local.set({ [this.INDEX_KEY]: filtered });
    await chrome.storage.local.remove('lisa_snap_' + id);
  }

  async clearAllSnapshots() {
    const data = await chrome.storage.local.get(this.INDEX_KEY);
    const index = data[this.INDEX_KEY] || [];
    const keys = index.map(s => 'lisa_snap_' + s.id);
    keys.push(this.INDEX_KEY);
    await chrome.storage.local.remove(keys);
  }

  getPlatformName(url) {
    if (!url) return 'Unknown';
    if (url.includes('claude.ai/code/')) return 'Claude Code';
    if (url.includes('claude.ai')) return 'Claude';
    if (url.includes('chatgpt.com')) return 'ChatGPT';
    if (url.includes('gemini.google.com')) return 'Gemini';
    if (url.includes('grok.com')) return 'Grok';
    if (url.includes('chat.mistral.ai')) return 'Mistral AI';
    if (url.includes('chat.deepseek.com')) return 'DeepSeek';
    if (/copilot\.(microsoft\.)?com/.test(url)) return 'Microsoft Copilot';
    if (url.includes('perplexity.ai')) return 'Perplexity';
    if (url.includes('poe.com')) return 'Poe';
    if (url.includes('huggingface.co')) return 'HuggingChat';
    if (url.includes('meta.ai')) return 'Meta AI';
    try {
      return new URL(url).hostname;
    } catch {
      return 'Unknown';
    }
  }

  async hashContent(content) {
    const encoder = new TextEncoder();
    const data = encoder.encode(content);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  }

  async getVersionHistory(rootId) {
    const index = await this.getSnapshots();
    return index
      .filter(s => s.rootId === rootId || s.id === rootId)
      .sort((a, b) => (a.version || 1) - (b.version || 1));
  }
}

const snapshotManager = new SnapshotManager();

// Track ready content scripts
const readyTabs = new Map();

// ============================================
// MESSAGE HANDLERS
// ============================================


chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // Handle parser ready signals
  if (request.action === 'parserReady') {
    if (sender.tab) {
      readyTabs.set(sender.tab.id, {
        platform: request.platform,
        timestamp: Date.now()
      });
      console.debug(`[LISA] Parser ready on tab ${sender.tab.id}: ${request.platform}`);
    }
    sendResponse({ success: true });
    return false;
  }

  // "Export & compress…" in the floating button: the export runs in the popup.
  // Leaves the popup a note (this tab, 60 s) and opens it; chrome.action.openPopup
  // needs Chrome 127+ and a focused window, so the reply says whether it opened
  // and the page tells the user to click the toolbar icon otherwise.
  if (request.action === 'openPopupForExport') {
    if (sender.id !== chrome.runtime.id || !sender.tab) {
      sendResponse({ opened: false });
      return false;
    }
    (async () => {
      try {
        await chrome.storage.session.set({ lisaPendingExport: { tabId: sender.tab.id, at: Date.now() } });
      } catch (_) { /* session storage unavailable: the popup just won't auto-start */ }
      let opened = false;
      try {
        if (chrome.action && chrome.action.openPopup) {
          await chrome.action.openPopup({ windowId: sender.tab.windowId });
          opened = true;
        }
      } catch (e) {
        console.debug('[LISA] openPopup not available here:', e && e.message);
      }
      sendResponse({ opened });
    })();
    return true;
  }

  // Google sign-in token for content scripts (the floating button), which
  // can't call chrome.identity themselves. Non-interactive only: a sign-in
  // prompt must never pop up over a web page; the user signs in from the
  // popup. Only this extension's own scripts can reach this handler (web
  // pages can't message it), and the token is verified server-side.
  // The floating button's rating card: content scripts can't reach the backend (CORS), the service worker can.
  if (request.action === 'lisaSendFeedback') {
    fetch(`${LISA_SW_API_ORIGIN}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject: String(request.subject || 'General Feedback').slice(0, 80),
        message: String(request.message || '').slice(0, 3000), version: chrome.runtime.getManifest().version })
    }).then(r => r.json()).then(sendResponse, (e) => sendResponse({ success: false, error: String((e && e.message) || e) }));
    return true;
  }

  // Claude usage → LISA Gateway (src/content/claude-usage-report.js; opt-in setting, a key needed).
  if (request.action === 'lisaUsageReportEnabled') {
    lisaUsageReportEnabled().then((enabled) => sendResponse({ enabled }), () => sendResponse({ enabled: false }));
    return true;
  }
  if (request.action === 'lisaClaudeUsage') {
    if (sender.id !== chrome.runtime.id) { sendResponse({ ok: false }); return false; }
    lisaReportClaudeUsage(request.limits).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (request.action === 'getGoogleAuthToken') {
    if (sender.id !== chrome.runtime.id) {
      sendResponse({ token: null });
      return false;
    }
    try {
      chrome.identity.getAuthToken({ interactive: false }, (token) => {
        if (chrome.runtime.lastError) {
          sendResponse({ token: null });
          return;
        }
        sendResponse({ token: token || null });
      });
    } catch (_) {
      sendResponse({ token: null });
      return false;
    }
    return true; // async response
  }

  // Inference Shield: open the app with text from the floating button or the
  // library (see INFERENCE SHIELD HAND-OFF), and hand it to the bridge.
  if (request.action === 'openInferenceShield') {
    if (sender.id !== chrome.runtime.id) {
      sendResponse({ ok: false });
      return false;
    }
    openInferenceShield(request.text, request.source, sender.tab)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: e?.message }));
    return true;
  }
  if (request.action === 'shieldHandoffTake') {
    takeShieldHandoff(sender)
      .then((payload) => sendResponse({ payload }))
      .catch(() => sendResponse({ payload: null }));
    return true;
  }

  // ACM handoff — open a fresh tab on the target platform and inject the
  // handoff payload as a file, reusing the same injectFileAttachment path
  // the library's manual inject already uses. A new tab has two race
  // conditions the manual path doesn't: (1) the tab may not have finished
  // loading, (2) even after load, the platform's own SPA may not have
  // mounted its composer/file-input yet. We wait for 'complete', then for
  // this content script to announce itself via parserReady (with a
  // fallback timeout so we never hang forever), then attempt injection
  // with a few retries to absorb the "receiving end does not exist" race.
  if (request.action === 'lisaSitesGranted') {
    lisaSitesGranted().then((granted) => sendResponse({ granted })).catch(() => sendResponse({ granted: {} }));
    return true;
  }

  if (request.action === 'acmHandoffToNewTab') {
    (async () => {
      try {
        const { url, fileContent, filename, mimeType } = request;
        // 0.53.7: LISA can attach the file only on a site the person enabled. Otherwise say so before
        // opening anything, so the floating button can copy the handoff while its page still has focus,
        // then ask again with openOnly to open the tab.
        const siteId = lisaSiteForUrl(url);
        const site = siteId && lisaSite(siteId);
        if (site && !request.openOnly && !(await lisaSitesGranted())[siteId]) {
          sendResponse({ success: false, needsPermission: true, site: siteId, label: site.label.replace(/ \(.*\)$/, '') });
          return;
        }
        // Open right next to the source tab instead of at the end of the
        // tab strip — sender.tab is the conversation tab the handoff came from.
        const createOpts = { url, active: true };
        if (sender.tab) {
          createOpts.index = sender.tab.index + 1;
          createOpts.windowId = sender.tab.windowId;
        }
        const newTab = await chrome.tabs.create(createOpts);
        const tabId = newTab.id;
        if (request.openOnly) {
          sendResponse({ success: true, method: 'opened', tabId });
          return;
        }

        await new Promise((resolve) => {
          function onUpdated(id, info) {
            if (id === tabId && info.status === 'complete') {
              chrome.tabs.onUpdated.removeListener(onUpdated);
              resolve();
            }
          }
          chrome.tabs.onUpdated.addListener(onUpdated);
          setTimeout(() => {
            chrome.tabs.onUpdated.removeListener(onUpdated);
            resolve();
          }, 15000);
        });

        // Wait for the content script's parserReady signal — the SPA's
        // composer/file-input mounts after 'complete', not at it.
        const readyDeadline = Date.now() + 8000;
        while (!readyTabs.has(tabId) && Date.now() < readyDeadline) {
          await new Promise(r => setTimeout(r, 300));
        }

        let result = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            result = await chrome.tabs.sendMessage(tabId, {
              action: 'injectFileAttachment',
              content: fileContent,
              filename: filename || 'lisa-handoff.json',
              mimeType: mimeType || 'application/json',
              _autoInject: true
            });
            if (result && result.success) break;
          } catch (e) {
            result = { success: false, error: e.message };
          }
          await new Promise(r => setTimeout(r, 1200));
        }

        sendResponse({
          success: !!(result && result.success),
          method: result?.method,
          tabId,
          error: result?.error
        });
      } catch (error) {
        console.error('[LISA] ACM handoff error:', error);
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true;
  }

  // ACM Phase 1 — checkpoint signal from content script monitor
  // Key is lisa-acm-<id> (matching acm-monitor.js's own _saveState()), NOT
  // lisa-acm-checkpoint-<id> — that prefix belongs to the real Phase 2/3
  // checkpoint chain (_storeCheckpoint/getCheckpoint/getCheckpointHistory)
  // that Handoff reads. This is a routine, fully-automatic ping distinct
  // from that user-initiated feature; the two used to collide on the same
  // key with incompatible shapes, so any sufficiently long conversation
  // would silently overwrite/wipe its own real checkpoint history.
  if (request.action === 'acm_checkpoint') {
    const key = `lisa-acm-${request.conversationId}`;
    chrome.storage.local.set({
      [key]: {
        conversationId: request.conversationId,
        messageCount: request.messageCount,
        tokenEstimate: request.tokenEstimate,
        healthLevel: request.healthLevel,
        updatedAt: Date.now()
      }
    }).then(() => {
      console.debug(`[LISA ACM] Checkpoint: ${request.messageCount} msgs, health=${request.healthLevel}`);
      sendResponse({ success: true });
    }).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true;
  }

  // ACM — get status for a conversation (used by popup)
  if (request.action === 'acm_getStatus') {
    const convId = request.conversationId;
    if (!convId) {
      sendResponse({ success: false, error: 'No conversationId' });
      return false;
    }
    chrome.storage.local.get(`lisa-acm-${convId}`).then(result => {
      sendResponse({ success: true, status: result[`lisa-acm-${convId}`] || null });
    }).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true;
  }

  // Handle compression
  if (request.action === 'compress') {
    (async () => {
    try {
      const compressed = compressor.compress(request.data);
        
        // Premium: auto-embed integrity block
        const tierResult = await chrome.storage.sync.get(['userTier']);
        if (tierResult.userTier === 'premium') {
          const hashData = await hasher.generateHash(compressed);
          compressed.integrity = {
            hash: hashData.hash,
            algorithm: hashData.algorithm,
            generatedAt: hashData.generatedAt,
            tokenCount: compressed.semanticTokens.length
          };
        }
      sendResponse({ success: true, compressed });
    } catch (error) {
      console.error('[LISA] Compression error:', error);
      sendResponse({ success: false, error: error.message });
    }
    })();
    return true;
  }

  // Same pipeline the popup's own Compress button uses — SemanticAnalyzer
  // enrichment, then compress(), then the same merge popup.js does, then
  // buildLeanExport's lean shaping (or its verbatim gate for a short
  // conversation) — so a handoff's compressed section is the same kind
  // of output "properly compressed by the extension" actually produces,
  // not a lighter lookalike missing semantic_anchors/session_metadata.
  //
  // request.data may be a slice of a larger conversation (the "middle"
  // between verbatim opening/closing messages for handoff). Each message
  // already carries its own absolute .index from capture, but
  // SemanticAnalyzer computes semantic_anchors' turnIndex from the
  // array's local position — so when the slice starts partway through
  // the conversation, those need remapping back to the real index.
  if (request.action === 'compressForHandoff') {
    (async () => {
      try {
        const conversation = request.data;
        let enriched = conversation;
        if (typeof SemanticAnalyzer !== 'undefined') {
          const analyzed = SemanticAnalyzer.analyze(conversation);
          if (analyzed && analyzed.session_metadata && analyzed.session_metadata.enriched) {
            enriched = { ...conversation, ...analyzed };
            if (enriched.semantic_anchors) {
              for (const anchor of Object.values(enriched.semantic_anchors)) {
                const msg = conversation.messages[anchor.turnIndex];
                if (msg && msg.index != null) anchor.turnIndex = msg.index;
              }
            }
          }
        }

        const compressed = compressor.compress(enriched);
        if (enriched.semantic_anchors) compressed.semantic_anchors = enriched.semantic_anchors;
        if (enriched.action_vectors) compressed.action_vectors = enriched.action_vectors;
        if (enriched.flow_metrics) compressed.flow_metrics = enriched.flow_metrics;
        if (enriched.reconstruction_protocol) compressed.reconstruction_protocol = enriched.reconstruction_protocol;
        if (enriched.session_metadata && enriched.session_metadata.enriched) {
          compressed.session_metadata = compressed.session_metadata || {};
          Object.assign(compressed.session_metadata, enriched.session_metadata);
        }

        // This request.data is already just the handoff's "middle" slice —
        // the outer handoff logic owns edge-verbatim semantics for the
        // real conversation's start/end, so this inner call shouldn't
        // also verbatim-ify the edges of the slice itself.
        const lean = buildLeanExport(compressed, conversation.messages, { applyEdgeVerbatim: false });
        sendResponse({ success: true, lean });
      } catch (error) {
        console.error('[LISA] compressForHandoff error:', error);
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true;
  }

  // Handle reconstruction
  if (request.action === 'reconstruct') {
    try {
      const reconstructed = compressor.reconstruct(request.data);
      sendResponse({ success: true, reconstructed });
    } catch (error) {
      console.error('[LISA] Reconstruction error:', error);
      sendResponse({ success: false, error: error.message });
    }
    return false;
  }
  
  // Handle hash generation (async)
  if (request.action === 'generateHash') {
    hasher.generateHash(request.data).then(hashData => {
      sendResponse({ success: true, hashData });
    }).catch(error => {
      console.error('[LISA] Hash generation error:', error);
      sendResponse({ success: false, error: error.message });
    });
    return true; // Keep channel open for async
  }
  
  // Handle hash verification (async)
  if (request.action === 'verifyHash') {
    hasher.verify(request.data, request.hash).then(isValid => {
      sendResponse({ success: true, isValid });
    }).catch(error => {
      sendResponse({ success: false, error: error.message });
    });
    return true;
  }
  
  // Handle selected text compression
  if (request.action === 'compressSelectedText') {
    try {
      const snippet = {
        platform: 'text-selection',
        conversationId: 'snippet-' + Date.now(),
        url: request.url,
        title: request.title,
        extractedAt: new Date().toISOString(),
        messageCount: 1,
        messages: [{
          role: 'text-snippet',
          content: request.text,
          index: 0,
          timestamp: new Date().toISOString()
        }]
      };
      
      const compressed = compressor.compress(snippet);
      sendResponse({ success: true, compressed });
    } catch (error) {
      sendResponse({ success: false, error: error.message });
    }
    return false;
  }

  // Handle floating button save
  if (request.action === 'extractAndSave') {
    (async () => {
      try {
        // Get the active tab
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab) {
          sendResponse({ success: false, error: 'No active tab' });
          return;
        }

        // Skip re-extraction when caller already provides data (e.g. popup compress path)
        let extractResponse = null;
        if (!request.data) {
          try {
            extractResponse = await chrome.tabs.sendMessage(tab.id, { action: 'extractConversation' });
          } catch (err) {
            sendResponse({ success: false, error: 'Could not connect to page. Try refreshing.' });
            return;
          }
          if (!extractResponse || !extractResponse.success) {
            sendResponse({ success: false, error: extractResponse?.error || 'Extraction failed' });
            return;
          }
        }

        // Ensure required fields exist
          const data = request.data || extractResponse?.data || {};
          data.platform = data.platform || snapshotManager.getPlatformName(tab.url);
          data.url = data.url || tab.url;
          data.title = data.title || tab.title || 'Untitled';
          data.messageCount = data.messageCount || (data.messages?.length || 0);

          // Tag format if provided
          if (request.format) data.format = request.format;
          // Save snapshot with appropriate source — caller can override
          const source = request.source || (request.data ? 'extension-compressed' : 'floating-button');
          const snapshot = await snapshotManager.saveSnapshot(data, source);
        sendResponse({ success: true, snapshot });
        
      } catch (error) {
        console.error('[LISA] Extract and save error:', error);
        sendResponse({ success: false, error: error.message, code: error.code });
      }
    })();
    return true; // Keep channel open for async
  }
  

  // Handle LISA-V save
  if (request.action === "saveLisaV") {
    (async () => {
      try {
        const data = request.data;
        // Build v2-shaped input so saveSnapshot() produces a correct snapshot
        const conversation = {
          format: 'lisa-v',
          messages: [],
          content: { blocks: data.content, stats: data.stats },
          platform: data.platform,
          url: data.url,
          title: data.title || "LISA-V Capture",
          messageCount: (data.stats?.userMessages || 0) + (data.stats?.assistantMessages || 0)
        };
        const saved = await snapshotManager.saveSnapshot(conversation, "floating-button-lisav");
        sendResponse({ success: true, snapshot: saved });
      } catch (error) {
        console.error("[LISA] LISA-V save error:", error);
        sendResponse({ success: false, error: error.message, code: error.code });
      }
    })();
    return true;
  }
  // Handle snapshot operations
  if (request.action === 'getSnapshots') {
    snapshotManager.getSnapshots().then(snapshots => {
      sendResponse({ success: true, snapshots });
    }).catch(error => {
      sendResponse({ success: false, error: error.message });
    });
    return true;
  }

  if (request.action === 'getFullSnapshot') {
    snapshotManager.getSnapshot(request.id).then(snapshot => {
      sendResponse({ success: true, snapshot });
    }).catch(error => {
      sendResponse({ success: false, error: error.message });
    });
    return true;
  }

  // Phase 6: Get version history for a conversation
  if (request.action === 'getVersionHistory') {
    snapshotManager.getVersionHistory(request.rootId).then(history => {
      sendResponse({ success: true, history });
    }).catch(error => {
      sendResponse({ success: false, error: error.message });
    });
    return true;
  }

  if (request.action === 'deleteSnapshot') {
    snapshotManager.deleteSnapshot(request.id).then(() => {
      sendResponse({ success: true });
    }).catch(error => {
      sendResponse({ success: false, error: error.message });
    });
    return true;
  }

  if (request.action === 'clearSnapshots') {
    snapshotManager.clearAllSnapshots().then(() => {
      sendResponse({ success: true });
    }).catch(error => {
      sendResponse({ success: false, error: error.message });
    });
    return true;
  }

  // Handle analytics tracking
  if (request.action === 'trackEvent') {
    console.debug('[LISA] Event:', request.event, request.data);
    // Future: send to analytics backend
    sendResponse({ success: true });
    return false;
  }

  return false;
});

// ============================================
// CONTEXT MENU SETUP
// ============================================

function createContextMenus() {
  // Titles follow the interface language (Settings → Interface language).
  lisaI18nInit().then(() => createContextMenusNow());
}

try {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.uiLanguage) createContextMenus();
  });
} catch (_) { /* storage events unavailable */ }

function createContextMenusNow() {
  // Remove existing menus first to avoid duplicates
  chrome.contextMenus.removeAll(() => {
    // Export selected text to LISA
    chrome.contextMenus.create({
      id: 'export-selection',
      title: lisaT('📤 Export Selection to LISA'),
      contexts: ['selection']
    }, () => {
      if (chrome.runtime.lastError) {
        console.error('[LISA] Failed to create export-selection menu:', chrome.runtime.lastError);
      }
    });

    // Copy selection as LISA context (MD-wrapped for AI consumption)
    chrome.contextMenus.create({
      id: 'copy-as-lisa',
      title: lisaT('📋 Copy as LISA Context'),
      contexts: ['selection']
    }, () => {
      if (chrome.runtime.lastError) {
        console.error('[LISA] Failed to create send-to-ai menu:', chrome.runtime.lastError);
      }
    });
    
    // Star the message the selection is in: kept word for word when the
    // conversation is compressed or handed off (AI chat pages only).
    const fabPages = (chrome.runtime.getManifest().content_scripts || [])
      .filter(cs => (cs.js || []).some(f => f.endsWith('lisa-floating-button.js')))
      .flatMap(cs => cs.matches || []);
    chrome.contextMenus.create({
      id: 'star-message',
      title: lisaT('⭐ Keep this message word for word'),
      contexts: ['selection'],
      documentUrlPatterns: fabPages
    }, () => {
      if (chrome.runtime.lastError) {
        console.error('[LISA] Failed to create star-message menu:', chrome.runtime.lastError);
      }
    });

    // Open the selection in Inference Shield (see INFERENCE SHIELD HAND-OFF)
    chrome.contextMenus.create({
      id: 'check-with-shield',
      title: lisaT('🛡 Check with Inference Shield'),
      contexts: ['selection']
    }, () => {
      if (chrome.runtime.lastError) {
        console.error('[LISA] Failed to create check-with-shield menu:', chrome.runtime.lastError);
      }
    });

    console.debug('[LISA] Context menus created');
  });
}

// Create menus on install/update

chrome.runtime.setUninstallURL("https://forms.gle/2Vu8M8NQYP6eKBnR9");
// True when version a is older than b (numeric, "0.53.10" > "0.53.9"). An unknown a is not older.
function lisaVersionBefore(a, b) {
  if (!a) return false;
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  }
  return false;
}

// Updated from a version before the free-key limits: an early adopter (see lisaHasKey).
function lisaMarkEarlyAdopter(details) {
  if (details && details.reason === 'update' && lisaVersionBefore(details.previousVersion, '0.53.2')) {
    return chrome.storage.sync.set({ lisaEarlyAdopter: true });
  }
  return Promise.resolve();
}

// Shown once in the popup after an update to that exact version. Plain text
// (the popup inserts it as text); each line needs its entry in the language files.
const LISA_CHANGELOG = {
  '0.53.7': [
    'LISA now asks for each AI site only when you want it there: Settings → AI sites'
  ],
  '0.53.5': [
    'New, optional: LISA Gateway warns you before a Claude usage limit stops your work (Settings → LISA Gateway)'
  ],
  '0.53.4': [
    'The floating button is smaller: drag it anywhere, LISA remembers the spot on each site'
  ],
  '0.53.2': [
    'Everything LISA does on your computer is now free and unlimited: no daily cap',
    'Star a message (☆ next to it in the chat): it stays word for word in compressed exports and Handoff',
    'LISA in your language: Settings → Interface language',
    'Export & compress straight from the floating button',
    'Long DeepSeek conversations export in full'
  ]
};

// ============================================
// AI SITES: ASKED ONE AT A TIME (0.53.7)
// ============================================
// Until 0.53.6 the manifest asked for all 12 AI sites at install ("Read and change your data on" 18
// addresses) and Extension users found that too much. Now each site is an optional host permission
// (welcome page, the popup's "Enable LISA on …", Settings → AI sites) and its scripts are registered
// here, for the granted sites only, with the same files in the same order as the old manifest entries
// (LISA_SITES in shared/lisa-sites.js). Registrations persist; they are re-synced on install, on start
// and whenever a site is granted or removed (also from chrome://extensions).

// Chrome match pattern ("https://*.perplexity.ai/*") against a URL.
function lisaPatternMatches(pattern, url) {
  const m = /^(\*|https?):\/\/([^/]+)(\/.*)$/.exec(pattern);
  let u;
  try { u = new URL(url); } catch (_) { return false; }
  if (!m) return false;
  if (m[1] !== '*' && u.protocol !== m[1] + ':') return false;
  const host = m[2];
  if (host.startsWith('*.')) {
    const base = host.slice(2);
    if (u.hostname !== base && !u.hostname.endsWith('.' + base)) return false;
  } else if (host !== '*' && u.hostname !== host) return false;
  const path = new RegExp('^' + m[3].split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return path.test(u.pathname + u.search);
}

async function lisaOriginGranted(pattern) {
  try { return await chrome.permissions.contains({ origins: [pattern] }); } catch (_) { return false; }
}

// { <site id>: true|false }, a site counting as granted when any of its addresses is.
async function lisaSitesGranted() {
  const out = {};
  for (const site of LISA_SITES) {
    out[site.id] = false;
    for (const o of site.origins) if (await lisaOriginGranted(o)) { out[site.id] = true; break; }
  }
  return out;
}

let lisaSyncChain = Promise.resolve();
function lisaSyncSites() {
  lisaSyncChain = lisaSyncChain.then(lisaSyncSitesNow, lisaSyncSitesNow);
  return lisaSyncChain;
}

async function lisaSyncSitesNow() {
  const want = [];
  for (const site of LISA_SITES) {
    for (const entry of site.scripts) {
      const matches = [];
      for (const pat of entry.matches) if (await lisaOriginGranted(pat)) matches.push(pat);
      if (!matches.length) continue;
      const reg = { id: 'lisa-' + entry.id, matches, js: entry.js, runAt: 'document_idle', persistAcrossSessions: true };
      if (entry.world) reg.world = entry.world;
      want.push(reg);
    }
  }
  try {
    const have = await chrome.scripting.getRegisteredContentScripts();
    const ours = have.filter(r => r.id.startsWith('lisa-')).map(r => r.id);
    if (ours.length) await chrome.scripting.unregisterContentScripts({ ids: ours });
    if (want.length) await chrome.scripting.registerContentScripts(want);
    console.debug('[LISA] Sites: scripts registered for', want.map(w => w.id).join(', ') || 'no site');
  } catch (e) {
    console.warn('[LISA] Sites: registering scripts failed:', e && e.message);
  }
}

// A site just granted: tabs already open on it get LISA now, without a reload.
async function lisaInjectOpenTabs(origins) {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: origins }); } catch (_) { return; }
  for (const tab of tabs) {
    const siteId = lisaSiteForUrl(tab.url || '');
    const site = siteId && lisaSite(siteId);
    if (!site) continue;
    try {
      const [probe] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => typeof LisaVParser !== 'undefined' || !!document.getElementById('lisa-floating-btn')
      });
      if (probe && probe.result) continue; // already there
      for (const entry of site.scripts) {
        if (!entry.matches.some(p => lisaPatternMatches(p, tab.url))) continue;
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: entry.js, world: entry.world || 'ISOLATED' });
      }
      console.debug('[LISA] Sites: LISA added to open tab', tab.id, siteId);
    } catch (e) {
      console.debug('[LISA] Sites: open tab not updated (reload it):', e && e.message);
    }
  }
}

chrome.permissions.onAdded.addListener(async (perms) => {
  lisaWatchNotifications();
  if (perms && perms.origins && perms.origins.length) {
    await lisaSyncSites();
    await lisaInjectOpenTabs(perms.origins);
  }
});
chrome.permissions.onRemoved.addListener((perms) => {
  if (perms && perms.origins && perms.origins.length) lisaSyncSites();
});
chrome.runtime.onStartup.addListener(() => { lisaSyncSites(); });

// Before 0.53.7 every AI site was granted at install. Chrome keeps the ones that were host permissions,
// but HuggingChat, Meta AI and Poe were granted only through the old content-script list and are lost
// (tested on an update from 0.53.6). The popup offers the lost ones back once (lisaReenableSites). Runs
// once: on the update event, or at the first worker start after it (a new install marks it done).
async function lisaCheckLostSites() {
  try {
    const { lisaSitesMigrated } = await chrome.storage.local.get(['lisaSitesMigrated']);
    if (lisaSitesMigrated) return;
    await chrome.storage.local.set({ lisaSitesMigrated: LISA_VERSION });
    const granted = await lisaSitesGranted();
    const lost = Object.keys(granted).filter((id) => !granted[id]);
    if (lost.length) await chrome.storage.local.set({ lisaReenableSites: lost });
    await lisaSyncSites();
  } catch (_) { /* tried again at the next start */ }
}
setTimeout(lisaCheckLostSites, 3000);

chrome.runtime.onInstalled.addListener((details) => {
  console.debug("[LISA] Extension installed/updated:", details.reason);
  createContextMenus();
  lisaSyncSites();
  if (details.reason === 'install') chrome.storage.local.set({ lisaSitesMigrated: LISA_VERSION });
  // A new install starts on the welcome page: "Which AIs do you use?" (one Chrome prompt for those only).
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/welcome/welcome.html') }).catch(() => {});
  }

  // Generate anonymous install ID for free-tier API tracking
  chrome.storage.sync.get(['installId'], (result) => {
    if (!result.installId) {
      const id = 'free-' + crypto.randomUUID();
      chrome.storage.sync.set({ installId: id });
      console.debug('[LISA] Install ID generated:', id);
    }
  });
  
  // "What's new" after an update (not a fresh install): the lists of every version after the
  // one the user had, up to this one, newest first (someone going 0.53.4 -> 0.53.6 still sees
  // 0.53.5's list). A version without a list adds nothing. (It used to show one hard-coded list
  // from an old release on every minor update.) Write the next version's list here.
  if (details.reason === 'update') {
    lisaMarkEarlyAdopter(details);
    lisaCheckLostSites();
    const currentVersion = chrome.runtime.getManifest().version;
    const prev = details.previousVersion;
    const changelog = prev ? Object.keys(LISA_CHANGELOG)
      .filter(v => lisaVersionBefore(prev, v) && !lisaVersionBefore(currentVersion, v))
      .sort((a, b) => (lisaVersionBefore(a, b) ? 1 : -1))
      .flatMap(v => LISA_CHANGELOG[v]) : [];
    if (changelog.length && prev !== currentVersion) {
      chrome.storage.local.set({ showWhatsNew: true, updatedToVersion: currentVersion, changelog });
      console.debug('[LISA] Update detected:', details.previousVersion, '->', currentVersion);
    } else {
      chrome.storage.local.remove(['showWhatsNew', 'updatedToVersion', 'changelog']);
    }
  }
});

// Also create menus on service worker startup (in case of restart)
chrome.runtime.onStartup.addListener(() => {
  console.debug('[LISA] Service worker started');
  createContextMenus();
});

// ============================================
// CONTEXT MENU CLICK HANDLERS
// ============================================

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || !tab.id) {
    console.error('[LISA] No valid tab for context menu action');
    showNotification('Error', '❌ No active tab found');
    return;
  }

  if (info.menuItemId === 'export-selection') {
    await handleExportSelection(info, tab);
  }
  if (info.menuItemId === 'copy-as-lisa') {
    await handleCopyAsLisa(info, tab);
  }
  if (info.menuItemId === 'check-with-shield') {
    await handleCheckWithShield(info, tab);
  }
  if (info.menuItemId === 'star-message') {
    try {
      await chrome.tabs.sendMessage(tab.id, { action: 'lisaPageAction', which: 'star-selection', text: info.selectionText || '' });
    } catch (_) {
      showNotification('LISA', 'Reload the page, then try again.', tab);
    }
  }
});

async function handleExportSelection(info, tab) {
  try {
    const selectedText = info.selectionText;
    
    if (!selectedText || selectedText.trim().length === 0) {
      showNotification('LISA', '❌ No text selected', tab);
      return;
    }
    
    // Create snippet data
    const snippet = {
      platform: 'text-selection',
      conversationId: 'snippet-' + Date.now(),
      url: info.pageUrl,
      title: tab.title || 'Selected Text',
      extractedAt: new Date().toISOString(),
      messageCount: 1,
      messages: [{
        role: 'text-snippet',
        content: selectedText,
        index: 0,
        timestamp: new Date().toISOString()
      }]
    };
    
    const compressed = compressor.compress(snippet);
    
    // Download with Save As dialog
    await downloadCompressedData(compressed, 'snippet', tab);
    
    // Show notification
    showNotification('LISA', `✅ Selection saved! ${selectedText.length} chars → ${compressed.metadata.compressionRatio}:1 ratio`, tab);
    
  } catch (error) {
    console.error('[LISA] Export selection error:', error);
    showNotification('LISA', `❌ Failed: ${error.message}`, tab);
  }
}

// Name of the AI platform (or site) a URL belongs to, for labels.
function detectSourcePlatform(sourceUrl) {
  let sourcePlatform = 'unknown';
  if (/claude\.ai\/code/.test(sourceUrl)) sourcePlatform = 'Claude Code';
  else if (/claude\.ai/.test(sourceUrl)) sourcePlatform = 'Claude';
  else if (/chatgpt\.com|chat\.openai\.com/.test(sourceUrl)) sourcePlatform = 'ChatGPT';
  else if (/gemini\.google/.test(sourceUrl)) sourcePlatform = 'Gemini';
  else if (/mistral\.ai/.test(sourceUrl)) sourcePlatform = 'Mistral';
  else if (/deepseek\.com/.test(sourceUrl)) sourcePlatform = 'DeepSeek';
  else if (/copilot\.(microsoft\.)?com/.test(sourceUrl)) sourcePlatform = 'Copilot';
  else if (/perplexity\.ai/.test(sourceUrl)) sourcePlatform = 'Perplexity';
  else if (/x\.ai|grok\.com/.test(sourceUrl)) sourcePlatform = 'Grok';
  else if (/huggingface\.co\/chat/.test(sourceUrl)) sourcePlatform = 'HuggingChat';
  else if (/meta\.ai/.test(sourceUrl)) sourcePlatform = 'Meta AI';
  else if (/poe\.com/.test(sourceUrl)) sourcePlatform = 'Poe';
  else if (sourceUrl) { try { sourcePlatform = new URL(sourceUrl).hostname.replace(/^www\./, ''); } catch (e) {} }
  return sourcePlatform;
}

// ============================================
// INFERENCE SHIELD HAND-OFF
// ============================================
// "Check with Inference Shield" (right-click, floating button, library) opens
// the Shield app in a new tab next to the current one. The text and the
// user's sign-in never go in the URL: they wait here in session storage,
// keyed by the new tab's id, for at most 2 minutes, and are handed over once
// to src/content/shield-bridge.js, which runs only on the Shield origin.
const SHIELD_ORIGIN = 'https://shield.sat-chain.com';
const LISA_SW_API_ORIGIN = 'https://api.sat-chain.com';  // same backend as stripe-config.js's LISA_API_ORIGIN
const SHIELD_APP_URL = SHIELD_ORIGIN + '/app';

// LISA Gateway (budget meter + handoff checkpoints, same LISA key). The Railway address is the fallback
// while the custom domain's certificate is new. Both are in the manifest's connect-src; no host permission
// is needed: the gateway answers extension origins with CORS.
const LISA_GATEWAY_ORIGINS = ['https://gateway.sat-chain.com', 'https://lisa-gateway-production.up.railway.app'];
const LISA_USAGE_RESEND_MS = 30 * 60 * 1000;

async function lisaUsageReportEnabled() {
  const r = await chrome.storage.sync.get(['gatewayUsageReport', 'licenseKey']);
  return r.gatewayUsageReport === true && !!r.licenseKey;
}

// Only the percentages and reset times go out, with the key in a header (never in the URL). An unchanged
// report is not resent for 30 minutes. The result is kept for the popup's "Last sent" line.
async function lisaReportClaudeUsage(limits) {
  if (!(await lisaUsageReportEnabled())) return { ok: false, error: 'off' };
  const { licenseKey } = await chrome.storage.sync.get(['licenseKey']);
  const clean = (Array.isArray(limits) ? limits : []).slice(0, 8)
    .filter(l => l && /^(five_hour|seven_day)(_[a-z0-9]+){0,4}$/.test(l.key) && Number.isFinite(Number(l.utilization)))
    .map(l => ({ key: l.key, utilization: Math.max(0, Math.min(1000, Number(l.utilization))),
      resets_at: typeof l.resets_at === 'string' ? l.resets_at.slice(0, 40) : null }));
  if (!clean.length) return { ok: false, error: 'nothing to send' };
  const sig = JSON.stringify(clean.map(l => [l.key, Math.round(l.utilization), l.resets_at]));
  const { lisaUsageLast } = await chrome.storage.local.get(['lisaUsageLast']);
  if (lisaUsageLast && lisaUsageLast.sig === sig && Date.now() - lisaUsageLast.at < LISA_USAGE_RESEND_MS) {
    return { ok: true, skipped: true };
  }
  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) { /* no zone */ }
  const headers = { 'Content-Type': 'application/json', 'X-License-Key': licenseKey };
  if (tz) headers['X-Timezone'] = tz;
  let error = 'gateway unreachable';
  for (const origin of LISA_GATEWAY_ORIGINS) {
    try {
      const r = await fetch(origin + '/v1/usage/auto', { method: 'POST', headers,
        body: JSON.stringify({ source: 'claude.ai', limits: clean }) });
      if (r.ok) {
        const d = await r.json();
        const plans = (d.plans || []).map(p => ({ name: String(p.name || ''), status: String(p.status || ''),
          message: String(p.message || '') }));
        await chrome.storage.local.set({ lisaUsageLast: { sig, at: Date.now(), plans } });
        let alerts = [];
        try { alerts = await lisaUsageAlerts(d.plans || []); } catch (_) { /* a warning must never stop the report */ }
        return { ok: true, plans, alerts };
      }
      error = 'HTTP ' + r.status;
      if (r.status < 500) break;  // a refused key or report won't do better at the other address
    } catch (_) { /* network: try the next address */ }
  }
  return { ok: false, error };
}
// Usage warnings (0.53.5). The gateway answers every report with a forecast per limit: green (lasts until the
// reset), yellow (at this pace it runs out before the reset), red (within 24 h), blocked (reached). LISA warns in
// three places: the toolbar badge (always reflects the latest report), and once per level per period a toast on
// the claude.ai page plus a desktop notification. Only from 50% used (or blocked): early in a period a short burst
// makes the pace look alarming. Setting `gatewayUsageAlerts` (sync, on unless false) under the report setting.
const LISA_USAGE_LEVEL = { yellow: 1, red: 2, blocked: 3 };
const LISA_USAGE_ALERT_MIN_PCT = 50;
const LISA_GATEWAY_PAGE = 'https://gateway.sat-chain.com';

async function lisaUsageAlertsOn() {
  const r = await chrome.storage.sync.get(['gatewayUsageAlerts']);
  return r.gatewayUsageAlerts !== false;
}

function lisaUsageLabel(autoKey) {
  const key = String(autoKey || '').split(':').pop();
  if (key === 'five_hour') return lisaT('Claude 5-hour session');
  if (key === 'seven_day') return lisaT('Claude weekly limit');
  const m = key.match(/^seven_day_([a-z0-9_]+)$/);
  if (m) return lisaT('Claude weekly limit') + ' (' + m[1].replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) + ')';
  if (/^five_hour_/.test(key)) return lisaT('Claude 5-hour session');
  return 'Claude';
}

function lisaUsageWhen(iso) {
  const t = new Date(iso);
  if (isNaN(t)) return '';
  const lang = lisaI18nLang === 'zh' ? 'zh-CN' : lisaI18nLang;
  try {
    return t.toLocaleString(lang, { weekday: 'long', hour: '2-digit', minute: '2-digit' });
  } catch (_) {
    return t.toLocaleString();
  }
}

function lisaUsageAlertText(p) {
  const pct = Math.round(Number(p.used_pct) || 0);
  const title = lisaUsageLabel(p.auto) + ': ' + pct + '%';
  const lines = [];
  if (p.status === 'blocked') {
    lines.push(lisaT('Limit reached.'), lisaT('It resets ' + lisaUsageWhen(p.resets_at) + '.'));
    lines.push(lisaT('Save a checkpoint and hand off to another AI until then.'));
  } else {
    lines.push(lisaT("At this pace you'll reach it " + lisaUsageWhen(p.runs_out_at) + ', before it resets ' + lisaUsageWhen(p.resets_at) + '.'));
    if (p.status === 'red') lines.push(lisaT('Save a checkpoint now, so a handoff loses nothing.'));
  }
  return { title, body: lines.join(' ') };
}

// The badge state is kept with the reset time of the limit it warns about, so a service-worker start (or a
// browser restart) restores it, and clears it once that limit has reset even if claude.ai is never reopened.
async function lisaUsageBadge(level, tip, until) {
  try {
    if (level) await chrome.storage.local.set({ lisaUsageBadge: { level, tip: tip || '', until: until || '' } });
    else await chrome.storage.local.remove(['lisaUsageBadge']);
    await chrome.action.setBadgeText({ text: level ? '!' : '' });
    if (level) await chrome.action.setBadgeBackgroundColor({ color: level >= 2 ? '#dc2626' : '#f59e0b' });
    await chrome.action.setTitle({ title: tip || '' });  // '' = back to the manifest's title
  } catch (_) { /* no action API: nothing to show */ }
}

async function lisaUsageAlerts(plans) {
  if (!(await lisaUsageAlertsOn())) { await lisaUsageBadge(0); return []; }
  const now = Date.now();
  const { lisaUsageAlerted = {} } = await chrome.storage.local.get(['lisaUsageAlerted']);
  const seen = {};
  for (const [k, v] of Object.entries(lisaUsageAlerted)) {  // forget periods that have reset
    const reset = Date.parse(k.split('|')[1] || '');
    if (reset > now) seen[k] = v;
  }
  let worst = 0, worstText = null, worstUntil = '';
  const fresh = [];
  for (const p of plans) {
    if (!p || !p.auto) continue;
    const level = LISA_USAGE_LEVEL[p.status] || 0;
    if (!level || (p.status !== 'blocked' && !(Number(p.used_pct) >= LISA_USAGE_ALERT_MIN_PCT))) continue;
    const text = lisaUsageAlertText(p);
    if (level > worst) { worst = level; worstText = text; worstUntil = p.resets_at; }
    const key = p.auto + '|' + p.resets_at;
    if ((seen[key] || 0) >= level) continue;
    seen[key] = level;
    fresh.push({ level, status: p.status, ...text });
  }
  await chrome.storage.local.set({ lisaUsageAlerted: seen });
  await lisaUsageBadge(worst, worstText ? 'LISA · ' + worstText.title + ' · ' + worstText.body : '', worstUntil);
  for (const a of fresh) {
    try {
      if (!chrome.notifications) break; // not granted: the badge and the page card remain
      chrome.notifications.create('lisa-usage-' + now + '-' + a.level, {
        type: 'basic', iconUrl: '/public/icon128.png', title: a.title, message: a.body,
        priority: a.level >= 2 ? 2 : 1, requireInteraction: a.level >= 2
      });
    } catch (_) { /* notifications blocked by the system: the badge and the page toast remain */ }
  }
  return fresh;
}

// Notifications are optional since 0.53.7 (asked when the Gateway warnings are switched on): chrome.notifications
// only exists once granted, so the click listener is attached at start and again when the permission arrives.
function lisaOnNotificationClick(id) {
  if (!String(id).startsWith('lisa-usage-')) return;
  chrome.tabs.create({ url: LISA_GATEWAY_PAGE });
  chrome.notifications.clear(id);
}
function lisaWatchNotifications() {
  try {
    if (chrome.notifications && !chrome.notifications.onClicked.hasListener(lisaOnNotificationClick)) {
      chrome.notifications.onClicked.addListener(lisaOnNotificationClick);
    }
  } catch (_) { /* not granted */ }
}
lisaWatchNotifications();

chrome.storage.local.get(['lisaUsageBadge']).then(({ lisaUsageBadge: b }) => {
  if (!b) return;
  if (Date.parse(b.until) > Date.now()) lisaUsageBadge(b.level, b.tip, b.until);
  else lisaUsageBadge(0);
}).catch(() => {});

// Turning the report or the warnings off clears the badge at once.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  const off = (changes.gatewayUsageReport && changes.gatewayUsageReport.newValue !== true) ||
    (changes.gatewayUsageAlerts && changes.gatewayUsageAlerts.newValue === false);
  if (off) { lisaUsageBadge(0); chrome.storage.local.remove(['lisaUsageAlerted']); }
});

const SHIELD_HANDOFF_TTL_MS = 2 * 60 * 1000;

async function openInferenceShield(text, source, fromTab) {
  if (!text || !text.trim()) return { ok: false, error: 'Nothing to check' };
  const createOpts = { url: SHIELD_APP_URL, active: true };
  if (fromTab && typeof fromTab.index === 'number') {
    createOpts.index = fromTab.index + 1;
    createOpts.windowId = fromTab.windowId;
  }
  const tab = await chrome.tabs.create(createOpts);
  await chrome.storage.session.set({
    ['shieldHandoff:' + tab.id]: { text, source: String(source || 'LISA').slice(0, 80), at: Date.now() }
  });
  return { ok: true };
}

// The user's LISA sign-in for Shield: their license key, else a Google token
// (non-interactive; LISA verifies it server-side).
async function shieldCredential() {
  const { licenseKey } = await chrome.storage.sync.get(['licenseKey']);
  if (licenseKey) return { licenseKey };
  const googleToken = await new Promise((resolve) => {
    try {
      chrome.identity.getAuthToken({ interactive: false }, (token) => {
        resolve(chrome.runtime.lastError ? null : (token || null));
      });
    } catch (_) {
      resolve(null);
    }
  });
  return googleToken ? { googleToken } : {};
}

// 0.53.7: the Shield page asks LISA itself (externally_connectable in the manifest), so LISA needs no
// access to shield.sat-chain.com. Only a top-level Shield tab may collect, and only its own hand-off.
chrome.runtime.onMessageExternal.addListener((request, sender, sendResponse) => {
  if (!request || request.action !== 'shieldHandoffTake') return false;
  if (sender.origin !== SHIELD_ORIGIN || !sender.tab || sender.frameId !== 0) {
    sendResponse({ payload: null });
    return false;
  }
  takeShieldHandoff({ ...sender, id: chrome.runtime.id })
    .then((payload) => sendResponse({ payload }))
    .catch(() => sendResponse({ payload: null }));
  return true;
});

async function takeShieldHandoff(sender) {
  // Only our own bridge script, running in a top-level Shield tab, may collect.
  if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return null;
  if (sender.origin !== SHIELD_ORIGIN) return null;
  const storageKey = 'shieldHandoff:' + sender.tab.id;
  const stored = (await chrome.storage.session.get([storageKey]))[storageKey];
  await chrome.storage.session.remove(storageKey);
  if (!stored || Date.now() - stored.at > SHIELD_HANDOFF_TTL_MS) return null;
  return { text: stored.text, source: stored.source, ...(await shieldCredential()) };
}

async function handleCheckWithShield(info, tab) {
  // Read the selection from the page so line breaks survive (selectionText
  // collapses whitespace); fall back to selectionText if the page refuses.
  let text = '';
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [info.frameId || 0] },
      func: () => window.getSelection().toString()
    });
    text = (result && result.result) || '';
  } catch (_) { /* restricted page */ }
  if (!text.trim()) text = info.selectionText || '';
  if (!text.trim()) {
    showNotification('LISA', '❌ No text selected', tab);
    return;
  }
  const source = `Selection from ${detectSourcePlatform(info.pageUrl || '')}`;
  const result = await openInferenceShield(text, source, tab);
  if (!result.ok) showNotification('LISA', "❌ Couldn't open Inference Shield", tab);
}

async function handleCopyAsLisa(info, tab) {
  try {
    const selectedText = info.selectionText;
    if (!selectedText || selectedText.trim().length === 0) {
      showNotification('LISA', '❌ No text selected', tab);
      return;
    }

    // Detect source platform
    const sourceUrl = info.pageUrl || '';
    const sourcePlatform = detectSourcePlatform(sourceUrl);

    const version = chrome.runtime.getManifest().version;
    const timestamp = new Date().toISOString();

    // Build LISA context wrapper
    let md = '# LISA Context Transfer — Selection\n\n';
    md += '> Selected from ' + sourcePlatform + ' via LISA v' + version + '\n';
    md += '> Paste into any AI chat to transfer this context.\n\n';
    md += '---\n\n';
    md += selectedText + '\n\n';
    md += '---\n';
    md += '*LISA v' + version + ' • ' + timestamp + '*\n';

    // Copy via LISA's content script (AI platforms); on any other page,
    // inject a one-off copier — the menu click grants activeTab.
    try {
      await chrome.tabs.sendMessage(tab.id, { action: 'copyToClipboard', text: md });
    } catch (e) {
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: info.frameId ? [info.frameId] : [0] },
        func: (text) => {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          const ok = document.execCommand('copy');
          ta.remove();
          if (ok) return true;
          return navigator.clipboard.writeText(text).then(() => true, () => false);
        },
        args: [md]
      });
      if (!res || !res.result) throw new Error('clipboard write refused');
    }

    showNotification('LISA', '✅ Copied! ' + selectedText.length + ' chars from ' + sourcePlatform + ' — paste into any AI chat.', tab);

  } catch (error) {
    console.error('[LISA] Copy failed:', error);
    showNotification('LISA', '❌ Copy failed — try selecting text and using Ctrl+C', tab);
  }
}


// ============================================
// HELPER FUNCTIONS
// ============================================

async function ensureContentScriptLoaded(tab) {
  // Check if parser is already ready for this tab
  const tabInfo = readyTabs.get(tab.id);
  if (tabInfo && (Date.now() - tabInfo.timestamp) < 300000) { // 5 min cache
    return true;
  }
  
  // Try to inject the appropriate content script
  try {
    // First try sending a ping
    const pingResponse = await sendMessageWithTimeout(tab.id, { action: 'ping' }, 1000).catch(() => null);
    if (pingResponse) {
      return true;
    }
    
    // Determine which script to inject based on URL
    const url = tab.url || '';
    let scriptFile = 'src/content/universal-parser.js';
    
    if (url.includes('claude.ai/code/')) scriptFile = 'src/content/claude-code-parser.js';
    else if (url.includes('claude.ai')) scriptFile = 'src/content/claude-parser.js';
    else if (url.includes('chatgpt.com')) scriptFile = 'src/content/chatgpt-parser.js';
    else if (url.includes('gemini.google.com')) scriptFile = 'src/content/gemini-parser.js';
    else if (url.includes('grok.com')) scriptFile = 'src/content/grok-parser.js';
    else if (url.includes('chat.mistral.ai')) scriptFile = 'src/content/mistral-parser.js';
    else if (url.includes('chat.deepseek.com')) scriptFile = 'src/content/deepseek-parser.js';
    else if (/copilot\.(microsoft\.)?com/.test(url)) scriptFile = 'src/content/copilot-parser.js';
    else if (url.includes('perplexity.ai')) scriptFile = 'src/content/perplexity-parser.js';
    else if (url.includes('poe.com')) scriptFile = 'src/content/poe-parser.js';
    else if (url.includes('huggingface.co')) scriptFile = 'src/content/huggingchat-parser.js';
    else if (url.includes('meta.ai')) scriptFile = 'src/content/metaai-parser.js';
    
    // Inject the script
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: [scriptFile]
    });
    
    // Wait a moment for script to initialize
    await new Promise(resolve => setTimeout(resolve, 500));
    
    return true;
  } catch (error) {
    console.error('[LISA] Failed to inject content script:', error);
    throw new Error('Cannot access this page. Try refreshing.');
  }
}

function sendMessageWithTimeout(tabId, message, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Request timed out'));
    }, timeout);
    
    chrome.tabs.sendMessage(tabId, message, (response) => {
      clearTimeout(timer);
      
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(response);
      }
    });
  });
}

// Saves the file from the page the right-click came from (activeTab), so LISA needs no downloads
// permission (0.53.7). Chrome's own "Ask where to save each file" setting decides whether a dialog shows.
async function downloadCompressedData(compressed, prefix = null, tab = null) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const platform = (compressed.metadata.platform || 'unknown').replace(/[.\s()]/g, '-');
  const title = lisaSafeTitle(compressed.metadata.title || "", 30, "-");
  const basePrefix = prefix || platform;
  const filePrefix = title ? basePrefix + "-" + title : basePrefix;
  const filename = `lisa-${filePrefix}-${timestamp}.json`;
  
  const dataStr = JSON.stringify(compressed, null, 2);
  if (!tab || !tab.id) throw new Error('No page to save from');
  const [res] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (text, name) => {
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      document.documentElement.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      return true;
    },
    args: [dataStr, filename]
  });
  if (!res || !res.result) throw new Error('Download failed');
  return true;
}

// Results of the right-click actions. Since 0.53.7 they show as a small card on the page (the click gives
// LISA access to that tab, activeTab), so they don't need the notifications permission; a desktop
// notification only when there is no page to show it on and the permission was granted.
async function showNotification(title, message, tab) {
  const text = lisaT(message);
  if (tab && tab.id) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (msg, dir) => {
          const old = document.getElementById('lisa-page-note');
          if (old) old.remove();
          const box = document.createElement('div');
          box.id = 'lisa-page-note';
          box.dir = dir;
          box.textContent = msg;
          box.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;max-width:340px;padding:10px 14px;' +
            'background:#1f1f23;color:#fff;border:1px solid #3b82f6;border-radius:10px;font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;' +
            'box-shadow:0 8px 30px rgba(0,0,0,.4);white-space:pre-wrap;cursor:pointer';
          box.addEventListener('click', () => box.remove());
          document.documentElement.appendChild(box);
          setTimeout(() => box.remove(), 6000);
        },
        args: ['LISA · ' + text, lisaI18nDir()]
      });
      return;
    } catch (_) { /* a page LISA can't touch (chrome://, the Web Store): fall through */ }
  }
  try {
    if (chrome.notifications) {
      chrome.notifications.create({ type: 'basic', iconUrl: '/public/icon48.png', title, message: text });
      return;
    }
  } catch (_) { /* fall through */ }
  console.info('[LISA]', title, text);
}

// Clean up old tab entries periodically
setInterval(() => {
  const now = Date.now();
  for (const [tabId, info] of readyTabs.entries()) {
    if (now - info.timestamp > 600000) { // 10 minutes
      readyTabs.delete(tabId);
    }
  }
}, 60000);

// ============================================
// AUTO-SNAPSHOT ON TAB CLOSE
// ============================================

// Track tabs with AI platforms for auto-save
const aiPlatformTabs = new Map();

// Detect when user navigates to AI platform
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url) {
    const aiPlatforms = [
      'claude.ai',
      'chatgpt.com',
      'gemini.google.com',
      'grok.com',
      'chat.mistral.ai',
      'chat.deepseek.com',
      'copilot.microsoft.com',
      'copilot.com',
      'perplexity.ai'
    ];
    
    const isAIPlatform = aiPlatforms.some(p => tab.url.includes(p));
    
    if (isAIPlatform) {
      aiPlatformTabs.set(tabId, {
        url: tab.url,
        title: tab.title,
        platform: snapshotManager.getPlatformName(tab.url),
        lastSeen: Date.now()
      });
    }
  }
});

// Auto-save when AI platform tab is closed
chrome.tabs.onRemoved.addListener((tabId) => {
  readyTabs.delete(tabId);
  aiPlatformTabs.delete(tabId);
});
console.debug('[LISA] Core compression engine initialized v' + LISA_VERSION);