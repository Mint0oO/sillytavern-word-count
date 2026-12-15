import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CUSTOM_CSS,
  DEFAULT_SETTINGS,
  analyzeMessage,
  calculateAverageTps,
  calculateInstantTps,
  countText,
  formatCompactBadge,
  formatInputBadge,
  formatTpsBadge,
  normalizeSettings,
  parseTargetTags,
  summarizeChat,
} from '../counter-engine.js';

test('default mode extracts <content> and ignores <thinking> (mode A non_whitespace)', () => {
  const mes = [
    '<thinking>先分析一下角色心理，这里提到<content>标签也不能干扰正文。</thinking>',
    '<content>',
    '小梅苑里静悄悄的。',
    '前庭的几株梅树还未见骨朵。',
    '</content>',
  ].join('\n');

  const res = analyzeMessage(mes, { settings: DEFAULT_SETTINGS });
  // '小梅苑里静悄悄的。' (9) + '前庭的几株梅树还未见骨朵。' (13) = 22
  assert.equal(res.primary.count, 22);
  assert.equal(res.primary.matched, true);
  assert.equal(res.primary.source, 'target');

  const thinkingTag = res.tags.find(t => t.key === 'thinking');
  const contentTag = res.tags.find(t => t.key === 'content');
  assert.ok(thinkingTag, 'should auto-discover <thinking>');
  assert.ok(contentTag, 'should auto-discover <content>');
  assert.equal(contentTag.count, 22);
  assert.ok(thinkingTag.count > 0);
  assert.ok(res.total.count > res.primary.count, 'total includes thinking + content');
});

test('custom literal exclusion inside <content> works (e.g. 『...』)', () => {
  const mes = `<content>
『 1754年10月20日 - 晴 』
小梅苑里静悄悄的。
</content>`;

  const withoutExclude = analyzeMessage(mes, { settings: DEFAULT_SETTINGS });
  assert.equal(withoutExclude.primary.count, 24);

  const withExclude = analyzeMessage(mes, {
    settings: {
      ...DEFAULT_SETTINGS,
      excludeRules: [
        ...DEFAULT_SETTINGS.excludeRules,
        { start: '『', end: '』' },
      ],
    },
  });
  assert.equal(withExclude.primary.count, 9);
  assert.equal(withExclude.tags.find(t => t.key === 'content').hadNestedExclusion, true);
});

test('nested excluded tag <status> inside <content> is deducted from <content> but still listed in breakdown', () => {
  const mes = `<content>他掀开软帘。<status>心情：平静</status>走了进去。</content>`;
  const res = analyzeMessage(mes, {
    settings: {
      ...DEFAULT_SETTINGS,
      excludeRules: [
        ...DEFAULT_SETTINGS.excludeRules,
        { start: '<status>', end: '</status>' },
      ],
    },
  });
  // '他掀开软帘。' (6) + '走了进去。' (5) = 11
  assert.equal(res.primary.count, 11);
  const statusTag = res.tags.find(t => t.key === 'status');
  assert.ok(statusTag);
  assert.equal(statusTag.count, 5); // '心情：平静'
});

test('user can freely switch primary display target to <thinking>, multiple tags, or empty (full text)', () => {
  const mes = `<thinking>思考六字。</thinking><content>正文四字</content><summary>摘要三</summary>`;

  const thinkingPrimary = analyzeMessage(mes, {
    settings: { ...DEFAULT_SETTINGS, displayTargetRaw: 'thinking' },
  });
  assert.equal(thinkingPrimary.primary.count, 5); // '思考六字。'
  assert.equal(thinkingPrimary.primary.matched, true);

  const multiPrimary = analyzeMessage(mes, {
    settings: { ...DEFAULT_SETTINGS, displayTargetRaw: 'content, <summary>' },
  });
  assert.equal(multiPrimary.primary.count, 7); // 4 + 3

  const fullPrimary = analyzeMessage(mes, {
    settings: { ...DEFAULT_SETTINGS, displayTargetRaw: '' },
  });
  assert.equal(fullPrimary.primary.count, 7); // thinking excluded, content + summary kept
});

