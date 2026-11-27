// Pure text parsing and word-counting engine (no DOM or SillyTavern runtime dependencies).

export const SETTINGS_KEY = 'sillytavern_word_count';

export const DEFAULT_EXCLUDE_RULES = [
  { start: '<think>', end: '</think>' },
  { start: '<thinking>', end: '</thinking>' },
];

export const DEFAULT_SETTINGS = {
  enabled: true,
  showAi: true,
  showUser: true,
  displayTargetRaw: 'content',
  userIgnoreTargets: true,
  missingTargetMode: 'fallback', // 'fallback' | 'zero'
  countMode: 'non_whitespace',   // 'non_whitespace' | 'letters_only' | 'cjk_word'
  stripMarkdown: true,
  excludeEnabled: true,
  excludeRules: DEFAULT_EXCLUDE_RULES.map(r => ({ ...r })),
  realtimeStreaming: true,
  realtimeEditing: true,
  showInputCounter: true,
  showChatTotalsInPopover: true,
};

const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

// Standard HTML formatting/layout tags ignored during auto-discovery unless explicitly configured.
const IGNORED_DISCOVERY_TAGS = new Set([
  ...VOID_HTML_TAGS,
  'a', 'abbr', 'b', 'bdi', 'bdo', 'blockquote', 'caption', 'cite', 'code',
  'dd', 'del', 'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'font',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'i', 'ins', 'kbd', 'li', 'mark', 'ol',
  'p', 'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'script', 'small', 'span',
  'strong', 'style', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th',
  'thead', 'time', 'tr', 'u', 'ul', 'var',
]);

const REASONING_ALIASES = new Set(['think', 'thinking', 'reasoning']);

export function escapeRE(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeSettings(raw = {}) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const rules = Array.isArray(s.excludeRules)
    ? s.excludeRules
      .filter(r => r && typeof r === 'object')
      .map(r => ({ start: String(r.start ?? ''), end: String(r.end ?? '') }))
    : DEFAULT_EXCLUDE_RULES.map(r => ({ ...r }));

  return {
    enabled: s.enabled !== false,
    showAi: s.showAi !== false,
    showUser: s.showUser !== false,
    displayTargetRaw: typeof s.displayTargetRaw === 'string' ? s.displayTargetRaw : DEFAULT_SETTINGS.displayTargetRaw,
    userIgnoreTargets: s.userIgnoreTargets !== false,
    missingTargetMode: s.missingTargetMode === 'zero' ? 'zero' : 'fallback',
    countMode: ['non_whitespace', 'letters_only', 'cjk_word'].includes(s.countMode)
      ? s.countMode
      : DEFAULT_SETTINGS.countMode,
    stripMarkdown: s.stripMarkdown !== false,
    excludeEnabled: s.excludeEnabled !== false,
    excludeRules: rules,
    realtimeStreaming: s.realtimeStreaming !== false,
    realtimeEditing: s.realtimeEditing !== false,
    showInputCounter: s.showInputCounter !== false,
    showChatTotalsInPopover: s.showChatTotalsInPopover !== false,
  };
}

/**
 * Parse a comma/newline separated list of tag names (accepts `content`, `<content>`, `</content>`).
 * Returns normalized lowercase unique tag names while preserving order.
 */
export function parseTargetTags(raw) {
  const input = Array.isArray(raw) ? raw.join('\n') : String(raw ?? '');
  const seen = new Set();
  const result = [];
  for (const part of input.split(/[\r\n,，]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(?:<\/?\s*([\p{L}_][\p{L}\p{N}_.: -]*?)\s*\/?>|([\p{L}_][\p{L}\p{N}_.: -]*))$/u);
    if (!match) continue;
    const rawName = (match[1] ?? match[2]).trim();
    const key = rawName.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push({ key, label: rawName });
  }
  return result;
}

/**
 * Split exclude rules into XML-style tag exclusions and literal start/end delimiter pairs.
 */
