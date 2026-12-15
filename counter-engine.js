// Pure text parsing and word-counting engine (no DOM or SillyTavern runtime dependencies).

export const SETTINGS_KEY = 'sillytavern_word_count';

export const POSITION_ANCHORS = ['token', 'content'];
export const TOKEN_SIDES = ['bottom', 'top', 'left', 'right'];
export const CONTENT_SIDES = ['top_left', 'top_right', 'bottom_left', 'bottom_right'];

export const DEFAULT_CUSTOM_CSS = `/* 默认自适应样式模板（勾选上方“启用”后生效；继承酒馆主题字体与配色） */

/* 1. 消息旁的外显字数与 TPS 速率（默认跟随酒馆字体与文本色） */
.mes .wc-counter,
.mes .wc-tps {
  color: inherit;
  font-family: var(--mainFontFamily, inherit);
  font-size: calc(var(--mainFontSize) * 0.9 * var(--wc-badge-scale, 1));
  font-weight: 600;
  opacity: 0.7;
  background-color: transparent;
  padding: 1px 3px;
  border-radius: 4px;
  /* 微调位置时可取消下面这行注释，例如向右移 4px、向上移 2px */
  /* transform: translate(4px, -2px); */
}

/* 2. 流式输出或编辑中的高亮状态（跟随酒馆主题强调色） */
.mes .wc-counter.wc-live,
.mes .wc-tps.wc-live {
  opacity: 0.95;
  color: var(--SmartThemeQuoteColor, #6ea8fe);
}

/* 3. 点击字数弹出的详情卡片（跟随酒馆毛玻璃、边框、字体与字号） */
#wc-popover.wc-popover {
  width: min(244px, calc(100vw - 24px));
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--SmartThemeBorderColor, rgba(160, 160, 160, 0.35));
  background-color: var(--SmartThemeBlurTintColor, rgba(26, 28, 32, 0.96));
  color: var(--SmartThemeBodyColor, #e8e8e8);
  font-family: var(--mainFontFamily, inherit);
  font-size: clamp(12px, calc(var(--mainFontSize, 15px) * 0.88), 16px);
  backdrop-filter: blur(max(var(--SmartThemeBlurStrength, 12px), 12px));
  box-shadow: 0 10px 28px var(--SmartThemeShadowColor, rgba(0, 0, 0, 0.45));
}

/* 弹窗里当前外显项的圆点颜色（跟随主题强调色） */
#wc-popover .wc-row.is-primary .wc-dot {
  background: var(--SmartThemeQuoteColor, currentColor);
}

/* 4. 底部输入框右下角的字数角标 */
#wc-input-counter.wc-input-counter {
  color: var(--SmartThemeBodyColor, inherit);
  opacity: 0.62;
  font-size: clamp(10px, calc(var(--mainFontSize, 15px) * 0.72), 13px);
  right: 12px;
  bottom: 2px;
}`;

export const DEFAULT_EXCLUDE_RULES = [
  { start: '<think>', end: '</think>' },
  { start: '<thinking>', end: '</thinking>' },
];