test('native SillyTavern extra.reasoning is included in breakdown and total without breaking <content>', () => {
  const mes = `<content>陈再放下筷子。</content>`;
  const res = analyzeMessage(mes, {
    reasoning: '这里是原生推理内容。',
    settings: DEFAULT_SETTINGS,
  });
  assert.equal(res.primary.count, 7);
  const reasoningRow = res.tags.find(t => t.isReasoning);
  assert.ok(reasoningRow);
  assert.equal(reasoningRow.count, 10);
  assert.equal(res.total.count, 17);

  // Switching displayTargetRaw to thinking/reasoning works with native reasoning too
  const targetReasoning = analyzeMessage(mes, {
    reasoning: '这里是原生推理内容。',
    settings: { ...DEFAULT_SETTINGS, displayTargetRaw: 'thinking' },
  });
  assert.equal(targetReasoning.primary.count, 10);
});

test('streaming mode handles unclosed <thinking>, unclosed <content>, and partial trailing tags', () => {
  const step1 = '<thinking>正在思考中';
  const r1 = analyzeMessage(step1, { streaming: true, settings: DEFAULT_SETTINGS });
  assert.equal(r1.primary.count, 0, 'unclosed thinking must not leak into fallback body');

  const step2 = '<thinking>想好了</thinking><content>小梅苑里静悄';
  const r2 = analyzeMessage(step2, { streaming: true, settings: DEFAULT_SETTINGS });
  assert.equal(r2.primary.count, 6);
  assert.equal(r2.primary.unclosed, true);

  const step3 = '<thinking>想好了</thinking><content>小梅苑里静悄悄的。</con';
  const r3 = analyzeMessage(step3, { streaming: true, settings: DEFAULT_SETTINGS });
  assert.equal(r3.primary.count, 9, 'partial closing tag </con should not inflate count');
});

test('user message ignores target tag by default, and AI fallback vs strict zero mode works', () => {
  const userMes = '陈再瘪了一下嘴：“皇上高兴吗？”';
  const uRes = analyzeMessage(userMes, { isUser: true, settings: DEFAULT_SETTINGS });
  assert.equal(uRes.primary.count, 16);
  assert.equal(uRes.primary.source, 'user_full');

  const aiNoTag = '<thinking>想一想</thinking>直接说正文。';
  const fallbackRes = analyzeMessage(aiNoTag, {
    isUser: false,
    settings: { ...DEFAULT_SETTINGS, missingTargetMode: 'fallback' },
  });
  assert.equal(fallbackRes.primary.count, 6);
  assert.equal(fallbackRes.primary.source, 'fallback');

  const zeroRes = analyzeMessage(aiNoTag, {
    isUser: false,
    settings: { ...DEFAULT_SETTINGS, missingTargetMode: 'zero' },
  });
  assert.equal(zeroRes.primary.count, 0);
  assert.equal(zeroRes.primary.source, 'missing_zero');
});

test('countUnit + includePunctuation + includeSpaces combinations and legacy countMode compatibility work accurately', () => {
  const sample = '**你好**，Hello world! [点击](https://example.com) 123';
  // Cleaned: '你好，Hello world! 点击 123'
  const charPunctNoSpace = countText(sample, { countUnit: 'char', includePunctuation: true, includeSpaces: false, stripMarkdown: true });
  const charPunctSpace = countText(sample, { countUnit: 'char', includePunctuation: true, includeSpaces: true, stripMarkdown: true });
  const charNoPunctNoSpace = countText(sample, { countUnit: 'char', includePunctuation: false, includeSpaces: false, stripMarkdown: true });
  const charNoPunctSpace = countText(sample, { countUnit: 'char', includePunctuation: false, includeSpaces: true, stripMarkdown: true });
  const wordNoPunct = countText(sample, { countUnit: 'word', includePunctuation: false, includeSpaces: true, stripMarkdown: true });
  const wordWithPunct = countText(sample, { countUnit: 'word', includePunctuation: true, includeSpaces: true, stripMarkdown: true });

  // 你好，Helloworld!点击123 -> 2+1+5+5+1+2+3 = 19; spaces = 3 ('Hello world', '! 点击', '点击 123')
  assert.equal(charPunctNoSpace.count, 19);
  assert.equal(charPunctSpace.count, 22);
  // 你好Helloworld点击123 -> 17; + 3 spaces = 20
  assert.equal(charNoPunctNoSpace.count, 17);
  assert.equal(charNoPunctSpace.count, 20);
  // 你(1) 好(1) Hello(1) world(1) 点(1) 击(1) 123(1) = 7 (includeSpaces ignored in word mode)
  assert.equal(wordNoPunct.count, 7);
  // + '，'(1) + '!'(1) = 9
  assert.equal(wordWithPunct.count, 9);

  // Newlines are never counted as spaces in includeSpaces mode.
  assert.equal(countText('Hello world\n第二行', { countUnit: 'char', includePunctuation: true, includeSpaces: true }).count, 14);

  // Legacy settings migration preserves exact prior counts.
  const migratedLetters = normalizeSettings({ countMode: 'letters_only' });
  assert.equal(migratedLetters.countUnit, 'char');
  assert.equal(migratedLetters.includePunctuation, false);
  assert.equal(migratedLetters.includeSpaces, false);

  const migratedWord = normalizeSettings({ countMode: 'cjk_word' });
  assert.equal(migratedWord.countUnit, 'word');
  assert.equal(migratedWord.includePunctuation, false);
  assert.equal(migratedWord.includeSpaces, false);

  // Legacy string countMode still works on countText.
  assert.equal(countText(sample, { countMode: 'non_whitespace' }).count, 19);
  assert.equal(countText(sample, { countMode: 'letters_only' }).count, 17);
  assert.equal(countText(sample, { countMode: 'cjk_word' }).count, 7);
});

