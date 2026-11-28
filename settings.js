import {
  DEFAULT_EXCLUDE_RULES,
  SETTINGS_KEY,
  normalizeSettings,
} from './counter-engine.js';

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
            <small class="wc-hint">TPS 显示在 AI 回复的 t 下方，流式时为实时速率；无生成耗时记录的消息（如开场白）不显示。</small>

            <div class="wc-field-row">
              <div class="wc-slider-head">
                <label for="wc-badge-scale">外显字号大小</label>
                <div class="wc-slider-actions">
                  <span id="wc-badge-scale-val" class="wc-slider-value">100%</span>
                  <button type="button" id="wc-reset-scale" class="menu_button wc-mini-btn" title="恢复默认字号（与原生 t / s 一致）">默认</button>
                </div>
              </div>
              <input id="wc-badge-scale" class="wc-range" type="range" min="70" max="150" step="5" value="100">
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

            <div class="wc-field-row">
              <label for="wc-missing-mode">AI 未检测到主标签时</label>
              <select id="wc-missing-mode" class="text_pole wc-select">
                <option value="fallback">自动回退（排除后全文）</option>
                <option value="zero">严格模式（显示 0c）</option>
              </select>
            </div>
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
          </div>

          <div class="wc-section">
            <div class="wc-section-head">
              <label class="checkbox_label wc-check-row" for="wc-exclude-enabled">
                <input id="wc-exclude-enabled" type="checkbox">
                <span>启用内容排除</span>
              </label>
              <button type="button" id="wc-reset-exclude" class="menu_button wc-mini-btn" title="恢复默认排除规则">恢复默认</button>
            </div>
            <div id="wc-exclude-list" class="wc-exclude-list"></div>
            <button type="button" id="wc-add-exclude" class="menu_button wc-add-btn">
              <i class="fa-solid fa-plus" aria-hidden="true"></i>
              <span>添加排除规则</span>
            </button>
            <small class="wc-hint">支持标签对（如 &lt;status&gt; → &lt;/status&gt;）或自定义符号（如 『 → 』）。</small>
          </div>

          <div class="wc-section">
            <div class="wc-section-title">实时与扩展显示</div>
            <label class="checkbox_label wc-check-row" for="wc-realtime-streaming">
              <input id="wc-realtime-streaming" type="checkbox">
              <span>AI 流式输出时实时更新字数与速率</span>
            </label>
            <label class="checkbox_label wc-check-row" for="wc-realtime-editing">
              <input id="wc-realtime-editing" type="checkbox">
              <span>编辑楼层时实时更新字数</span>
            </label>
            <label class="checkbox_label wc-check-row" for="wc-show-input-counter">
              <input id="wc-show-input-counter" type="checkbox">
              <span>底部输入框右下角显示字数</span>
            </label>
            <label class="checkbox_label wc-check-row" for="wc-show-chat-totals">
              <input id="wc-show-chat-totals" type="checkbox">
              <span>点击详情中显示整场聊天累计字数</span>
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

  const syncDrawer = () => {
    const s = getSettings();
    el('wc-enabled').checked = s.enabled;
    el('wc-show-ai').checked = s.showAi;
    el('wc-show-user').checked = s.showUser;
    el('wc-show-tps').checked = s.showTps;
    el('wc-badge-scale').value = String(s.badgeFontScale);
    el('wc-badge-scale-val').textContent = `${s.badgeFontScale}%`;
    const targetInput = el('wc-display-target');
    if (document.activeElement !== targetInput) {
      targetInput.value = s.displayTargetRaw;
    }
    el('wc-user-ignore-targets').checked = s.userIgnoreTargets;
    el('wc-missing-mode').value = s.missingTargetMode;
    el('wc-count-unit').value = s.countUnit;
    el('wc-include-punctuation').checked = s.includePunctuation;
    const isWordMode = s.countUnit === 'word';
    const spacesCheckbox = el('wc-include-spaces');
    spacesCheckbox.checked = s.includeSpaces;
    spacesCheckbox.disabled = isWordMode;
    el('wc-include-spaces-row').classList.toggle('wc-dimmed', isWordMode);
    el('wc-strip-md').checked = s.stripMarkdown;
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
  el('wc-badge-scale').addEventListener('input', e => {
    const scale = Number(e.target.value);
    el('wc-badge-scale-val').textContent = `${scale}%`;
    commit({ badgeFontScale: scale });
  });
  el('wc-reset-scale').addEventListener('click', () => commit({ badgeFontScale: 100 }));
  el('wc-display-target').addEventListener('input', e => commit({ displayTargetRaw: e.target.value }));
  el('wc-user-ignore-targets').addEventListener('change', e => commit({ userIgnoreTargets: e.target.checked }));
  el('wc-missing-mode').addEventListener('change', e => commit({ missingTargetMode: e.target.value }));
  el('wc-count-unit').addEventListener('change', e => commit({ countUnit: e.target.value }));
  el('wc-include-punctuation').addEventListener('change', e => commit({ includePunctuation: e.target.checked }));
  el('wc-include-spaces').addEventListener('change', e => commit({ includeSpaces: e.target.checked }));
  el('wc-strip-md').addEventListener('change', e => commit({ stripMarkdown: e.target.checked }));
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