export const DEFAULT_SETTINGS = {
  enabled: true,
  showAi: true,
  showUser: true,
  showTps: true,
  badgeFontScale: 100, // percentage relative to native 0.9 * --mainFontSize (70..150)
  positionAnchor: 'token', // 'token' | 'content'
  positionSide: 'bottom',  // token: 'bottom'|'top'|'left'|'right'; content: 'top_left'|'top_right'|'bottom_left'|'bottom_right'
  customCssEnabled: false,
  customCss: DEFAULT_CUSTOM_CSS,
  displayTargetRaw: 'content',
  userIgnoreTargets: true,
  missingTargetMode: 'fallback', // 'fallback' | 'zero'
  countUnit: 'char',             // 'char' | 'word'
  includePunctuation: true,
  includeSpaces: false,
  stripMarkdown: true,
  ignoreHtmlComments: true,
  ignoreStyleScript: true,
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

  const hasExplicitUnit = s.countUnit === 'char' || s.countUnit === 'word';
  let countUnit = DEFAULT_SETTINGS.countUnit;
  let includePunctuation = DEFAULT_SETTINGS.includePunctuation;
  let includeSpaces = DEFAULT_SETTINGS.includeSpaces;

  if (hasExplicitUnit) {
    countUnit = s.countUnit;
    includePunctuation = s.includePunctuation !== false;
    includeSpaces = Boolean(s.includeSpaces);
  } else if (s.countMode === 'letters_only') {
    countUnit = 'char';
    includePunctuation = false;
    includeSpaces = false;
  } else if (s.countMode === 'cjk_word') {
    countUnit = 'word';
    includePunctuation = false;
    includeSpaces = false;
  } else {
    countUnit = 'char';
    includePunctuation = s.includePunctuation !== undefined ? Boolean(s.includePunctuation) : true;
    includeSpaces = Boolean(s.includeSpaces);
  }

  const rawScale = Number(s.badgeFontScale);
  const badgeFontScale = Number.isFinite(rawScale)
    ? Math.min(150, Math.max(70, Math.round(rawScale)))
    : DEFAULT_SETTINGS.badgeFontScale;

  const positionAnchor = s.positionAnchor === 'content' ? 'content' : 'token';
  const positionSide = positionAnchor === 'content'
    ? (CONTENT_SIDES.includes(s.positionSide) ? s.positionSide : 'top_left')
    : (TOKEN_SIDES.includes(s.positionSide) ? s.positionSide : 'bottom');
  const customCssEnabled = Boolean(s.customCssEnabled);
  const customCss = (typeof s.customCss === 'string' && (s.customCss.length > 0 || customCssEnabled))
    ? s.customCss
    : DEFAULT_CUSTOM_CSS;

  return {
    enabled: s.enabled !== false,
    showAi: s.showAi !== false,
    showUser: s.showUser !== false,
    showTps: s.showTps !== false,
    badgeFontScale,
    positionAnchor,
    positionSide,
    customCssEnabled,
    customCss,
    displayTargetRaw: typeof s.displayTargetRaw === 'string' ? s.displayTargetRaw : DEFAULT_SETTINGS.displayTargetRaw,
    userIgnoreTargets: s.userIgnoreTargets !== false,
    missingTargetMode: s.missingTargetMode === 'zero' ? 'zero' : 'fallback',
    countUnit,
    includePunctuation,
    includeSpaces,
    stripMarkdown: s.stripMarkdown !== false,
    ignoreHtmlComments: s.ignoreHtmlComments !== false,
    ignoreStyleScript: s.ignoreStyleScript !== false,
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

export function cleanTextForCount(text, {
  stripMarkdown = true,
  streaming = false,
  ignoreHtmlComments = true,
  ignoreStyleScript = true,
} = {}) {
  let out = String(text ?? '');
  if (!out) return '';

  if (streaming) {
    // Prevent half-streamed closing/opening tags like "</con" from flickering into the count.
    out = out.replace(/<[^>\n]{0,60}$/, '');
  }

  // Remove or unwrap HTML comments, and optionally remove embedded style/script payloads.
  if (ignoreHtmlComments) {
    out = out.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  } else {
    out = out.replace(/<!--|-->/g, '');
  }
  if (ignoreStyleScript) {
    out = out.replace(/<(style|script)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  }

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

const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const WORD_RE = /[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu;

function resolveCountOptions(optionsOrMode) {
  if (typeof optionsOrMode === 'string') {
    if (optionsOrMode === 'letters_only') {
      return { countUnit: 'char', includePunctuation: false, includeSpaces: false };
    }
    if (optionsOrMode === 'cjk_word') {
      return { countUnit: 'word', includePunctuation: false, includeSpaces: false };
    }
    return { countUnit: 'char', includePunctuation: true, includeSpaces: false };
  }
  const o = optionsOrMode && typeof optionsOrMode === 'object' ? optionsOrMode : {};
  if (o.countUnit !== 'char' && o.countUnit !== 'word' && typeof o.countMode === 'string') {
    return resolveCountOptions(o.countMode);
  }
  return {
    countUnit: o.countUnit === 'word' ? 'word' : 'char',
    includePunctuation: o.includePunctuation !== false,
    includeSpaces: Boolean(o.includeSpaces),
  };
}

export function countCleanedText(cleaned, options = {}) {
  if (!cleaned) {
    return { count: 0 };
  }

  const { countUnit, includePunctuation, includeSpaces } = resolveCountOptions(options);

  if (countUnit === 'word') {
    const cjkMatches = cleaned.match(CJK_RE);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    const withoutCjk = cjkCount ? cleaned.replace(CJK_RE, ' ') : cleaned;
    const wordMatches = withoutCjk.match(WORD_RE);
    const wordCount = wordMatches ? wordMatches.length : 0;
    let punctCount = 0;
    if (includePunctuation) {
      const withoutWords = withoutCjk.replace(WORD_RE, '');
      const punctOnly = withoutWords.replace(/[\s\u200B-\u200D\uFEFF]+/gu, '');
      punctCount = Array.from(punctOnly).length;
    }
    return { count: cjkCount + wordCount + punctCount };
  }

  if (includePunctuation) {
    const stripped = includeSpaces
      ? cleaned.replace(/[\r\n\v\f\u200B-\u200D\uFEFF]+/gu, '')
      : cleaned.replace(/[\s\u200B-\u200D\uFEFF]+/gu, '');
    return { count: Array.from(stripped).length };
  }

  const pattern = includeSpaces ? /[\p{L}\p{N}\p{Zs}\t]/gu : /[\p{L}\p{N}]/gu;
  return { count: (cleaned.match(pattern) ?? []).length };
}

export function countText(text, options = {}) {
  const cleaned = cleanTextForCount(text, {
    stripMarkdown: options.stripMarkdown !== false,
    streaming: Boolean(options.streaming),
    ignoreHtmlComments: options.ignoreHtmlComments !== false,
    ignoreStyleScript: options.ignoreStyleScript !== false,
  });
  return countCleanedText(cleaned, options);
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
    countUnit: settings.countUnit,
    includePunctuation: settings.includePunctuation,
    includeSpaces: settings.includeSpaces,
    stripMarkdown: settings.stripMarkdown,
    ignoreHtmlComments: settings.ignoreHtmlComments,
    ignoreStyleScript: settings.ignoreStyleScript,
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
    countUnit: settings.countUnit,
    includePunctuation: settings.includePunctuation,
    includeSpaces: settings.includeSpaces,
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

export function toTimestampMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value);
    if (Number.isFinite(asNum)) return asNum;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
}

/**
 * Compute average generation TPS (total tokens / total seconds) for a completed message.
 */
export function calculateAverageTps({ tokenCount, genStarted, genFinished } = {}) {
  const tokens = Number(tokenCount);
  const startMs = toTimestampMs(genStarted);
  const endMs = toTimestampMs(genFinished);
  if (!Number.isFinite(tokens) || tokens <= 0 || !Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return null;
  }
  const seconds = (endMs - startMs) / 1000;
  if (!Number.isFinite(seconds) || seconds < 0.05) return null;
  return {
    tps: tokens / seconds,
    tokens,
    seconds,
  };
}

/**
 * Compute instantaneous streaming TPS over a sliding window of `{ t, tokens }` samples.
 */
export function calculateInstantTps(samples, { nowMs, startMs, windowMs = 2500 } = {}) {
  if (!Array.isArray(samples) || samples.length === 0) return null;
  const latest = samples[samples.length - 1];
  if (!latest || !Number.isFinite(latest.t) || !Number.isFinite(latest.tokens) || latest.tokens <= 0) {
    return null;
  }

  if (Number.isFinite(nowMs) && nowMs - latest.t > windowMs) {
    return 0;
  }

  const cutoff = latest.t - windowMs;
  let anchor = latest;
  for (let i = samples.length - 2; i >= 0; i--) {
    const candidate = samples[i];
    if (!candidate || !Number.isFinite(candidate.t) || !Number.isFinite(candidate.tokens)) continue;
    anchor = candidate;
    if (candidate.t <= cutoff) break;
  }

  const dt = (latest.t - anchor.t) / 1000;
  if (dt >= 0.4) {
    return Math.max(0, latest.tokens - anchor.tokens) / dt;
  }

  if (Number.isFinite(startMs)) {
    const elapsed = (latest.t - startMs) / 1000;
    if (elapsed >= 0.2) {
      return latest.tokens / elapsed;
    }
  }

  return null;
}

export function formatCount(n) {
  const num = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  return num.toLocaleString('en-US');
}

export function formatCompactBadge(n) {
  const num = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  return `${num}c`;
}

export function formatInputBadge(n) {
  const num = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  return String(num);
}

export function formatTpsBadge(tps) {
  if (!Number.isFinite(tps) || tps < 0) return '';
  const value = tps >= 100 ? String(Math.round(tps)) : tps.toFixed(1);
  return `${value}t/s`;
}
