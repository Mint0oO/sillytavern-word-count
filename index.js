import {
  analyzeMessage,
  calculateAverageTps,
  calculateInstantTps,
  formatCompactBadge,
  formatCount,
  formatInputBadge,
  formatTpsBadge,
  summarizeChat,
  toTimestampMs,
} from './counter-engine.js';
import {
  loadSettings,
  mountSettingsDrawer,
  persistSettings,
} from './settings.js';
import { createPopover } from './popover.js';

const COUNTER_CLASS = 'wc-counter';
const TPS_CLASS = 'wc-tps';
const GROUP_CLASS = 'wc-group';
const INPUT_COUNTER_ID = 'wc-input-counter';
const CUSTOM_CSS_STYLE_ID = 'wc-custom-css-style';

function messageIdFromEl(el) {
  const mes = el?.closest?.('.mes');
  if (!mes) return -1;
  const id = Number(mes.getAttribute('mesid'));
  return Number.isInteger(id) && id >= 0 ? id : -1;
}

function init() {
  if (globalThis.__wcExtensionMounted) return;
  if (!globalThis.SillyTavern?.getContext) {
    setTimeout(init, 200);
    return;
  }
  globalThis.__wcExtensionMounted = true;

  const getContext = () => SillyTavern.getContext();
  let settings = loadSettings(getContext);
  let drawerApi = null;
  let chatEl = null;
  let chatObserver = null;
  let inputResizeObserver = null;
  let streamTimer = null;
  let latestStreamText = '';
  let isGenerating = false;
  const editTimers = new Map();
  const fallbackTokenCounts = new Map();
  const pendingTokenFetches = new Set();
  const tokenFetchQueue = [];
  let tokenQueueRunning = false;

  const liveTps = {
    mesId: -1,
    startMs: NaN,
    samples: [],
    currentTps: null,
    lastTokenCount: 0,
    lastTextLen: -1,
    inFlight: false,
    intervalId: null,
  };

  const getSettings = () => settings;
  const popover = createPopover({ getSettings });

  function applyAppearanceSettings() {
    const scale = (settings.badgeFontScale ?? 100) / 100;
    document.documentElement.style.setProperty('--wc-badge-scale', String(scale));

    const cssText = typeof settings.customCss === 'string' ? settings.customCss.trim() : '';
    const active = Boolean(settings.customCssEnabled && cssText);
    let styleEl = document.head.querySelector(`style#${CUSTOM_CSS_STYLE_ID}`);
    if (active) {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = CUSTOM_CSS_STYLE_ID;
        document.head.append(styleEl);
      }
      if (styleEl.textContent !== cssText) {
        styleEl.textContent = cssText;
      }
    } else if (styleEl) {
      styleEl.remove();
    }
  }

  function resetLiveTps() {
    if (liveTps.intervalId) {
      clearInterval(liveTps.intervalId);
      liveTps.intervalId = null;
    }
    liveTps.mesId = -1;
    liveTps.startMs = NaN;
    liveTps.samples = [];
    liveTps.currentTps = null;
    liveTps.lastTokenCount = 0;
    liveTps.lastTextLen = -1;
    liveTps.inFlight = false;
  }

  function getActiveStreamingMesId() {
    const ctx = getContext();
    const sp = ctx.streamingProcessor;
    if (sp && !sp.isFinished && !sp.isStopped && Number.isInteger(sp.messageId) && sp.messageId >= 0) {
      return sp.messageId;
    }
    if (isGenerating && sp && !sp.isFinished && !sp.isStopped && Array.isArray(ctx.chat) && ctx.chat.length > 0) {
      const lastIdx = ctx.chat.length - 1;
      if (!ctx.chat[lastIdx]?.is_user) return lastIdx;
    }
    return -1;
  }

  async function sampleLiveTps(mesId) {
    if (!settings.enabled || !settings.showTps || !settings.realtimeStreaming || !isGenerating) return;
    if (liveTps.inFlight || !Number.isInteger(mesId) || mesId < 0) return;

    const ctx = getContext();
    const message = ctx.chat?.[mesId];
    if (!message || message.is_user) return;
    const sp = ctx.streamingProcessor;

    if (liveTps.mesId !== mesId) {
      liveTps.mesId = mesId;
      liveTps.samples = [];
      liveTps.currentTps = null;
      liveTps.lastTokenCount = 0;
      liveTps.lastTextLen = -1;

      const createdMs = toTimestampMs(sp?.createdAt);
      const ttft = Number(sp?.timeToFirstToken);
      const startedMs = toTimestampMs(sp?.timeStarted ?? message.gen_started);
      liveTps.startMs = (Number.isFinite(createdMs) && Number.isFinite(ttft) && ttft > 0)
        ? createdMs + ttft
        : (Number.isFinite(startedMs) ? startedMs : Date.now());
    }

    const reasoning = sp?.reasoningHandler?.reasoning ?? message.extra?.reasoning ?? '';
    const rawMes = message.mes || latestStreamText || '';
    const fullText = `${reasoning}${rawMes}`;
    if (!fullText || fullText === '...') return;

    const now = Date.now();
    if (fullText.length === liveTps.lastTextLen) {
      if (liveTps.lastTokenCount > 0) {
        liveTps.samples.push({ t: now, tokens: liveTps.lastTokenCount });
        if (liveTps.samples.length > 24) {
          liveTps.samples = liveTps.samples.filter(s => now - s.t <= 6000);
        }
        liveTps.currentTps = calculateInstantTps(liveTps.samples, {
          nowMs: now,
          startMs: liveTps.startMs,
        });
        renderMessageById(mesId);
      }
      return;
    }

    if (typeof ctx.getTokenCountAsync !== 'function') return;

    liveTps.inFlight = true;
    try {
      const tokens = await ctx.getTokenCountAsync(fullText, 0);
      if (!isGenerating || liveTps.mesId !== mesId) return;
      if (Number.isFinite(tokens) && tokens > 0) {
        const sampledAt = Date.now();
        liveTps.lastTokenCount = tokens;
        liveTps.lastTextLen = fullText.length;
        liveTps.samples.push({ t: sampledAt, tokens });
        if (liveTps.samples.length > 24) {
          liveTps.samples = liveTps.samples.filter(s => sampledAt - s.t <= 6000);
        }
        liveTps.currentTps = calculateInstantTps(liveTps.samples, {
          nowMs: sampledAt,
          startMs: liveTps.startMs,
        });
        renderMessageById(mesId);
      }
    } catch {
      // Ignore transient tokenizer errors during streaming.
    } finally {
      liveTps.inFlight = false;
    }
  }

  function ensureLiveTpsPolling(mesId) {
    if (!settings.enabled || !settings.showTps || !settings.realtimeStreaming) return;
    if (mesId >= 0 && liveTps.samples.length === 0) {
      sampleLiveTps(mesId);
    }
    if (!liveTps.intervalId) {
      liveTps.intervalId = setInterval(() => {
        if (!isGenerating || !settings.enabled || !settings.showTps || !settings.realtimeStreaming) {
          resetLiveTps();
          return;
        }
        const activeId = getActiveStreamingMesId();
        if (activeId >= 0) sampleLiveTps(activeId);
      }, 900);
    }
  }

  function readLiveMessage(mesId, mesEl) {
    const ctx = getContext();
    const message = ctx.chat?.[mesId];
    if (!message || typeof message.mes !== 'string') return null;

    const isUser = Boolean(message.is_user);
    let rawMes = message.mes;
    let reasoning = message.extra?.reasoning ?? '';
    let isEditing = false;
    let streaming = false;

    if (settings.realtimeEditing && mesEl) {
      const editBox = mesEl.querySelector('.edit_textarea');
      if (editBox instanceof HTMLTextAreaElement) {
        rawMes = editBox.value;
        isEditing = true;
      }
      const reasoningEditBox = mesEl.querySelector('.reasoning_edit_textarea');
      if (reasoningEditBox instanceof HTMLTextAreaElement) {
        reasoning = reasoningEditBox.value;
        isEditing = true;
      }
    }

    if (!isEditing && settings.realtimeStreaming && getActiveStreamingMesId() === mesId) {
      streaming = true;
      const sp = ctx.streamingProcessor;
      if (sp?.reasoningHandler?.reasoning) {
        reasoning = sp.reasoningHandler.reasoning;
      }
      if (!rawMes && latestStreamText) {
        rawMes = latestStreamText;
      }
    }

    return {
      message,
      rawMes,
      reasoning,
      isUser,
      isLive: isEditing || streaming,
      streaming,
    };
  }

  function clearTokenFallbacks() {
    tokenFetchQueue.length = 0;
    pendingTokenFetches.clear();
    fallbackTokenCounts.clear();
  }

  async function drainTokenFetchQueue() {
    tokenQueueRunning = true;
    try {
      while (tokenFetchQueue.length > 0) {
        const item = tokenFetchQueue.shift();
        const ctx = getContext();
        if (!settings.enabled || !settings.showTps || typeof ctx.getTokenCountAsync !== 'function') {
          pendingTokenFetches.delete(item.key);
          continue;
        }
        const msg = ctx.chat?.[item.mesId];
        if (!msg || msg.is_user) {
          pendingTokenFetches.delete(item.key);
          continue;
        }
        const currentSig = `${(msg.mes ?? '').length}:${(msg.extra?.reasoning ?? '').length}`;
        if (currentSig !== item.sig) {
          pendingTokenFetches.delete(item.key);
          continue;
        }
        try {
          const tokens = await ctx.getTokenCountAsync(item.fullText, 0);
          if (Number.isFinite(tokens) && tokens > 0) {
            fallbackTokenCounts.set(item.mesId, { sig: item.sig, tokens });
            renderMessageById(item.mesId);
          }
        } catch {
          // Ignore transient tokenizer errors.
        } finally {
          pendingTokenFetches.delete(item.key);
        }
      }
    } finally {
      tokenQueueRunning = false;
    }
  }

  function enqueueTokenFallback(mesId, sig, fullText) {
    const cached = fallbackTokenCounts.get(mesId);
    if (cached && cached.sig === sig) return;
    const key = `${mesId}:${sig}`;
    if (pendingTokenFetches.has(key)) return;
    pendingTokenFetches.add(key);
    tokenFetchQueue.push({ mesId, sig, fullText, key });
    if (!tokenQueueRunning) {
      drainTokenFetchQueue();
    }
  }

  function resolveMessageTps(mesId, live, tokenEl) {
    if (!settings.showTps || live.isUser) return null;

    if (live.streaming && settings.realtimeStreaming && liveTps.mesId === mesId && Number.isFinite(liveTps.currentTps)) {
      return {
        tps: liveTps.currentTps,
        tokens: liveTps.lastTokenCount,
        seconds: null,
        isLive: true,
        ttftMs: NaN,
      };
    }

    const msg = live.message;
    const swipeInfo = Array.isArray(msg.swipe_info) ? msg.swipe_info[msg.swipe_id] : null;
    const genStarted = msg.gen_started ?? swipeInfo?.gen_started;
    const genFinished = msg.gen_finished ?? swipeInfo?.gen_finished;
    if (!genStarted || !genFinished) return null;

    let tokenCount = Number(msg.extra?.token_count);
    if (!Number.isFinite(tokenCount) || tokenCount <= 0) {
      tokenCount = Number(swipeInfo?.extra?.token_count);
    }
    if ((!Number.isFinite(tokenCount) || tokenCount <= 0) && tokenEl) {
      const domMatch = tokenEl.textContent?.trim().match(/^(\d+)\s*t$/i);
      if (domMatch) tokenCount = Number(domMatch[1]);
    }

    const sig = `${(msg.mes ?? '').length}:${(msg.extra?.reasoning ?? '').length}`;
    if (!Number.isFinite(tokenCount) || tokenCount <= 0) {
      const cached = fallbackTokenCounts.get(mesId);
      if (cached && cached.sig === sig) {
        tokenCount = cached.tokens;
      }
    }

    if (!Number.isFinite(tokenCount) || tokenCount <= 0) {
      if (!live.streaming) {
        const fullText = `${msg.extra?.reasoning ?? ''}${msg.mes ?? ''}`;
        if (fullText) enqueueTokenFallback(mesId, sig, fullText);
      }
      return null;
    }

    const avg = calculateAverageTps({
      tokenCount,
      genStarted,
      genFinished,
    });
    if (!avg) return null;
    const ttftMs = Number(msg.extra?.time_to_first_token ?? swipeInfo?.extra?.time_to_first_token);
    return { ...avg, isLive: false, ttftMs };
  }

  function buildPopoverPayload(mesId, mesEl, anchorEl) {
    const live = readLiveMessage(mesId, mesEl);
    if (!live || live.isUser) return null;
    const analysis = analyzeMessage(live.rawMes, {
      reasoning: live.reasoning,
      isUser: false,
      streaming: live.streaming,
      settings,
    });
    const ctx = getContext();
    const name = live.message.name || (ctx.name2 || 'AI');
    const chatSummary = settings.showChatTotalsInPopover ? summarizeChat(ctx.chat, settings) : null;
    return {
      key: `mes:${mesId}`,
      anchorEl,
      title: `#${mesId} · ${name}`,
      analysis,
      chatSummary,
      isLive: live.isLive,
    };
  }

  function refreshOpenPopover() {
    if (!popover.isOpen()) return;
    const key = popover.getKey();
    if (!settings.enabled) {
      popover.close();
      return;
    }
    if (typeof key === 'string' && key.startsWith('mes:')) {
      const mesId = Number(key.slice(4));
      const mesEl = chatEl?.querySelector(`.mes[mesid="${mesId}"]`);
      const badge = mesEl?.querySelector(`.${COUNTER_CLASS}`);
      if (!mesEl || !badge || badge.classList.contains('wc-static')) {
        popover.close();
        return;
      }
      const payload = buildPopoverPayload(mesId, mesEl, badge);
      if (payload) popover.update(payload);
      else popover.close();
    }
  }

  function isHorizontalContainer(el) {
    if (!(el instanceof Element)) return false;
    const cs = getComputedStyle(el);
    if (cs.display.includes('flex')) {
      return cs.flexDirection === 'row' || cs.flexDirection === 'row-reverse';
    }
    return cs.display === 'inline' || cs.display === 'inline-block';
  }

  function ensureGroup(existingGroup, className, nodes) {
    const group = existingGroup ?? document.createElement('div');
    if (group.className !== className) {
      group.className = className;
    }
    nodes.forEach(node => node.classList.remove('wc-token-inline'));
    const matchesOrder = group.children.length === nodes.length
      && nodes.every((node, i) => group.children[i] === node);
    if (!matchesOrder) {
      group.replaceChildren(...nodes);
    }
    return group;
  }

  function placeNodesBefore(refEl, nodes) {
    if (nodes.length === 2) {
      if (nodes[0].nextElementSibling !== nodes[1] || nodes[1].nextElementSibling !== refEl) {
        refEl.before(nodes[0], nodes[1]);
      }
    } else if (nodes.length === 1 && nodes[0].nextElementSibling !== refEl) {
      refEl.before(nodes[0]);
    }
  }

  function mountAtToken(mesEl, { tpsEl, badge, existingGroup, side }) {
    const avatarWrapper = mesEl.querySelector('.mesAvatarWrapper');
    const tokenEl = avatarWrapper?.querySelector('.tokenCounterDisplay')
      ?? mesEl.querySelector('.tokenCounterDisplay');
    const parentEl = tokenEl?.parentElement ?? avatarWrapper;
    if (!parentEl) return;

    const nodes = [tpsEl, badge].filter(Boolean);
    const horizontal = isHorizontalContainer(parentEl);

    if ((side === 'left' || side === 'right') && !horizontal) {
      const group = ensureGroup(existingGroup, `${GROUP_CLASS} wc-pos-token-side wc-pos-token-${side}`, nodes);
      if (group.parentElement !== parentEl || parentEl.lastElementChild !== group) {
        parentEl.append(group);
      }

      const alignRef = [
        tokenEl,
        parentEl.querySelector('.mes_timer'),
        parentEl.querySelector('.mesIDDisplay'),
        parentEl.querySelector('.avatar'),
      ].find(el => el instanceof HTMLElement && el.offsetHeight > 0);

      let topPx = 0;
      if (alignRef) {
        if (alignRef.offsetParent === parentEl) {
          topPx = alignRef.offsetTop;
        } else {
          const parentRect = parentEl.getBoundingClientRect();
          const refRect = alignRef.getBoundingClientRect();
          if (parentRect.height > 0) {
            topPx = Math.max(0, Math.round(refRect.top - parentRect.top));
          }
        }
      }
      const nextTop = `${topPx}px`;
      if (group.style.top !== nextTop) {
        group.style.top = nextTop;
      }
      return;
    }

    existingGroup?.remove();
    nodes.forEach(node => node.classList.toggle('wc-token-inline', horizontal));

    if (side === 'top' || (horizontal && side === 'left')) {
      const refEl = tokenEl
        ?? parentEl.querySelector('.mes_timer')
        ?? parentEl.querySelector('.mesIDDisplay');
      if (refEl) {
        placeNodesBefore(refEl, nodes);
      } else {
        for (const node of nodes) {
          if (node.parentElement !== parentEl) parentEl.append(node);
        }
      }
      return;
    }

    // Default 'bottom' (or 'right' when native token container is horizontal).
    if (tpsEl) {
      if (tokenEl) {
        if (tokenEl.nextElementSibling !== tpsEl) tokenEl.after(tpsEl);
      } else if (tpsEl.parentElement !== parentEl) {
        parentEl.append(tpsEl);
      }
    }
    const anchor = tpsEl ?? tokenEl;
    if (anchor) {
      if (anchor.nextElementSibling !== badge) anchor.after(badge);
    } else if (badge.parentElement !== parentEl) {
      parentEl.append(badge);
    }
  }

  function resolveContentMount(mesEl, side) {
    if (side === 'top_left') {
      const chName = mesEl.querySelector('.mes_block > .ch_name') ?? mesEl.querySelector('.ch_name');
      if (!chName) return null;
      const target = chName.querySelector('.alignItemsBaseline') ?? chName.querySelector('.flex1') ?? chName;
      return { target, insert: 'append' };
    }
    if (side === 'top_right') {
      const chName = mesEl.querySelector('.mes_block > .ch_name') ?? mesEl.querySelector('.ch_name');
      if (!chName) return null;
      const buttons = chName.querySelector('.mes_buttons');
      if (buttons && buttons.parentElement === chName) {
        return { target: buttons, insert: 'before' };
      }
      return { target: chName, insert: 'append' };
    }
    if (side === 'bottom_left' || side === 'bottom_right') {
      const block = mesEl.querySelector('.mes_block');
      if (!block) return null;
      const mesText = block.querySelector(':scope > .mes_text') ?? block.querySelector('.mes_text');
      if (mesText && mesText.parentElement === block) {
        return { target: mesText, insert: 'after' };
      }
      return { target: block, insert: 'append' };
    }
    return null;
  }

  function mountBadges(mesEl, { tpsEl, badge, existingGroup }) {
    if (settings.positionAnchor !== 'content') {
      mountAtToken(mesEl, { tpsEl, badge, existingGroup, side: settings.positionSide });
      return;
    }

    const mount = resolveContentMount(mesEl, settings.positionSide);
    if (!mount) {
      mountAtToken(mesEl, { tpsEl, badge, existingGroup, side: 'bottom' });
      return;
    }

    const nodes = [tpsEl, badge].filter(Boolean);
    const group = ensureGroup(existingGroup, `${GROUP_CLASS} wc-pos-content-${settings.positionSide}`, nodes);
    if (group.style.top) group.style.top = '';

    const { target, insert } = mount;
    if (insert === 'before') {
      if (target.previousElementSibling !== group) target.before(group);
    } else if (insert === 'after') {
      if (target.nextElementSibling !== group) target.after(group);
    } else if (group.parentElement !== target || target.lastElementChild !== group) {
      target.append(group);
    }
  }

  function renderMessageCounter(mesEl) {
    if (!(mesEl instanceof HTMLElement) || !mesEl.matches('.mes')) return;
    const existingCounter = mesEl.querySelector(`.${COUNTER_CLASS}`);
    const existingTps = mesEl.querySelector(`.${TPS_CLASS}`);
    const existingGroup = mesEl.querySelector(`.${GROUP_CLASS}`);

    const clearRendered = () => {
      existingCounter?.remove();
      existingTps?.remove();
      existingGroup?.remove();
    };

    if (!settings.enabled || mesEl.classList.contains('smallSysMes')) {
      clearRendered();
      return;
    }

    const mesId = messageIdFromEl(mesEl);
    if (mesId < 0) {
      clearRendered();
      return;
    }

    const live = readLiveMessage(mesId, mesEl);
    if (!live) {
      clearRendered();
      return;
    }

    if ((live.isUser && !settings.showUser) || (!live.isUser && !settings.showAi)) {
      clearRendered();
      return;
    }

    const tokenElForTps = mesEl.querySelector('.tokenCounterDisplay');

    // 1. Prepare optional TPS element.
    const tpsInfo = resolveMessageTps(mesId, live, tokenElForTps);
    let tpsEl = existingTps;
    if (tpsInfo) {
      if (!tpsEl) {
        tpsEl = document.createElement('div');
        tpsEl.className = TPS_CLASS;
      }

      const tpsText = formatTpsBadge(tpsInfo.tps);
      if (tpsEl.textContent !== tpsText) {
        tpsEl.textContent = tpsText;
      }
      tpsEl.classList.toggle('wc-live', tpsInfo.isLive);

      let tpsTooltip;
      if (tpsInfo.isLive) {
        tpsTooltip = `实时生成速率（瞬时）：${tpsInfo.tps.toFixed(1)} t/s`;
      } else {
        const ttftPart = Number.isFinite(tpsInfo.ttftMs) && tpsInfo.ttftMs > 0
          ? ` · 首字 ${(tpsInfo.ttftMs / 1000).toFixed(1)}s`
          : '';
        tpsTooltip = `平均生成速率：${tpsInfo.tps.toFixed(1)} t/s（${formatCount(tpsInfo.tokens)}t / ${tpsInfo.seconds.toFixed(1)}s${ttftPart}）`;
      }
      if (tpsEl.title !== tpsTooltip) {
        tpsEl.title = tpsTooltip;
      }
    } else if (tpsEl) {
      tpsEl.remove();
      tpsEl = null;
    }

    // 2. Prepare word count badge element.
    const analysis = analyzeMessage(live.rawMes, {
      reasoning: live.reasoning,
      isUser: live.isUser,
      streaming: live.streaming,
      settings,
    });

    let badge = existingCounter;
    if (!badge) {
      badge = document.createElement('div');
      badge.className = COUNTER_CLASS;
    }

    const text = formatCompactBadge(analysis.primary.count);
    if (badge.textContent !== text) {
      badge.textContent = text;
    }
    badge.classList.toggle('wc-live', live.isLive);
    badge.classList.toggle('wc-zero', analysis.primary.source === 'missing_zero');
    badge.classList.toggle('wc-static', live.isUser);

    if (live.isUser) {
      badge.removeAttribute('role');
      badge.removeAttribute('tabindex');
      badge.removeAttribute('aria-label');
      const userTooltip = `${analysis.primary.label}：${formatCount(analysis.primary.count)} 字`;
      if (badge.title !== userTooltip) badge.title = userTooltip;
    } else {
      badge.setAttribute('role', 'button');
      badge.tabIndex = 0;
      const aiTooltip = `${analysis.primary.label}：${formatCount(analysis.primary.count)} 字（总计 ${formatCount(analysis.total.count)} 字 · 点击查看明细）`;
      if (badge.title !== aiTooltip) {
        badge.title = aiTooltip;
        badge.setAttribute('aria-label', aiTooltip);
      }
    }

    // 3. Mount TPS & word count badge into selected position.
    mountBadges(mesEl, { tpsEl, badge, existingGroup });

    if (popover.isOpen() && popover.getKey() === `mes:${mesId}`) {
      if (live.isUser) {
        popover.close();
      } else {
        const payload = buildPopoverPayload(mesId, mesEl, badge);
        if (payload) popover.update(payload);
      }
    }
  }

  function renderAllMessages() {
    if (!chatEl) return;
    chatEl.querySelectorAll('.mes').forEach(renderMessageCounter);
  }

  function renderMessageById(mesId) {
    if (!chatEl || !Number.isInteger(mesId) || mesId < 0) return;
    const mesEl = chatEl.querySelector(`.mes[mesid="${mesId}"]`);
    if (mesEl) renderMessageCounter(mesEl);
  }

  // --- Bottom Input Composer Live Counter (bottom-right corner of #send_textarea, non-clickable, digits only) ---
  let composerWired = false;

  function positionInputCounter() {
    const badge = document.getElementById(INPUT_COUNTER_ID);
    const form = document.getElementById('nonQRFormItems');
    const textarea = document.getElementById('send_textarea');
    if (!badge || !form || !(textarea instanceof HTMLTextAreaElement)) return;

    const formRect = form.getBoundingClientRect();
    const taRect = textarea.getBoundingClientRect();
    if (!formRect.width || !taRect.width) return;

    const scrollbarWidth = Math.max(0, textarea.offsetWidth - textarea.clientWidth);
    const insetRight = Math.max(12, scrollbarWidth + 6);
    const right = Math.max(0, formRect.right - taRect.right) + insetRight;
    const bottom = Math.max(0, formRect.bottom - taRect.bottom) + 3;

    badge.style.right = `${Math.round(right)}px`;
    badge.style.bottom = `${Math.round(bottom)}px`;
  }

  function renderInputCounter() {
    const existing = document.getElementById(INPUT_COUNTER_ID);
    const form = document.getElementById('nonQRFormItems');
    const textarea = document.getElementById('send_textarea');
    if (!form || !(textarea instanceof HTMLTextAreaElement)) return;

    if (!settings.enabled || !settings.showInputCounter) {
      existing?.remove();
      return;
    }

    if (getComputedStyle(form).position === 'static') {
      form.style.position = 'relative';
    }

    let badge = existing;
    if (!badge) {
      badge = document.createElement('span');
      badge.id = INPUT_COUNTER_ID;
      badge.className = 'wc-input-counter';
      badge.setAttribute('aria-hidden', 'true');
      form.append(badge);
    }

    const analysis = analyzeMessage(textarea.value, {
      reasoning: '',
      isUser: true,
      streaming: false,
      settings,
    });
    const text = formatInputBadge(analysis.primary.count);
    if (badge.textContent !== text) {
      badge.textContent = text;
    }
    badge.classList.toggle('is-empty', analysis.primary.count === 0);
    positionInputCounter();

    if (!composerWired) {
      composerWired = true;
      const schedule = () => {
        renderInputCounter();
        requestAnimationFrame(positionInputCounter);
      };
      textarea.addEventListener('input', schedule);
      textarea.addEventListener('change', schedule);
      textarea.addEventListener('paste', () => setTimeout(schedule, 0));
      textarea.addEventListener('keyup', schedule);
      textarea.addEventListener('focus', schedule);

      const sendBtn = document.getElementById('send_but');
      sendBtn?.addEventListener('click', () => {
        setTimeout(schedule, 30);
        setTimeout(schedule, 180);
      });

      if (typeof ResizeObserver === 'function') {
        inputResizeObserver = new ResizeObserver(() => positionInputCounter());
        inputResizeObserver.observe(textarea);
        inputResizeObserver.observe(form);
      }
      window.addEventListener('resize', positionInputCounter, { passive: true });
    }
  }

  function updateSettings(next) {
    settings = persistSettings(getContext, next);
    applyAppearanceSettings();
    if (!settings.showTps || !settings.enabled || !settings.realtimeStreaming) {
      resetLiveTps();
    }
    drawerApi?.syncDrawer();
    renderAllMessages();
    renderInputCounter();
    refreshOpenPopover();
  }

  // --- Chat DOM Attachment & Interaction ---
  function activateBadge(badge) {
    if (badge.classList.contains('wc-static')) return;
    const mesEl = badge.closest('.mes');
    const mesId = messageIdFromEl(mesEl);
    if (mesId < 0) return;
    const key = `mes:${mesId}`;
    if (popover.isOpen() && popover.getKey() === key) {
      popover.close();
      return;
    }
    const payload = buildPopoverPayload(mesId, mesEl, badge);
    if (payload) popover.open(payload);
  }

  function scheduleEditRefresh(mesEl) {
    const mesId = messageIdFromEl(mesEl);
    if (mesId < 0) return;
    if (editTimers.has(mesId)) return;
    const timer = setTimeout(() => {
      editTimers.delete(mesId);
      renderMessageCounter(mesEl);
    }, 60);
    editTimers.set(mesId, timer);
  }

  function attachChat() {
    const nextChat = document.getElementById('chat');
    if (!nextChat) return false;
    chatEl = nextChat;

    chatEl.addEventListener('click', event => {
      const badge = event.target.closest?.(`.${COUNTER_CLASS}`);
      if (badge && chatEl.contains(badge) && !badge.classList.contains('wc-static')) {
        event.preventDefault();
        event.stopPropagation();
        activateBadge(badge);
        return;
      }
      const editAction = event.target.closest?.('.mes_edit_cancel, .mes_edit_done, .mes_reasoning_edit_cancel, .mes_reasoning_edit_done');
      if (editAction && chatEl.contains(editAction)) {
        const mesEl = editAction.closest('.mes');
        if (mesEl) {
          requestAnimationFrame(() => renderMessageCounter(mesEl));
          setTimeout(() => renderMessageCounter(mesEl), 80);
        }
      }
    });

    chatEl.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
      const badge = event.target.closest?.(`.${COUNTER_CLASS}`);
      if (!badge || !chatEl.contains(badge) || badge.classList.contains('wc-static')) return;
      event.preventDefault();
      event.stopPropagation();
      activateBadge(badge);
    });

    chatEl.addEventListener('input', event => {
      if (!settings.enabled || !settings.realtimeEditing) return;
      const target = event.target;
      if (!(target instanceof HTMLTextAreaElement)) return;
      if (!target.classList.contains('edit_textarea') && !target.classList.contains('reasoning_edit_textarea')) return;
      const mesEl = target.closest('.mes');
      if (mesEl) scheduleEditRefresh(mesEl);
    });

    chatObserver = new MutationObserver(records => {
      const toRefresh = new Set();
      for (const record of records) {
        if (record.target instanceof Element && record.target.closest(`.${GROUP_CLASS}, .${COUNTER_CLASS}, .${TPS_CLASS}`)) {
          continue;
        }
        if (record.type === 'attributes') {
          if (record.target instanceof HTMLElement && record.target.matches('.mes')) {
            toRefresh.add(record.target);
          }
          continue;
        }
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.classList.contains(GROUP_CLASS) || node.classList.contains(COUNTER_CLASS) || node.classList.contains(TPS_CLASS)) continue;
          if (node.matches('.mes')) toRefresh.add(node);
          node.querySelectorAll?.('.mes').forEach(m => toRefresh.add(m));
          if (node.classList.contains('edit_textarea') || node.classList.contains('reasoning_edit_textarea')) {
            const mes = node.closest('.mes');
            if (mes) toRefresh.add(mes);
          }
        }
        for (const node of record.removedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.classList.contains(GROUP_CLASS) || node.classList.contains(COUNTER_CLASS) || node.classList.contains(TPS_CLASS)) continue;
          if (node.classList.contains('edit_textarea') || node.classList.contains('reasoning_edit_textarea')) {
            const mes = record.target instanceof Element ? record.target.closest('.mes') : null;
            if (mes) toRefresh.add(mes);
          }
        }
      }
      if (toRefresh.size) {
        toRefresh.forEach(renderMessageCounter);
      }
    });

    chatObserver.observe(chatEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['mesid', 'is_user', 'is_system'],
    });

    renderAllMessages();
    return true;
  }

  // --- SillyTavern Event Hooks ---
  function bindEvents() {
    const ctx = getContext();
    const { eventSource, eventTypes } = ctx;
    if (!eventSource || !eventTypes) return;

    const on = (eventName, handler) => {
      if (eventName) eventSource.on(eventName, handler);
    };

    on(eventTypes.CHAT_CHANGED, () => {
      isGenerating = false;
      latestStreamText = '';
      resetLiveTps();
      clearTokenFallbacks();
      popover.close();
      renderAllMessages();
      renderInputCounter();
      setTimeout(() => {
        renderAllMessages();
        renderInputCounter();
      }, 120);
    });

    on(eventTypes.MORE_MESSAGES_LOADED, () => renderAllMessages());
    on(eventTypes.MESSAGE_DELETED, () => {
      clearTokenFallbacks();
      popover.close();
      setTimeout(renderAllMessages, 20);
    });

    const onSingleMes = mesId => {
      const id = Number(mesId);
      if (Number.isInteger(id) && id >= 0) renderMessageById(id);
      else renderAllMessages();
    };

    on(eventTypes.MESSAGE_EDITED, onSingleMes);
    on(eventTypes.MESSAGE_UPDATED, onSingleMes);
    on(eventTypes.MESSAGE_SWIPED, onSingleMes);
    on(eventTypes.USER_MESSAGE_RENDERED, mesId => {
      onSingleMes(mesId);
      renderInputCounter();
    });
    on(eventTypes.MESSAGE_SENT, mesId => {
      onSingleMes(mesId);
      renderInputCounter();
      setTimeout(renderInputCounter, 60);
    });
    on(eventTypes.IMPERSONATE_READY, () => renderInputCounter());

    on(eventTypes.GENERATION_STARTED, () => {
      isGenerating = true;
      latestStreamText = '';
      resetLiveTps();
    });

    on(eventTypes.STREAM_TOKEN_RECEIVED, text => {
      isGenerating = true;
      if (typeof text === 'string') latestStreamText = text;
      if (!settings.enabled || !settings.realtimeStreaming) return;
      const activeId = getActiveStreamingMesId();
      if (settings.showTps && activeId >= 0) {
        ensureLiveTpsPolling(activeId);
      }
      if (streamTimer) return;
      streamTimer = setTimeout(() => {
        streamTimer = null;
        const mesId = getActiveStreamingMesId();
        if (mesId >= 0) renderMessageById(mesId);
      }, 150);
    });

    const finishGeneration = (mesId, { allowTokenFallback = true } = {}) => {
      const ctxNow = getContext();
      const chatLen = ctxNow.chat?.length ?? 0;
      const parsedId = Number(mesId);
      const resolvedId = (Number.isInteger(parsedId) && parsedId >= 0 && parsedId < chatLen)
        ? parsedId
        : chatLen - 1;

      const sampledTokens = (liveTps.mesId === resolvedId && liveTps.lastTokenCount > 0)
        ? liveTps.lastTokenCount
        : 0;

      isGenerating = false;
      latestStreamText = '';
      resetLiveTps();
      if (streamTimer) {
        clearTimeout(streamTimer);
        streamTimer = null;
      }

      if (resolvedId >= 0) {
        const msg = ctxNow.chat?.[resolvedId];
        if (allowTokenFallback && msg && !msg.is_user && settings.showTps && !(Number(msg.extra?.token_count) > 0)) {
          const fullText = `${msg.extra?.reasoning ?? ''}${msg.mes ?? ''}`;
          const sig = `${(msg.mes ?? '').length}:${(msg.extra?.reasoning ?? '').length}`;
          if (sampledTokens > 0) {
            fallbackTokenCounts.set(resolvedId, { sig, tokens: sampledTokens });
          }
          if (fullText && typeof ctxNow.getTokenCountAsync === 'function' && msg.gen_started && msg.gen_finished) {
            ctxNow.getTokenCountAsync(fullText, 0).then(tokens => {
              if (Number.isFinite(tokens) && tokens > 0) {
                fallbackTokenCounts.set(resolvedId, { sig, tokens });
                renderMessageById(resolvedId);
              }
            }).catch(() => {});
          }
        }
        renderMessageById(resolvedId);
      }
      refreshOpenPopover();
    };

    on(eventTypes.MESSAGE_RECEIVED, mesId => finishGeneration(mesId, { allowTokenFallback: true }));
    on(eventTypes.CHARACTER_MESSAGE_RENDERED, mesId => finishGeneration(mesId, { allowTokenFallback: true }));
    on(eventTypes.GENERATION_ENDED, mesId => finishGeneration(mesId, { allowTokenFallback: false }));
    on(eventTypes.GENERATION_STOPPED, mesId => finishGeneration(mesId, { allowTokenFallback: true }));
  }

  // Mount appearance vars, drawer, chat observer, composer counter, and events.
  applyAppearanceSettings();

  const tryMountDrawer = () => {
    if (drawerApi) return true;
    drawerApi = mountSettingsDrawer({ getSettings, onUpdate: updateSettings });
    return Boolean(drawerApi);
  };

  tryMountDrawer();
  renderInputCounter();
  const chatReady = attachChat();
  bindEvents();

  if (!chatReady || !drawerApi || !document.getElementById('send_textarea')) {
    const bootObserver = new MutationObserver(() => {
      if (!drawerApi) tryMountDrawer();
      if (!chatEl) attachChat();
      renderInputCounter();
      if (drawerApi && chatEl && document.getElementById('send_textarea')) {
        bootObserver.disconnect();
      }
    });
    bootObserver.observe(document.body, { childList: true, subtree: true });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