export function parseExcludeRules(rules = [], enabled = true) {
  if (!enabled || !Array.isArray(rules)) {
    return { excludeTags: new Set(), excludeLiterals: [] };
  }
  const excludeTags = new Set();
  const excludeLiterals = [];
  const seenLiterals = new Set();

  for (const pair of rules) {
    const start = String(pair?.start ?? '');
    const end = String(pair?.end ?? '');
    if (!start.trim() || !end.trim()) continue;
    const tagMatch = start.trim().match(/^<([\p{L}_][\p{L}\p{N}_.: -]*)>$/u);
    if (tagMatch && end.trim().toLowerCase() === `</${tagMatch[1].toLowerCase()}>`) {
      excludeTags.add(tagMatch[1].toLowerCase());
    } else {
      const sig = `${start}\0${end}`;
      if (!seenLiterals.has(sig)) {
        seenLiterals.add(sig);
        excludeLiterals.push({ start, end });
      }
    }
  }
  return { excludeTags, excludeLiterals };
}

function mergeRanges(ranges) {
  if (!ranges.length) return [];
  const sorted = ranges
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out = [];
  for (const [start, end] of sorted) {
    const prev = out[out.length - 1];
    if (prev && start <= prev[1]) {
      prev[1] = Math.max(prev[1], end);
    } else {
      out.push([start, end]);
    }
  }
  return out;
}

function subtractRanges(includeRanges, excludeRanges) {
  const inc = mergeRanges(includeRanges);
  const exc = mergeRanges(excludeRanges);
  if (!inc.length) return [];
  if (!exc.length) return inc;

  const result = [];
  let j = 0;
  for (const [start, end] of inc) {
    let cur = start;
    while (j < exc.length && exc[j][1] <= cur) j++;
    let k = j;
    while (k < exc.length && exc[k][0] < end) {
      const [es, ee] = exc[k];
      if (es > cur) result.push([cur, Math.min(es, end)]);
      cur = Math.max(cur, ee);
      if (cur >= end) break;
      k++;
    }
    if (cur < end) result.push([cur, end]);
  }
  return result;
}

function sliceRanges(text, ranges) {
  if (!ranges.length) return '';
  return ranges.map(([a, b]) => text.slice(a, b)).join('\n');
}

function findProtectedSpans(text) {
  const spans = [];
  const patterns = [
    /```[\s\S]*?(?:```|$)/g,
    /~~~[\s\S]*?(?:~~~|$)/g,
    /<!--[\s\S]*?(?:-->|$)/g,
    /<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/g,
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      spans.push([m.index, m.index + m[0].length]);
    }
  }
  return mergeRanges(spans);
}

function findLiteralExcludeSpans(text, excludeLiterals, protectedSpans, streaming) {
  const spans = [];
  for (const pair of excludeLiterals) {
    let cursor = 0;
    let start;
    while ((start = text.indexOf(pair.start, cursor)) !== -1) {
      const inProtected = protectedSpans.find(([a, b]) => a <= start && start < b);
      if (inProtected && !pair.start.startsWith('<!--')) {
        cursor = inProtected[1];
        continue;
      }
      let end = text.indexOf(pair.end, start + pair.start.length);
      if (end < 0) {
        if (streaming) {
          spans.push([start, text.length]);
        }
        break;
      }
      if (pair.start !== pair.end) {
        let next = start + pair.start.length;
        while ((next = text.indexOf(pair.start, next)) !== -1 && next < end) {
          const nextEnd = text.indexOf(pair.end, end + pair.end.length);
          if (nextEnd < 0) {
            if (streaming) {
              spans.push([start, text.length]);
            }
            end = -1;
            break;
          }
          end = nextEnd;
          next += pair.start.length;
        }
        if (end < 0) break;
      }
      cursor = end + pair.end.length;
      spans.push([start, cursor]);
    }
  }
  return mergeRanges(spans);
}