test('TPS calculations and badge formatters work cleanly', () => {
  const avg = calculateAverageTps({
    tokenCount: 3008,
    genStarted: '2026-11-28T10:00:00.000Z',
    genFinished: '2026-11-28T10:00:40.600Z',
  });
  assert.ok(avg);
  assert.ok(Math.abs(avg.tps - 3008 / 40.6) < 0.01);
  assert.equal(formatTpsBadge(avg.tps), '74.1t/s');
  assert.equal(formatTpsBadge(128.4), '128t/s');

  assert.equal(calculateAverageTps({ tokenCount: 0, genStarted: 1000, genFinished: 5000 }), null);
  assert.equal(calculateAverageTps({ tokenCount: 100, genStarted: 1000, genFinished: 1010 }), null);

  // Sliding-window instantaneous TPS
  const instant = calculateInstantTps([
    { t: 1000, tokens: 20 },
    { t: 2000, tokens: 80 },
    { t: 3000, tokens: 160 },
  ], { nowMs: 3100, startMs: 0, windowMs: 2500 });
  assert.ok(instant !== null && Math.abs(instant - 70) < 0.01);

  // Stalled stream decays to 0
  const stalled = calculateInstantTps([
    { t: 1000, tokens: 50 },
    { t: 3000, tokens: 50 },
  ], { nowMs: 3100, startMs: 0, windowMs: 2500 });
  assert.equal(stalled, 0);

  // Badge formatters
  assert.equal(formatCompactBadge(2682), '2682c');
  assert.equal(formatInputBadge(128), '128');
  assert.equal(formatInputBadge(0), '0');

  // Font scale clamping
  assert.equal(normalizeSettings({ badgeFontScale: 200 }).badgeFontScale, 150);
  assert.equal(normalizeSettings({ badgeFontScale: 20 }).badgeFontScale, 70);
  assert.equal(normalizeSettings({}).badgeFontScale, 100);
});

test('parseTargetTags handles angle brackets, Chinese commas, and spaces', () => {
  const parsed = parseTargetTags('<content>， maintext, Time-Space Module\n</content>');
  assert.deepEqual(parsed.map(x => x.key), ['content', 'maintext', 'time-space module']);
});

test('summarizeChat aggregates AI and user counts accurately', () => {
  const chat = [
    { is_user: false, mes: '<thinking>想</thinking><content>开场白。</content>' },
    { is_user: true, mes: '你好啊！' },
    { is_user: false, mes: '<content>请进。</content>', extra: { reasoning: '推理四字' } },
  ];
  const sum = summarizeChat(chat, DEFAULT_SETTINGS);
  assert.equal(sum.aiPrimary, 7);   // 4 + 3
  assert.equal(sum.userPrimary, 4); // 4
  assert.equal(sum.totalPrimary, 11);
  assert.equal(sum.totalAll, 16);   // 1 + 4 + 4 + 3 + 4
  assert.equal(sum.aiCount, 2);
  assert.equal(sum.userCount, 1);
  assert.equal(sum.messageCount, 3);
});

