import {
  DEFAULT_CUSTOM_CSS,
  DEFAULT_EXCLUDE_RULES,
  SETTINGS_KEY,
  normalizeSettings,
} from './counter-engine.js';

const SIDE_OPTIONS_BY_ANCHOR = {
  token: [
    { value: 'bottom', label: '下方' },
    { value: 'top', label: '上方' },
    { value: 'left', label: '左侧' },
    { value: 'right', label: '右侧' },
  ],
  content: [
    { value: 'top_left', label: '左上-名字旁' },
    { value: 'top_right', label: '右上-按钮旁' },
    { value: 'bottom_left', label: '左下-正文尾' },
    { value: 'bottom_right', label: '右下-正文尾' },
  ],
};

export function loadSettings(getContext) {
  const ctx = getContext?.();
  const store = ctx?.extensionSettings;
  if (!store) return normalizeSettings();
  if (!store[SETTINGS_KEY] || typeof store[SETTINGS_KEY] !== 'object') {
    store[SETTINGS_KEY] = normalizeSettings();
  } else {
    store[SETTINGS_KEY] = normalizeSettings(store[SETTINGS_KEY]);
  }
  return store[SETTINGS_KEY];
}

export function persistSettings(getContext, next) {
  const normalized = normalizeSettings(next);
  const ctx = getContext?.();
  if (ctx?.extensionSettings) {
    ctx.extensionSettings[SETTINGS_KEY] = normalized;
    ctx.saveSettingsDebounced?.();
  }
  return normalized;
}