/**
 * Scan XML-like tag blocks across text.
 * Handles nesting, stray unclosed HTML tags, space-containing custom tag names,
 * and gracefully closes unclosed semantic tags at EOF (for streaming or max-token truncation).
 */
function scanTagBlocks(text, trackedNames, excludeTags, protectedSpans, literalSpans) {
  const ignored = mergeRanges([...protectedSpans, ...literalSpans]);
  const compoundPatterns = [...trackedNames]
    .filter(name => name.includes(' '))
    .sort((a, b) => b.length - a.length)
    .map(name => ({
      name,
      pattern: new RegExp(`^<\\/?${escapeRE(name)}(?=[\\s/>])`, 'iu'),
    }));

  const tokenRe = /<(\/?)([\p{L}_][\p{L}\p{N}_.:-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gu;
  const stack = [];
  const blocks = [];
  let ignoredIdx = 0;

  for (const m of text.matchAll(tokenRe)) {
    const start = m.index;
    const end = start + m[0].length;
    while (ignoredIdx < ignored.length && ignored[ignoredIdx][1] <= start) ignoredIdx++;
    if (ignored[ignoredIdx] && ignored[ignoredIdx][0] <= start) continue;

    const isClosing = Boolean(m[1]);
    const matchedCompound = compoundPatterns.find(({ pattern }) => pattern.test(m[0]));
    const rawName = matchedCompound ? matchedCompound.name : m[2];
    const name = rawName.toLowerCase();

    // Anything inside an excluded block (e.g. "<content>" mentioned inside <thinking>)
    // is opaque except same-name nesting.
    const top = stack[stack.length - 1];
    if (top && excludeTags.has(top.name) && name !== top.name) {
      continue;
    }

    if (!isClosing && (/\/\s*>$/.test(m[0]) || VOID_HTML_TAGS.has(name))) {
      continue;
    }

    if (!isClosing) {
      stack.push({ name, rawName, start, contentStart: end });
      continue;
    }

    // Search downwards on stack so stray unclosed HTML tags (e.g. <p>) never break outer <content>.
    let matchIdx = -1;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].name === name) {
        matchIdx = i;
        break;
      }
    }
    if (matchIdx === -1) continue;

    const opening = stack[matchIdx];
    // Discard any unclosed inner tags opened inside this parent so they never leak past it.
    stack.splice(matchIdx);
    blocks.push({
      name: opening.name,
      rawName: opening.rawName,
      start: opening.start,
      end,
      contentStart: opening.contentStart,
      contentEnd: start,
      closed: true,
    });
  }

  // Handle unclosed semantic/tracked tags at EOF (e.g. active streaming or max_tokens cutoff).
  for (const opening of stack) {
    if (IGNORED_DISCOVERY_TAGS.has(opening.name) && !trackedNames.has(opening.name)) {
      continue;
    }
    blocks.push({
      name: opening.name,
      rawName: opening.rawName,
      start: opening.start,
      end: text.length,
      contentStart: opening.contentStart,
      contentEnd: text.length,
      closed: false,
    });
  }

  blocks.sort((a, b) => a.start - b.start || b.end - a.end);
  return blocks;
}