test('ignoreHtmlComments and ignoreStyleScript default to true and can be toggled off', () => {
  const mes = [
    '<content>',
    '<!-- 注释内容 -->',
    '<style>.a { color: red; }</style>',
    '<script>console.log(123)</script>',
    '正文六字在此。',
    '</content>',
  ].join('\n');

  // Default: comments and <style>/<script> are ignored.
  const defRes = analyzeMessage(mes, { settings: DEFAULT_SETTINGS });
  assert.equal(defRes.primary.count, 7); // '正文六字在此。'

  // Uncheck ignoreHtmlComments: comment inner text counts unless excluded by a literal rule.
  const withCommentRes = analyzeMessage(mes, {
    settings: { ...DEFAULT_SETTINGS, ignoreHtmlComments: false },
  });
  assert.ok(withCommentRes.primary.count > 7);

  // When ignoreHtmlComments is false, user can still exclude specific comment prefixes via excludeRules.
  const partialCommentExclude = analyzeMessage(
    '<content><!-- note: 草稿 --><!-- keep: 保留 -->正文。</content>',
    {
      settings: {
        ...DEFAULT_SETTINGS,
        ignoreHtmlComments: false,
        excludeRules: [{ start: '<!-- note:', end: '-->' }],
      },
    },
  );
  // 'keep: 保留' (7) + '正文。' (3) = 10
  assert.equal(partialCommentExclude.primary.count, 10);

  // Uncheck ignoreStyleScript: style/script inner text counts, and can still be excluded manually.
  const withStyleRes = analyzeMessage('<content><style>abc</style>正文。</content>', {
    settings: { ...DEFAULT_SETTINGS, ignoreStyleScript: false },
  });
  assert.equal(withStyleRes.primary.count, 6);

  const manualStyleExclude = analyzeMessage('<content><style>abc</style>正文。</content>', {
    settings: {
      ...DEFAULT_SETTINGS,
      ignoreStyleScript: false,
      excludeRules: [{ start: '<style>', end: '</style>' }],
    },
  });
  assert.equal(manualStyleExclude.primary.count, 3);
});

test('normalizeSettings validates positionAnchor, positionSide, customCss, and filter settings', () => {
  const def = normalizeSettings({});
  assert.equal(def.positionAnchor, 'token');
  assert.equal(def.positionSide, 'bottom');
  assert.equal(def.customCssEnabled, false);
  assert.equal(def.customCss, DEFAULT_CUSTOM_CSS);
  assert.equal(def.ignoreHtmlComments, true);
  assert.equal(def.ignoreStyleScript, true);

  // Empty customCss when disabled falls back to DEFAULT_CUSTOM_CSS template
  const emptyDisabled = normalizeSettings({ customCssEnabled: false, customCss: '' });
  assert.equal(emptyDisabled.customCss, DEFAULT_CUSTOM_CSS);

  // Empty customCss when enabled stays empty (user intentionally cleared it)
  const emptyEnabled = normalizeSettings({ customCssEnabled: true, customCss: '' });
  assert.equal(emptyEnabled.customCss, '');

  const customToken = normalizeSettings({
    positionAnchor: 'token',
    positionSide: 'right',
    customCssEnabled: true,
    customCss: '.wc-counter { color: red; }',
    ignoreHtmlComments: false,
    ignoreStyleScript: false,
  });
  assert.equal(customToken.positionAnchor, 'token');
  assert.equal(customToken.positionSide, 'right');
  assert.equal(customToken.customCssEnabled, true);
  assert.equal(customToken.customCss, '.wc-counter { color: red; }');
  assert.equal(customToken.ignoreHtmlComments, false);
  assert.equal(customToken.ignoreStyleScript, false);

  const customContent = normalizeSettings({
    positionAnchor: 'content',
    positionSide: 'bottom_right',
  });
  assert.equal(customContent.positionAnchor, 'content');
  assert.equal(customContent.positionSide, 'bottom_right');

  // Mismatched or invalid sides fall back cleanly per anchor
  const badTokenSide = normalizeSettings({ positionAnchor: 'token', positionSide: 'top_left' });
  assert.equal(badTokenSide.positionSide, 'bottom');

  const badContentSide = normalizeSettings({ positionAnchor: 'content', positionSide: 'bottom' });
  assert.equal(badContentSide.positionSide, 'top_left');

  const badAnchor = normalizeSettings({ positionAnchor: 'unknown', positionSide: 'left' });
  assert.equal(badAnchor.positionAnchor, 'token');
  assert.equal(badAnchor.positionSide, 'left');
});