export function mountSettingsDrawer({ getSettings, onUpdate }) {
  const host = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
  if (!host) return null;
  const existing = document.getElementById('wc-extension-settings');
  if (existing) existing.remove();

  const container = document.createElement('div');
  container.id = 'wc-extension-settings';
  container.className = 'wc-extension-settings';
  container.innerHTML = `
    <div class="inline-drawer">
      <div class="inline-drawer-toggle inline-drawer-header">
        <b>字数统计</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
      <div class="inline-drawer-content">
        <div class="wc-settings-body">
          <label class="checkbox_label wc-check-row" for="wc-enabled">
            <input id="wc-enabled" type="checkbox">
            <span>启用字数统计</span>
          </label>

          <div class="wc-section">
            <div class="wc-section-title">显示与外观</div>
            <div class="wc-inline-checks">
              <label class="checkbox_label wc-check-row" for="wc-show-ai">
                <input id="wc-show-ai" type="checkbox">
                <span>AI 回复</span>
              </label>
              <label class="checkbox_label wc-check-row" for="wc-show-user">
                <input id="wc-show-user" type="checkbox">
                <span>玩家消息</span>
              </label>
              <label class="checkbox_label wc-check-row" for="wc-show-tps" title="在 AI 回复的 t 下方显示生成速率（每秒 Token 数）">
                <input id="wc-show-tps" type="checkbox">
                <span>TPS</span>
              </label>
            </div>
            <small class="wc-hint">TPS 流式时为实时速率，无生成记录则不显示。</small>

            <div class="wc-layout-bar">
              <div class="wc-layout-group wc-layout-pos">
                <span class="wc-inline-label">在</span>
                <select id="wc-position-anchor" class="text_pole wc-select" aria-label="参照">
                  <option value="token">token</option>
                  <option value="content">正文</option>
                </select>
                <select id="wc-position-side" class="text_pole wc-select" aria-label="位置"></select>
              </div>
              <div class="wc-layout-group wc-layout-scale">
                <label for="wc-badge-scale" class="wc-inline-label">字号</label>
                <div class="wc-scale-control text_pole">
                  <input id="wc-badge-scale" class="wc-scale-input" type="number" min="70" max="150" step="5" value="100" aria-label="外显字号百分比">
                  <span class="wc-scale-unit" aria-hidden="true">%</span>
                  <div class="wc-scale-steppers">
                    <button type="button" id="wc-scale-up" class="wc-step-btn" title="放大 5%" aria-label="放大字号">▲</button>
                    <button type="button" id="wc-scale-down" class="wc-step-btn" title="缩小 5%" aria-label="缩小字号">▼</button>
                  </div>
                </div>
              </div>
            </div>

            <div class="wc-css-block" id="wc-css-block">
              <div class="wc-css-head">
                <button type="button" id="wc-css-toggle-panel" class="wc-css-fold-btn" aria-expanded="false">
                  <span class="wc-css-arrow" aria-hidden="true">▸</span>
                  <span>自定义 CSS</span>
                </button>
                <label class="checkbox_label wc-check-row wc-css-enable-label" for="wc-custom-css-enabled">
                  <input id="wc-custom-css-enabled" type="checkbox">
                  <span>启用</span>
                </label>
              </div>
              <div id="wc-css-editor-wrap" class="wc-css-editor-wrap" hidden>
                <textarea id="wc-custom-css-input" class="text_pole wc-textarea" rows="8" spellcheck="false"></textarea>
                <div class="wc-css-actions">
                  <small class="wc-hint">可按注释直接修改，或整段发给 AI 帮你写美化。</small>
                  <button type="button" id="wc-reset-custom-css" class="menu_button wc-mini-btn" title="恢复为默认带注释样式模板">恢复默认</button>
                </div>
              </div>
            </div>
          </div>

          <div class="wc-section">
            <div class="wc-section-title">外显统计标签（自由填写）</div>
            <input id="wc-display-target" class="text_pole wc-input" type="text" placeholder="如 content 或 content, story；留空统计全文" autocomplete="off">
            <small class="wc-hint">支持单个或多个标签（逗号分隔），也支持 &lt;content&gt; 写法；留空则统计排除后的全文。</small>

            <label class="checkbox_label wc-check-row" for="wc-user-ignore-targets">
              <input id="wc-user-ignore-targets" type="checkbox">
              <span>玩家消息直接统计全文（不受主标签限制）</span>
            </label>

            <label class="checkbox_label wc-check-row" for="wc-missing-fallback">
              <input id="wc-missing-fallback" type="checkbox">
              <span>未检测到主标签时显示排除标签后的全文</span>
            </label>
          </div>

          <div class="wc-section">
            <div class="wc-section-title">统计口径</div>
            <div class="wc-field-row">
              <label for="wc-count-unit">字数计算方式</label>
              <select id="wc-count-unit" class="text_pole wc-select">
                <option value="char">按字符统计（中文字 + 英文字母）</option>
                <option value="word">按词数统计（中文按字 + 英文按词）</option>
              </select>
            </div>
            <label class="checkbox_label wc-check-row" for="wc-include-punctuation">
              <input id="wc-include-punctuation" type="checkbox">
              <span>计入标点符号</span>
            </label>
            <label class="checkbox_label wc-check-row" id="wc-include-spaces-row" for="wc-include-spaces">
              <input id="wc-include-spaces" type="checkbox">
              <span>计入空格（仅按字符统计生效）</span>
            </label>
            <label class="checkbox_label wc-check-row" for="wc-strip-md">
              <input id="wc-strip-md" type="checkbox">
              <span>去除 Markdown 格式符号（**、*、&gt; 等）</span>
            </label>
            <label class="checkbox_label wc-check-row" for="wc-ignore-html-comments">
              <input id="wc-ignore-html-comments" type="checkbox">
              <span>忽略 HTML 注释（&lt;!-- ... --&gt;）</span>
            </label>
            <label class="checkbox_label wc-check-row" for="wc-ignore-style-script">
              <input id="wc-ignore-style-script" type="checkbox">
              <span>忽略内嵌样式与脚本（&lt;style&gt; / &lt;script&gt;）</span>
            </label>
          </div>

          <div class="wc-section">
            <div class="wc-section-head">
              <label class="checkbox_label wc-check-row" for="wc-exclude-enabled">
                <input id="wc-exclude-enabled" type="checkbox">
                <span>内容排除</span>
              </label>
              <button type="button" id="wc-reset-exclude" class="menu_button wc-mini-btn" title="恢复默认排除规则">恢复默认</button>
            </div>
            <div id="wc-exclude-list" class="wc-exclude-list"></div>
            <button type="button" id="wc-add-exclude" class="menu_button wc-add-btn">
              <i class="fa-solid fa-plus" aria-hidden="true"></i>
              <span>添加排除规则</span>
            </button>
            <small class="wc-hint">支持标签对和自定义符号（如 『 → 』）。<br>排除的内容不计入外显字数与全聊累计，详情弹窗仍可查看各标签分布。</small>
          </div>

          <div class="wc-section">
            <div class="wc-section-title">实时与扩展显示</div>
            <label class="checkbox_label wc-check-row" for="wc-realtime-streaming">
              <input id="wc-realtime-streaming" type="checkbox">
              <span>流式输出时实时更新字数与速率</span>
            </label>
            <label class="checkbox_label wc-check-row" for="wc-realtime-editing">
              <input id="wc-realtime-editing" type="checkbox">
              <span>编辑楼层时实时更新字数</span>
            </label>
            <label class="checkbox_label wc-check-row" for="wc-show-input-counter">
              <input id="wc-show-input-counter" type="checkbox">
              <span>底部输入框显示字数</span>
            </label>
            <label class="checkbox_label wc-check-row" for="wc-show-chat-totals">
              <input id="wc-show-chat-totals" type="checkbox">
              <span>显示本聊天中全楼层累计字数</span>
            </label>
          </div>
        </div>
      </div>
    </div>
  `;

  host.append(container);

  const el = id => container.querySelector(`#${id}`);
  const excludeList = el('wc-exclude-list');

  const commit = patch => {
    const current = getSettings();
    onUpdate({ ...current, ...patch });
  };

  const renderExcludeRows = rules => {
    excludeList.innerHTML = '';
    if (!rules.length) {
      const empty = document.createElement('div');
      empty.className = 'wc-exclude-empty';
      empty.textContent = '暂无排除规则';
      excludeList.append(empty);
      return;
    }
    rules.forEach((rule, index) => {
      const row = document.createElement('div');
      row.className = 'wc-exclude-row';
      row.dataset.index = String(index);

      const startInput = document.createElement('input');
      startInput.type = 'text';
      startInput.className = 'text_pole wc-input';
      startInput.placeholder = '开始，如 <think>';
      startInput.value = rule.start ?? '';
      startInput.setAttribute('aria-label', '排除开始文本');

      const arrow = document.createElement('span');
      arrow.className = 'wc-exclude-arrow';
      arrow.textContent = '→';

      const endInput = document.createElement('input');
      endInput.type = 'text';
      endInput.className = 'text_pole wc-input';
      endInput.placeholder = '结束，如 </think>';
      endInput.value = rule.end ?? '';
      endInput.setAttribute('aria-label', '排除结束文本');

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'menu_button wc-icon-btn';
      removeBtn.title = '删除此规则';
      removeBtn.setAttribute('aria-label', '删除此规则');
      removeBtn.innerHTML = '<i class="fa-solid fa-trash-can" aria-hidden="true"></i>';

      const syncRow = () => {
        const nextRules = getSettings().excludeRules.map((r, i) =>
          i === index ? { start: startInput.value, end: endInput.value } : { ...r },
        );
        commit({ excludeRules: nextRules });
      };

      startInput.addEventListener('input', syncRow);
      endInput.addEventListener('input', syncRow);
      removeBtn.addEventListener('click', () => {
        const nextRules = getSettings().excludeRules.filter((_, i) => i !== index);
        commit({ excludeRules: nextRules });
        renderExcludeRows(getSettings().excludeRules);
      });

      row.append(startInput, arrow, endInput, removeBtn);
      excludeList.append(row);
    });
  };

  let cssEditorExpanded = Boolean(getSettings().customCssEnabled);
  let lastSideAnchor = '';

  const renderSideOptions = anchor => {
    const sideSelect = el('wc-position-side');
    const options = SIDE_OPTIONS_BY_ANCHOR[anchor] ?? SIDE_OPTIONS_BY_ANCHOR.token;
    if (lastSideAnchor !== anchor) {
      sideSelect.innerHTML = '';
      for (const opt of options) {
        const optionEl = document.createElement('option');
        optionEl.value = opt.value;
        optionEl.textContent = opt.label;
        sideSelect.append(optionEl);
      }
      lastSideAnchor = anchor;
    }
  };

  const syncCssFold = enabled => {
    el('wc-css-block').classList.toggle('is-open', cssEditorExpanded);
    el('wc-css-toggle-panel').setAttribute('aria-expanded', String(cssEditorExpanded));
    el('wc-css-editor-wrap').hidden = !cssEditorExpanded;
    el('wc-custom-css-input').classList.toggle('wc-dimmed', !enabled);
  };

  const syncDrawer = () => {
    const s = getSettings();
    el('wc-enabled').checked = s.enabled;
    el('wc-show-ai').checked = s.showAi;
    el('wc-show-user').checked = s.showUser;
    el('wc-show-tps').checked = s.showTps;
    el('wc-position-anchor').value = s.positionAnchor;
    renderSideOptions(s.positionAnchor);
    el('wc-position-side').value = s.positionSide;
    const scaleInput = el('wc-badge-scale');
    if (document.activeElement !== scaleInput) {
      scaleInput.value = String(s.badgeFontScale);
    }
    el('wc-custom-css-enabled').checked = s.customCssEnabled;
    const customCssInput = el('wc-custom-css-input');
    if (document.activeElement !== customCssInput) {
      customCssInput.value = s.customCss;
    }
    syncCssFold(s.customCssEnabled);

    const targetInput = el('wc-display-target');
    if (document.activeElement !== targetInput) {
      targetInput.value = s.displayTargetRaw;
    }
    el('wc-user-ignore-targets').checked = s.userIgnoreTargets;
    el('wc-missing-fallback').checked = s.missingTargetMode !== 'zero';
    el('wc-count-unit').value = s.countUnit;
    el('wc-include-punctuation').checked = s.includePunctuation;
    const isWordMode = s.countUnit === 'word';
    const spacesCheckbox = el('wc-include-spaces');
    spacesCheckbox.checked = s.includeSpaces;
    spacesCheckbox.disabled = isWordMode;
    el('wc-include-spaces-row').classList.toggle('wc-dimmed', isWordMode);
    el('wc-strip-md').checked = s.stripMarkdown;
    el('wc-ignore-html-comments').checked = s.ignoreHtmlComments;
    el('wc-ignore-style-script').checked = s.ignoreStyleScript;
    el('wc-exclude-enabled').checked = s.excludeEnabled;
    el('wc-realtime-streaming').checked = s.realtimeStreaming;
    el('wc-realtime-editing').checked = s.realtimeEditing;
    el('wc-show-input-counter').checked = s.showInputCounter;
    el('wc-show-chat-totals').checked = s.showChatTotalsInPopover;

    const editingExclude = excludeList.contains(document.activeElement);
    if (!editingExclude) {
      renderExcludeRows(s.excludeRules);
    }
    excludeList.classList.toggle('wc-dimmed', !s.excludeEnabled);
  };

  el('wc-enabled').addEventListener('change', e => commit({ enabled: e.target.checked }));
  el('wc-show-ai').addEventListener('change', e => commit({ showAi: e.target.checked }));
  el('wc-show-user').addEventListener('change', e => commit({ showUser: e.target.checked }));
  el('wc-show-tps').addEventListener('change', e => commit({ showTps: e.target.checked }));
  el('wc-position-anchor').addEventListener('change', e => {
    const nextAnchor = e.target.value === 'content' ? 'content' : 'token';
    commit({
      positionAnchor: nextAnchor,
      positionSide: nextAnchor === 'content' ? 'top_left' : 'bottom',
    });
  });
  el('wc-position-side').addEventListener('change', e => commit({ positionSide: e.target.value }));
  const scaleInputEl = el('wc-badge-scale');
  scaleInputEl.addEventListener('input', e => {
    const raw = e.target.value.trim();
    if (!raw) return;
    const val = Number(raw);
    if (Number.isFinite(val)) {
      commit({ badgeFontScale: val });
    }
  });
  scaleInputEl.addEventListener('blur', e => {
    const val = Number(e.target.value);
    const next = Number.isFinite(val) ? Math.min(150, Math.max(70, Math.round(val))) : 100;
    commit({ badgeFontScale: next });
    scaleInputEl.value = String(next);
  });
  const stepScale = delta => {
    const next = Math.min(150, Math.max(70, getSettings().badgeFontScale + delta));
    commit({ badgeFontScale: next });
    scaleInputEl.value = String(next);
  };
  el('wc-scale-up').addEventListener('click', () => stepScale(5));
  el('wc-scale-down').addEventListener('click', () => stepScale(-5));
  el('wc-css-toggle-panel').addEventListener('click', () => {
    cssEditorExpanded = !cssEditorExpanded;
    syncCssFold(getSettings().customCssEnabled);
  });
  el('wc-custom-css-enabled').addEventListener('change', e => {
    const checked = e.target.checked;
    if (checked) cssEditorExpanded = true;
    commit({ customCssEnabled: checked });
  });
  el('wc-custom-css-input').addEventListener('input', e => commit({ customCss: e.target.value }));
  el('wc-reset-custom-css').addEventListener('click', () => {
    commit({ customCss: DEFAULT_CUSTOM_CSS });
    el('wc-custom-css-input').value = DEFAULT_CUSTOM_CSS;
  });

  el('wc-display-target').addEventListener('input', e => commit({ displayTargetRaw: e.target.value }));
  el('wc-user-ignore-targets').addEventListener('change', e => commit({ userIgnoreTargets: e.target.checked }));
  el('wc-missing-fallback').addEventListener('change', e => commit({ missingTargetMode: e.target.checked ? 'fallback' : 'zero' }));
  el('wc-count-unit').addEventListener('change', e => commit({ countUnit: e.target.value }));
  el('wc-include-punctuation').addEventListener('change', e => commit({ includePunctuation: e.target.checked }));
  el('wc-include-spaces').addEventListener('change', e => commit({ includeSpaces: e.target.checked }));
  el('wc-strip-md').addEventListener('change', e => commit({ stripMarkdown: e.target.checked }));
  el('wc-ignore-html-comments').addEventListener('change', e => commit({ ignoreHtmlComments: e.target.checked }));
  el('wc-ignore-style-script').addEventListener('change', e => commit({ ignoreStyleScript: e.target.checked }));
  el('wc-exclude-enabled').addEventListener('change', e => {
    commit({ excludeEnabled: e.target.checked });
    excludeList.classList.toggle('wc-dimmed', !e.target.checked);
  });
  el('wc-realtime-streaming').addEventListener('change', e => commit({ realtimeStreaming: e.target.checked }));
  el('wc-realtime-editing').addEventListener('change', e => commit({ realtimeEditing: e.target.checked }));
  el('wc-show-input-counter').addEventListener('change', e => commit({ showInputCounter: e.target.checked }));
  el('wc-show-chat-totals').addEventListener('change', e => commit({ showChatTotalsInPopover: e.target.checked }));

  el('wc-add-exclude').addEventListener('click', () => {
    const nextRules = [...getSettings().excludeRules, { start: '', end: '' }];
    commit({ excludeRules: nextRules });
    renderExcludeRows(getSettings().excludeRules);
    const lastInput = excludeList.querySelector('.wc-exclude-row:last-child input');
    lastInput?.focus();
  });

  el('wc-reset-exclude').addEventListener('click', () => {
    commit({ excludeRules: DEFAULT_EXCLUDE_RULES.map(r => ({ ...r })) });
    renderExcludeRows(getSettings().excludeRules);
  });

  syncDrawer();
  return { container, syncDrawer };
}