export function cleanTextForCount(text, { stripMarkdown = true, streaming = false } = {}) {
  let out = String(text ?? '');
  if (!out) return '';

  if (streaming) {
    // Prevent half-streamed closing/opening tags like "</con" from flickering into the count.
    out = out.replace(/<[^>\n]{0,60}$/, '');
  }

  // Remove comments and embedded style/script payloads.
  out = out.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  out = out.replace(/<(style|script)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');

  // Turn <br> and closing block tags into newlines so adjacent words don't fuse.
  out = out.replace(/<br\s*\/?>/gi, '\n');
  out = out.replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|section|article)\s*>/gi, '\n');

  // Strip remaining XML/HTML tag shells.
  out = out.replace(/<\/?[\p{L}_][\p{L}\p{N}_.:-]*(?:\s+(?:[^<>"']|"[^"]*"|'[^']*')*)?\s*\/?>/gu, '');

  // Decode common HTML entities.
  out = out
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&');

  if (stripMarkdown) {
    // Strip code fence delimiters but keep code text.
    out = out.replace(/^[ \t]*(?:```|~~~)[^\n]*$/gm, '');
    // Images & links: keep readable alt/label text, drop URLs.
    out = out.replace(/!\[([^\]]*)\]\([^)\n]*\)/g, '$1');
    out = out.replace(/\[([^\]]+)\]\([^)\n]*\)/g, '$1');
    // Headings, blockquotes, horizontal rules, list bullets.
    out = out.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');
    out = out.replace(/^[ \t]*>[ \t]?/gm, '');
    out = out.replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, '');
    // Inline emphasis / strike / inline code markers.
    out = out.replace(/(\*\*|__|~~|`)/g, '');
    out = out.replace(/(?<!\\)\*([^*\n]+)\*/g, '$1');
    out = out.replace(/(?<![\p{L}\p{N}])_([^_\n]+)_(?![\p{L}\p{N}])/gu, '$1');
  }

  return out;
}

export function countCleanedText(cleaned, countMode = 'non_whitespace') {
  if (!cleaned) {
    return { count: 0, nonWhitespace: 0, lettersOnly: 0, cjkWord: 0 };
  }

  const nonWsStr = cleaned.replace(/[\s\u200B-\u200D\uFEFF]+/gu, '');
  const nonWhitespace = Array.from(nonWsStr).length;
  const lettersOnly = (cleaned.match(/[\p{L}\p{N}]/gu) ?? []).length;

  const cjkRe = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
  const cjkMatches = cleaned.match(cjkRe);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const withoutCjk = cjkCount ? cleaned.replace(cjkRe, ' ') : cleaned;
  const wordMatches = withoutCjk.match(/[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu);
  const cjkWord = cjkCount + (wordMatches ? wordMatches.length : 0);

  let count = nonWhitespace;
  if (countMode === 'letters_only') count = lettersOnly;
  else if (countMode === 'cjk_word') count = cjkWord;

  return { count, nonWhitespace, lettersOnly, cjkWord };
}

export function countText(text, options = {}) {
  const cleaned = cleanTextForCount(text, {
    stripMarkdown: options.stripMarkdown !== false,
    streaming: Boolean(options.streaming),
  });
  return countCleanedText(cleaned, options.countMode ?? 'non_whitespace');
}

/**
 * Analyze a single message (or draft text) and return:
 * - primary: the count & metadata to display directly beneath token count
 * - tags: breakdown of every detected semantic tag + native reasoning
 * - outside: text outside any discovered semantic tag blocks
 * - excludedFull: full message minus active exclude rules
 * - total: total words across all content (including thinking & all tags, excluding tag markup)
 * - rawChars: raw character count (including tags & reasoning)
 */
export function analyzeMessage(rawMes, {
  reasoning = '',
  isUser = false,
  streaming = false,
  settings: rawSettings = DEFAULT_SETTINGS,
} = {}) {
  const settings = normalizeSettings(rawSettings);
  const text = String(rawMes ?? '');
  const nativeReasoning = String(reasoning ?? '').trim();
  const countOpts = {
    countMode: settings.countMode,
    stripMarkdown: settings.stripMarkdown,
    streaming,
  };

  const targetList = parseTargetTags(settings.displayTargetRaw);
  const targetKeys = new Set(targetList.map(t => t.key));
  const { excludeTags, excludeLiterals } = parseExcludeRules(settings.excludeRules, settings.excludeEnabled);

  const trackedNames = new Set([...targetKeys, ...excludeTags]);
  const protectedSpans = findProtectedSpans(text);
  const literalSpans = findLiteralExcludeSpans(text, excludeLiterals, protectedSpans, streaming);
  const blocks = scanTagBlocks(text, trackedNames, excludeTags, protectedSpans, literalSpans);

  const excludeRangesFor = (skipTagSet = new Set()) => {
    const tagSpans = blocks
      .filter(b => excludeTags.has(b.name) && !skipTagSet.has(b.name))
      .map(b => [b.start, b.end]);
    return mergeRanges([...literalSpans, ...tagSpans]);
  };

  const allExcludeRanges = excludeRangesFor();
  const fullRange = text.length ? [[0, text.length]] : [];
  const excludedFullText = sliceRanges(text, subtractRanges(fullRange, allExcludeRanges));
  const excludedFullStats = countText(excludedFullText, countOpts);

  // Discover semantic tags in order of first appearance.
  const discoveredOrder = [];
  const blocksByTag = new Map();
  for (const b of blocks) {
    if (IGNORED_DISCOVERY_TAGS.has(b.name) && !trackedNames.has(b.name)) continue;
    if (!blocksByTag.has(b.name)) {
      blocksByTag.set(b.name, []);
      discoveredOrder.push(b.name);
    }
    blocksByTag.get(b.name).push(b);
  }

  const tagBreakdown = [];
  for (const tagName of discoveredOrder) {
    const tagBlocks = blocksByTag.get(tagName);
    const contentRanges = tagBlocks.map(b => [b.contentStart, b.contentEnd]);
    const otherExclude = excludeRangesFor(new Set([tagName]));
    const cleanRanges = subtractRanges(contentRanges, otherExclude);
    const rawInside = sliceRanges(text, mergeRanges(contentRanges));
    const cleanInside = sliceRanges(text, cleanRanges);
    const stats = countText(cleanInside, countOpts);
    const unclosed = tagBlocks.some(b => !b.closed);

    tagBreakdown.push({
      key: tagName,
      label: `<${tagName}>`,
      isTarget: targetKeys.has(tagName),
      isExcluded: excludeTags.has(tagName),
      isReasoning: false,
      unclosed,
      hadNestedExclusion: rawInside.length !== cleanInside.length,
      blockCount: tagBlocks.length,
      ...stats,
    });
  }

  // Native SillyTavern reasoning (chat[i].extra.reasoning) if present.
  let nativeReasoningStats = null;
  if (nativeReasoning) {
    nativeReasoningStats = countText(nativeReasoning, countOpts);
    tagBreakdown.push({
      key: 'reasoning',
      label: '原生思维链',
      isTarget: targetKeys.has('reasoning') || (
        [...targetKeys].some(k => REASONING_ALIASES.has(k)) &&
        !discoveredOrder.some(n => targetKeys.has(n))
      ),
      isExcluded: true,
      isReasoning: true,
      unclosed: streaming,
      hadNestedExclusion: false,
      blockCount: 1,
      ...nativeReasoningStats,
    });
  }

  // Text outside all discovered semantic tag blocks.
  const allSemanticOuterRanges = [];
  for (const tagName of discoveredOrder) {
    for (const b of blocksByTag.get(tagName)) {
      allSemanticOuterRanges.push([b.start, b.end]);
    }
  }
  const outsideRanges = subtractRanges(fullRange, allSemanticOuterRanges);
  const outsideText = sliceRanges(text, outsideRanges);
  const outsideStats = countText(outsideText, countOpts);

  // Grand total (all text in message + native reasoning, without tag shells).
  const grandTotalSource = nativeReasoning ? `${nativeReasoning}\n${text}` : text;
  const totalStats = countText(grandTotalSource, countOpts);
  const rawChars = Array.from(text).length + (nativeReasoning ? Array.from(nativeReasoning).length : 0);

  // Compute primary displayed count according to user settings.
  let primary;
  if (isUser && settings.userIgnoreTargets) {
    primary = {
      ...excludedFullStats,
      source: 'user_full',
      matched: true,
      label: '玩家全文',
      unclosed: false,
    };
  } else if (targetList.length === 0) {
    primary = {
      ...excludedFullStats,
      source: 'excluded_full',
      matched: true,
      label: settings.excludeEnabled ? '排除后全文' : '全文',
      unclosed: false,
    };
  } else {
    const matchedBlocks = blocks.filter(b => targetKeys.has(b.name));
    if (matchedBlocks.length > 0) {
      const contentRanges = matchedBlocks.map(b => [b.contentStart, b.contentEnd]);
      const excludeExceptTargets = excludeRangesFor(targetKeys);
      const cleanRanges = subtractRanges(contentRanges, excludeExceptTargets);
      const targetText = sliceRanges(text, cleanRanges);
      const stats = countText(targetText, countOpts);
      primary = {
        ...stats,
        source: 'target',
        matched: true,
        label: targetList.map(t => `<${t.label}>`).join(' + '),
        unclosed: matchedBlocks.some(b => !b.closed),
      };
    } else if (nativeReasoningStats && [...targetKeys].some(k => REASONING_ALIASES.has(k))) {
      primary = {
        ...nativeReasoningStats,
        source: 'reasoning',
        matched: true,
        label: '原生思维链',
        unclosed: streaming,
      };
    } else if (settings.missingTargetMode === 'zero') {
      primary = {
        count: 0,
        nonWhitespace: 0,
        lettersOnly: 0,
        cjkWord: 0,
        source: 'missing_zero',
        matched: false,
        label: `未检测到 ${targetList.map(t => `<${t.label}>`).join('/')}`,
        unclosed: false,
      };
    } else {
      primary = {
        ...excludedFullStats,
        source: 'fallback',
        matched: false,
        label: `回退正文（无 ${targetList.map(t => `<${t.label}>`).join('/')}）`,
        unclosed: false,
      };
    }
  }

  return {
    primary,
    tags: tagBreakdown,
    outside: outsideStats,
    excludedFull: excludedFullStats,
    total: totalStats,
    rawChars,
    targetList,
    countMode: settings.countMode,
  };
}

/**
 * Aggregate primary & total word counts across the entire chat array.
 */
export function summarizeChat(chat, rawSettings = DEFAULT_SETTINGS) {
  const settings = normalizeSettings(rawSettings);
  let totalPrimary = 0;
  let aiPrimary = 0;
  let userPrimary = 0;
  let totalAll = 0;
  let aiCount = 0;
  let userCount = 0;

  if (!Array.isArray(chat)) {
    return { totalPrimary, aiPrimary, userPrimary, totalAll, aiCount, userCount, messageCount: 0 };
  }

  for (const msg of chat) {
    if (!msg || typeof msg.mes !== 'string') continue;
    if (msg.is_system && !msg.is_user && !msg.mes.trim()) continue;
    const isUser = Boolean(msg.is_user);
    if (isUser && !settings.showUser) continue;
    if (!isUser && !settings.showAi) continue;

    const analysis = analyzeMessage(msg.mes, {
      reasoning: msg.extra?.reasoning ?? '',
      isUser,
      streaming: false,
      settings,
    });
    totalPrimary += analysis.primary.count;
    totalAll += analysis.total.count;
    if (isUser) {
      userPrimary += analysis.primary.count;
      userCount++;
    } else {
      aiPrimary += analysis.primary.count;
      aiCount++;
    }
  }

  return {
    totalPrimary,
    aiPrimary,
    userPrimary,
    totalAll,
    aiCount,
    userCount,
    messageCount: aiCount + userCount,
  };
}

export function formatCount(n) {
  const num = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  return num.toLocaleString('en-US');
}

export function formatCompactBadge(n) {
  const num = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  return `${num}字`;
}
