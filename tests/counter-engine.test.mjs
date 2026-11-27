import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  analyzeMessage,
  countText,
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

test('all 3 count modes and markdown stripping work accurately', () => {
  const sample = '**你好**，Hello world! [点击](https://example.com) 123';
  const a = countText(sample, { countMode: 'non_whitespace', stripMarkdown: true });
  const b = countText(sample, { countMode: 'letters_only', stripMarkdown: true });
  const c = countText(sample, { countMode: 'cjk_word', stripMarkdown: true });

  // Cleaned: '你好，Hello world! 点击 123'
  // nonWhitespace: 你好，Helloworld!点击123 -> 2+1+5+5+1+2+3 = 19
  assert.equal(a.count, 19);
  // lettersOnly: 你好Helloworld点击123 -> 2+5+5+2+3 = 17
  assert.equal(b.count, 17);
  // cjkWord: 你(1) 好(1) Hello(1) world(1) 点(1) 击(1) 123(1) = 7
  assert.equal(c.count, 7);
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
