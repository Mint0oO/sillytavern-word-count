import {
  analyzeMessage,
  formatCompactBadge,
  formatCount,
  summarizeChat,
} from './counter-engine.js';
import {
  loadSettings,
  mountSettingsDrawer,
  persistSettings,
} from './settings.js';
import { createPopover } from './popover.js';

const COUNTER_CLASS = 'wc-counter';
const INPUT_COUNTER_ID = 'wc-input-counter';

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
  let streamTimer = null;
  let latestStreamText = '';
  let isGenerating = false;
  const editTimers = new Map();

  const getSettings = () => settings;

  const popover = createPopover({ getSettings });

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

  function buildPopoverPayload(mesId, mesEl, anchorEl) {
    const live = readLiveMessage(mesId, mesEl);
    if (!live) return null;
    const analysis = analyzeMessage(live.rawMes, {
      reasoning: live.reasoning,
      isUser: live.isUser,
      streaming: live.streaming,
      settings,
    });
    const ctx = getContext();
    const name = live.message.name || (live.isUser ? (ctx.name1 || '我') : (ctx.name2 || 'AI'));
    const chatSummary = settings.showChatTotalsInPopover ? summarizeChat(ctx.chat, settings) : null;
    return {
      key: `mes:${mesId}`,
      anchorEl,
      title: `#${mesId} · ${name}`,
      analysis,
      chatSummary,
      isLive: live.isLive,
      isDraft: false,
    };
  }

  function buildDraftPopoverPayload(anchorEl) {
    const textarea = document.getElementById('send_textarea');
    const draft = textarea instanceof HTMLTextAreaElement ? textarea.value : '';
    const analysis = analyzeMessage(draft, {
      reasoning: '',
      isUser: true,
      streaming: false,
      settings,
    });
    const ctx = getContext();
    const chatSummary = settings.showChatTotalsInPopover ? summarizeChat(ctx.chat, settings) : null;
    return {
      key: 'draft',
      anchorEl,
      title: '当前输入框草稿',
      analysis,
      chatSummary,
      isLive: true,
      isDraft: true,
    };
  }

  function refreshOpenPopover() {
    if (!popover.isOpen()) return;
    const key = popover.getKey();
    if (!settings.enabled) {
      popover.close();
      return;
    }
    if (key === 'draft') {
      const el = document.getElementById(INPUT_COUNTER_ID);
      if (!el) { popover.close(); return; }
      popover.update(buildDraftPopoverPayload(el));
      return;
    }
    if (typeof key === 'string' && key.startsWith('mes:')) {
      const mesId = Number(key.slice(4));
      const mesEl = chatEl?.querySelector(`.mes[mesid="${mesId}"]`);
      const badge = mesEl?.querySelector(`.${COUNTER_CLASS}`);
      if (!mesEl || !badge) { popover.close(); return; }
      const payload = buildPopoverPayload(mesId, mesEl, badge);
      if (payload) popover.update(payload);
      else popover.close();
    }
  }

  function renderMessageCounter(mesEl) {
    if (!(mesEl instanceof HTMLElement) || !mesEl.matches('.mes')) return;
    const existing = mesEl.querySelector(`.${COUNTER_CLASS}`);

    if (!settings.enabled || mesEl.classList.contains('smallSysMes')) {
      existing?.remove();
      return;
    }

    const mesId = messageIdFromEl(mesEl);
    if (mesId < 0) {
      existing?.remove();
      return;
    }

    const live = readLiveMessage(mesId, mesEl);
    if (!live) {
      existing?.remove();
      return;
    }

    if ((live.isUser && !settings.showUser) || (!live.isUser && !settings.showAi)) {
      existing?.remove();
      return;
    }

    const avatarWrapper = mesEl.querySelector('.mesAvatarWrapper');
    if (!avatarWrapper) return;

    const analysis = analyzeMessage(live.rawMes, {
      reasoning: live.reasoning,
      isUser: live.isUser,
      streaming: live.streaming,
      settings,
    });

    let badge = existing;
    if (!badge) {
      badge = document.createElement('div');
      badge.className = COUNTER_CLASS;
      badge.setAttribute('role', 'button');
      badge.tabIndex = 0;
      const tokenEl = avatarWrapper.querySelector('.tokenCounterDisplay');
      if (tokenEl) tokenEl.after(badge);
      else avatarWrapper.append(badge);
    }

    const text = formatCompactBadge(analysis.primary.count);
    if (badge.textContent !== text) {
      badge.textContent = text;
    }
    badge.classList.toggle('wc-live', live.isLive);
    badge.classList.toggle('wc-zero', analysis.primary.source === 'missing_zero');

    const tooltip = `${analysis.primary.label}：${formatCount(analysis.primary.count)} 字（总计 ${formatCount(analysis.total.count)} 字 · 点击查看明细）`;
    if (badge.title !== tooltip) {
      badge.title = tooltip;
      badge.setAttribute('aria-label', tooltip);
    }

    if (popover.isOpen() && popover.getKey() === `mes:${mesId}`) {
      const payload = buildPopoverPayload(mesId, mesEl, badge);
      if (payload) popover.update(payload);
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

  // --- Bottom Input Composer Live Counter ---
  let composerWired = false;
  function renderInputCounter() {
    const existing = document.getElementById(INPUT_COUNTER_ID);
    const form = document.getElementById('nonQRFormItems');
    const textarea = document.getElementById('send_textarea');
    if (!form || !(textarea instanceof HTMLTextAreaElement)) return;

    if (!settings.enabled || !settings.showInputCounter) {
      existing?.remove();
      if (popover.isOpen() && popover.getKey() === 'draft') popover.close();
      return;
    }

    let badge = existing;
    if (!badge) {
      badge = document.createElement('span');
      badge.id = INPUT_COUNTER_ID;
      badge.className = 'wc-input-counter';
      badge.setAttribute('role', 'button');
      badge.tabIndex = 0;
      const rightForm = document.getElementById('rightSendForm');
      if (rightForm && rightForm.parentElement === form) {
        rightForm.before(badge);
      } else {
        textarea.after(badge);
      }
      badge.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        if (popover.isOpen() && popover.getKey() === 'draft') {
          popover.close();
        } else {
          popover.open(buildDraftPopoverPayload(badge));
        }
      });
      badge.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        badge.click();
      });
    }

    const analysis = analyzeMessage(textarea.value, {
      reasoning: '',
      isUser: true,
      streaming: false,
      settings,
    });
    const text = formatCompactBadge(analysis.primary.count);
    if (badge.textContent !== text) {
      badge.textContent = text;
    }
    badge.classList.toggle('is-empty', analysis.primary.count === 0);
    const tooltip = `当前输入：${formatCount(analysis.primary.count)} 字（点击查看统计）`;
    if (badge.title !== tooltip) {
      badge.title = tooltip;
      badge.setAttribute('aria-label', tooltip);
    }

    if (popover.isOpen() && popover.getKey() === 'draft') {
      popover.update(buildDraftPopoverPayload(badge));
    }

    if (!composerWired) {
      composerWired = true;
      const schedule = () => renderInputCounter();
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
    }
  }

  function updateSettings(next) {
    settings = persistSettings(getContext, next);
    drawerApi?.syncDrawer();
    renderAllMessages();
    renderInputCounter();
    refreshOpenPopover();
  }

  // --- Chat DOM Attachment & Interaction ---
  function activateBadge(badge) {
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
      if (badge && chatEl.contains(badge)) {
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
      if (!badge || !chatEl.contains(badge)) return;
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
        if (record.target instanceof Element && record.target.closest(`.${COUNTER_CLASS}`)) {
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
          if (node.classList.contains(COUNTER_CLASS)) continue;
          if (node.matches('.mes')) toRefresh.add(node);
          node.querySelectorAll?.('.mes').forEach(m => toRefresh.add(m));
          if (node.classList.contains('edit_textarea') || node.classList.contains('reasoning_edit_textarea')) {
            const mes = node.closest('.mes');
            if (mes) toRefresh.add(mes);
          }
        }
        for (const node of record.removedNodes) {
          if (!(node instanceof Element)) continue;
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
    });

    on(eventTypes.STREAM_TOKEN_RECEIVED, text => {
      isGenerating = true;
      if (typeof text === 'string') latestStreamText = text;
      if (!settings.enabled || !settings.realtimeStreaming) return;
      if (streamTimer) return;
      streamTimer = setTimeout(() => {
        streamTimer = null;
        const mesId = getActiveStreamingMesId();
        if (mesId >= 0) renderMessageById(mesId);
      }, 150);
    });

    const finishGeneration = mesId => {
      isGenerating = false;
      latestStreamText = '';
      if (streamTimer) {
        clearTimeout(streamTimer);
        streamTimer = null;
      }
      const id = Number(mesId);
      if (Number.isInteger(id) && id >= 0) {
        renderMessageById(id);
      } else {
        const lastId = (getContext().chat?.length ?? 0) - 1;
        if (lastId >= 0) renderMessageById(lastId);
      }
      refreshOpenPopover();
    };

    on(eventTypes.MESSAGE_RECEIVED, finishGeneration);
    on(eventTypes.CHARACTER_MESSAGE_RENDERED, finishGeneration);
    on(eventTypes.GENERATION_ENDED, finishGeneration);
    on(eventTypes.GENERATION_STOPPED, finishGeneration);
  }

  // Mount drawer, chat observer, composer counter, and events.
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
