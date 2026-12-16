import { matchesClippedFingerprint, matchesFingerprint, normalizeText, tag, titleTag } from './privacy.mjs';

const COMPLETION_DEDUP_MS = 15_000;
const UNTITLED_CROSS_SOURCE_DEDUP_MS = 5_000;
const PERMISSION_DEDUP_MS = 8_000;
const QUESTION_DEDUP_MS = 15_000;
const RESOLVED_TOOL_TTL_MS = 20_000;
const IN_FLIGHT_TTL_MS = 30 * 60_000;
const MAX_SEEN_IDS = 2000;
const MAX_TITLE_CACHE = 500;

const INTERACTIVE_TOOLS = new Set(['ask_question']);
const ITEM_KINDS = new Set(['complete', 'permission', 'question', 'test']);
const NON_COMPLETION_STOP_REASONS = new Set(['USER_CANCELED', 'ERROR', 'MAX_TOKEN_BUDGET_EXCEEDED', 'ABORTED']);

// Older snapshots used literal IDs and even the toast title as object keys.
function snapshotKey(key) {
  if (key === '__test__') return key;
  if (key.startsWith('pending-permission:')) return tag('pending-permission', key);
  if (key.startsWith('title:')) {
    return /^title:[a-f0-9]{64}$/.test(key) ? key : titleTag(key.slice(6));
  }
  return tag('conv', key);
}

function matchesSavedTitle(digest, windowTitle) {
  if (!digest || !windowTitle) return false;
  const text = windowTitle.trim();
  if (titleTag(text) === digest) return true;
  for (const divider of text.matchAll(/ [-—] /g)) {
    if (titleTag(text.slice(0, divider.index)) === digest) return true;
  }
  return false;
}

export function matchesWindowTitle(conversationTitle, windowTitle) {
  if (typeof conversationTitle !== 'string' || typeof windowTitle !== 'string') {
    return false;
  }
  const title = conversationTitle.trim();
  const win = windowTitle.trim();
  if (!title || !win) {
    return false;
  }

  const titleLower = title.toLowerCase();
  const winLower = win.toLowerCase();

  if (winLower === titleLower) {
    return true;
  }
  if (winLower.startsWith(`${titleLower} - `) || winLower.startsWith(`${titleLower} — `)) {
    return true;
  }

  // Antigravity often truncates long titles with "..." or "…", e.g.
  // "Refactor Auth Flow - demo - An..." or "Implement Taskbar Notifi..."
  const stripped = winLower.replace(/(?:\.{3}|…)$/, '').trim();
  const firstSegment = stripped.split(' - ')[0].trim();

  if (firstSegment && firstSegment === titleLower) {
    return true;
  }

  if (winLower !== stripped) {
    if (stripped.length >= 6 && titleLower.startsWith(stripped)) {
      return true;
    }
    if (firstSegment.length >= 6 && titleLower.startsWith(firstSegment)) {
      return true;
    }
  }

  return false;
}

export function extractToolSummary(toolName, args) {
  if (!args || typeof args !== 'object') {
    return toolName || '';
  }

  const candidates = [
    args.CommandLine,
    args.commandLine,
    args.command,
    args.Path,
    args.path,
    args.file_path,
    args.url,
    args.Url,
    args.ServerName && args.ToolName ? `${args.ServerName}/${args.ToolName}` : undefined,
    args.ToolName,
    args.ServerName,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }

  return toolName || '';
}

export function isArtifactFeedbackRequest(toolName, args) {
  if ((toolName !== 'write_file' && toolName !== 'edit_file') || !args || typeof args !== 'object') {
    return false;
  }
  const meta = args.ArtifactMetadata || args.artifactMetadata;
  return Boolean(meta && (meta.RequestFeedback === true || meta.requestFeedback === true));
}

export function isSubagentEvent(event, summaryLookup) {
  if (!event || typeof event !== 'object') {
    return false;
  }
  if (
    typeof event.rootConversationId === 'string' &&
    event.rootConversationId.length > 0 &&
    typeof event.conversationId === 'string' &&
    event.conversationId.length > 0 &&
    event.rootConversationId !== event.conversationId
  ) {
    return true;
  }
  if (summaryLookup && event.conversationId) {
    const info = summaryLookup(event.conversationId);
    if (info && (info.parentConversationId || info.nestingDepth > 0)) {
      return true;
    }
  }
  return false;
}

export function getRootConversationId(event, summaryLookup) {
  if (typeof event?.rootConversationId === 'string' && event.rootConversationId.length > 0) {
    return event.rootConversationId;
  }
  if (summaryLookup && event?.conversationId) {
    const info = summaryLookup(event.conversationId);
    if (info?.parentConversationId) {
      return info.parentConversationId;
    }
  }
  return event?.conversationId || '';
}

export class ReminderState {
  constructor(options = {}) {
    this.config = options.config || {};
    this.lookupConversationById = options.lookupConversationById || (() => undefined);
    this.findConversationByTitle = options.findConversationByTitle || (() => undefined);
    this.onChange = options.onChange || (() => {});

    // Map<conversationKey, Map<itemId, UnreadItem>>
    this.unread = new Map();
    // Map<toolCallId, InFlightTool>
    this.inFlightTools = new Map();
    // Recently resolved tools (short TTL) to filter delayed permission toasts
    this.recentResolvedTools = [];
    // Cross-source completion/question dedup buffers
    this.recentStopCompletions = [];
    this.recentToastCompletions = [];
    this.recentHookQuestions = [];
    // Map<conversationId, string>
    this.titleCache = new Map();
    // Map<dedupeKey, timestampMs>
    this.recentDedup = new Map();
    // Set<string> bounded
    this.seenExactIds = new Set();

    this.windowState = {
      agyRunning: this.config.enabled !== false,
      focused: false,
      foregroundTitle: '',
      windowCount: 0,
    };
  }

  updateConfig(nextConfig) {
    this.config = nextConfig;
    if (nextConfig.enabled === false) {
      this.windowState = { agyRunning: false, focused: false, foregroundTitle: '', windowCount: 0 };
      this.inFlightTools.clear();
      this.recentResolvedTools = [];
      this.recentStopCompletions = [];
      this.recentToastCompletions = [];
      this.recentHookQuestions = [];
      for (const items of this.unread.values()) {
        for (const item of items.values()) {
          item.titleTag = titleTag(item.title) || item.titleTag;
          item.title = '';
        }
      }
      this.titleCache.clear();
      this.recentDedup.clear();
      this.seenExactIds.clear();
      this._notify('config-disabled');
    } else {
      this._notify('config-updated');
    }
  }

  get totalCount() {
    let total = 0;
    for (const items of this.unread.values()) {
      total += items.size;
    }
    return total;
  }

  get effectiveBadgeCount() {
    if (this.config.enabled === false) {
      return 0;
    }
    return this.totalCount;
  }

  get permissionCount() {
    let count = 0;
    for (const items of this.unread.values()) {
      for (const item of items.values()) {
        if (item.kind === 'permission' || item.kind === 'question') {
          count += 1;
        }
      }
    }
    return count;
  }

  cacheConversationTitle(conversationId, title) {
    if (conversationId && typeof title === 'string' && title.trim()) {
      if (this.titleCache.has(conversationId)) {
        this.titleCache.delete(conversationId);
      }
      this.titleCache.set(conversationId, title.trim());
      if (this.titleCache.size > MAX_TITLE_CACHE) {
        const oldest = this.titleCache.keys().next().value;
        this.titleCache.delete(oldest);
      }
    }
  }

  getConversationTitle(conversationId) {
    if (!conversationId || conversationId.startsWith('pending-permission:') || conversationId.startsWith('__')) {
      return '';
    }
    const info = this.lookupConversationById(conversationId);
    if (info?.title) {
      this.cacheConversationTitle(conversationId, info.title);
      return info.title;
    }
    return this.titleCache.get(conversationId) || '';
  }

  isConversationVisibleAndFocused(conversationId, fallbackTitle = '') {
    if (!this.windowState.focused) {
      return false;
    }
    if (this.config.clearMode === 'window-focus') {
      return true;
    }
    if (!this.windowState.foregroundTitle) {
      return false;
    }
    const title = this.getConversationTitle(conversationId) || fallbackTitle;
    if (!title) {
      return false;
    }
    return matchesWindowTitle(title, this.windowState.foregroundTitle);
  }

  handleWindowState(nextWindowState, now = Date.now()) {
    if (this.config.enabled === false) return false;
    const prevFocused = this.windowState.focused;
    const prevTitle = this.windowState.foregroundTitle;

    this.windowState = {
      agyRunning: Boolean(nextWindowState?.agyRunning),
      focused: Boolean(nextWindowState?.focused),
      foregroundTitle: typeof nextWindowState?.foregroundTitle === 'string'
        ? nextWindowState.foregroundTitle
        : '',
      windowCount: Number.isSafeInteger(nextWindowState?.windowCount) && nextWindowState.windowCount >= 0
        ? nextWindowState.windowCount
        : (Array.isArray(nextWindowState?.windows) ? nextWindowState.windows.length : 0),
    };

    if (!this.windowState.focused) {
      return false;
    }

    const focusChanged = !prevFocused || prevTitle !== this.windowState.foregroundTitle;
    if (!focusChanged && this.totalCount === 0) {
      return false;
    }

    if (this.config.clearMode === 'window-focus') {
      if (!prevFocused) {
        return this.clearAll();
      }
      let clearedReal = false;
      for (const key of [...this.unread.keys()]) {
        if (!key.startsWith('__test__')) {
          this.unread.delete(key);
          clearedReal = true;
        }
      }
      if (clearedReal) {
        this._notify('clear-focus');
      }
      return clearedReal;
    }

    // active-conversation mode: clear only conversations matching the currently visible window title
    let clearedAny = false;
    for (const [key, items] of [...this.unread.entries()]) {
      if (key.startsWith('__test__')) {
        continue;
      }

      if (key.startsWith('pending-permission:')) {
        // Uncorrelated permission toasts clear when user focuses Antigravity and stays on it
        // (or if no in-flight tools remain).
        if (!prevFocused && this.inFlightTools.size === 0) {
          this.unread.delete(key);
          clearedAny = true;
        }
        continue;
      }

      const itemTitle = this._getFirstTitle(items);
      const title = this.getConversationTitle(key) || itemTitle;
      const savedTitle = items.values().next().value?.titleTag;
      if (title ? matchesWindowTitle(title, this.windowState.foregroundTitle)
                : matchesSavedTitle(savedTitle, this.windowState.foregroundTitle)) {
        this.unread.delete(key);
        clearedAny = true;
      }
    }

    if (clearedAny) {
      this._notify('clear-visible');
    }
    return clearedAny;
  }

  handleHookEvent(event, now = Date.now()) {
    if (this.config.enabled === false || !event || typeof event !== 'object') {
      return false;
    }
    this._pruneStale(now);

    const hookEventName = event.hookEventName || event.event;
    const subagent = isSubagentEvent(event, this.lookupConversationById);
    const rootId = getRootConversationId(event, this.lookupConversationById);

    if (rootId) {
      // Refresh title cache when available
      this.getConversationTitle(rootId);
    }

    switch (hookEventName) {
      case 'SessionStart':
      case 'UserPromptSubmit': {
        if (!subagent && rootId) {
          this._clearInFlightForConversation(rootId, now);
          this._clearCompletionDedupForConversation(rootId);
          return this.clearConversation(rootId);
        }
        return false;
      }

      case 'PreInvocation': {
        // invocationNum === 0 marks a fresh user turn in this conversation.
        if (!subagent && rootId && Number(event.invocationNum) === 0) {
          this._clearInFlightForConversation(rootId, now);
          this._clearCompletionDedupForConversation(rootId);
          return this.clearConversation(rootId);
        }
        return false;
      }

      case 'PreToolUse': {
        const toolCall = event.toolCall || {};
        const toolCallId = toolCall.id || `${event.conversationId || 'unknown'}:${event.stepIdx ?? now}`;
        const toolName = toolCall.name || '';
        const args = toolCall.args || {};
        const summaryText = extractToolSummary(toolName, args);
        const isQuestion = toolCall.interactive === true || INTERACTIVE_TOOLS.has(toolName) || isArtifactFeedbackRequest(toolName, args);

        this.inFlightTools.set(toolCallId, {
          toolCallId,
          conversationId: event.conversationId || rootId,
          rootConversationId: rootId || event.conversationId || '',
          toolName,
          summaryText,
          match: toolCall.match,
          startedAt: now,
          isInteractiveQuestion: isQuestion,
          isSubagent: subagent,
        });

        if (isQuestion && this.config.countUserQuestion !== false) {
          if (this.config.ignoreSubagents !== false && subagent) {
            return false;
          }
          const targetId = rootId || event.conversationId;
          if (!targetId) {
            return false;
          }
          if (this.isConversationVisibleAndFocused(targetId)) {
            return false;
          }
          const added = this._addItem(
            targetId,
            `tool:${toolCallId}`,
            {
              kind: 'question',
              createdAt: now,
              title: this.getConversationTitle(targetId),
              toolCallId,
              toolName,
            }
          );
          if (added) {
            this.recentHookQuestions.push({ convId: targetId, toolCallId, ts: now });
          }
          return added;
        }
        return false;
      }

      case 'PostToolUse': {
        const toolCall = event.toolCall || {};
        const toolCallId = toolCall.id || '';
        const record = toolCallId ? this.inFlightTools.get(toolCallId) : undefined;
        if (toolCallId) {
          this.inFlightTools.delete(toolCallId);
        }
        if (record) {
          this._rememberResolvedTool(record, now);
        }
        const targetId = record?.rootConversationId || rootId || event.conversationId;
        return this._clearResolvedTool(targetId, toolCallId);
      }

      case 'Stop': {
        if (subagent) {
          if (event.conversationId) {
            this._clearInFlightByExactConversation(event.conversationId, now);
          }
          if (this.config.ignoreSubagents !== false) {
            return false;
          }
        } else if (rootId) {
          this._clearInFlightForConversation(rootId, now);
        }

        if (event.terminationReason === 'USER_CANCELED') {
          if (!subagent && rootId) {
            return this._clearPendingInteractiveForConversation(rootId);
          }
          return false;
        }
        if (NON_COMPLETION_STOP_REASONS.has(event.terminationReason) || event.fullyIdle === false) {
          return false;
        }
        if (this.config.countTaskComplete === false) {
          return false;
        }
        const targetId = rootId || event.conversationId;
        if (!targetId) {
          return false;
        }
        const convTitle = this.getConversationTitle(targetId);
        if (this.isConversationVisibleAndFocused(targetId, convTitle)) {
          return false;
        }

        const titleLower = convTitle.toLowerCase();
        const matchedToast = this._consumeRecentToastCompletion(targetId, titleLower, now);
        if (matchedToast) {
          return false;
        }

        const execPart = Number.isSafeInteger(Number(event.executionNum))
          ? `exec:${Number(event.executionNum)}`
          : `ts:${Math.floor(now / 1000)}`;
        const itemId = `complete:${targetId}:${execPart}`;
        const added = this._addItem(
          targetId,
          itemId,
          {
            kind: 'complete',
            createdAt: now,
            title: convTitle,
            terminationReason: event.terminationReason || '',
          }
        );
        if (added) {
          this.recentStopCompletions.push({ convId: targetId, titleLower, ts: now, matchedByToast: false });
        }
        return added;
      }

      default:
        return false;
    }
  }

  handleToastNotification(toast, now = Date.now()) {
    if (this.config.enabled === false || !toast || typeof toast !== 'object') {
      return false;
    }
    this._pruneStale(now);

    const exactKey = toast.id !== undefined ? `notif:${toast.id}` : '';
    if (exactKey) {
      if (this.seenExactIds.has(exactKey)) {
        return false;
      }
      this._rememberExactId(exactKey);
    }

    if (toast.kind === 'complete') {
      if (this.config.countTaskComplete === false) {
        return false;
      }
      const title = (toast.conversationTitle || '').trim();
      const matched = title ? this.findConversationByTitle(title) : undefined;
      const targetId = matched?.conversationId || (title ? titleTag(title) : `toast-complete:${toast.id ?? now}`);
      if (matched?.conversationId && title) {
        this.cacheConversationTitle(matched.conversationId, title);
      }
      if (this.isConversationVisibleAndFocused(targetId, title)) {
        return false;
      }
      const titleLower = title.toLowerCase();
      if (this._consumeRecentStopCompletion(matched?.conversationId || '', titleLower, now)) {
        return false;
      }
      const itemId = exactKey || `toast-complete:${now}`;
      const added = this._addItem(
        targetId,
        itemId,
        {
          kind: 'complete',
          createdAt: now,
          title,
          notifId: toast.id,
        }
      );
      if (added) {
        this.recentToastCompletions.push({ convId: targetId, itemId, titleLower, ts: now, matchedByStop: false });
      }
      return added;
    }

    if (toast.kind === 'permission' || toast.kind === 'question') {
      if (toast.kind === 'permission' && this.config.countPermissionRequest === false) {
        return false;
      }
      if (toast.kind === 'question' && this.config.countUserQuestion === false) {
        return false;
      }
      if (this.config.clearMode === 'window-focus' && this.windowState.focused) {
        return false;
      }

      const toastBodyText = toast.body || toast.rawText || '';

      // 1. Prioritize direct matches against currently active in-flight tools
      let correlated = this._correlateInFlightTool(toastBodyText, { allowSingleRootFallback: false });
      if (correlated?.isSubagent && this.config.ignoreSubagents !== false) {
        return false;
      }

      // 2. If no active tool matched directly, suppress delayed toasts for recently resolved tools
      if (!correlated && this._matchesRecentlyResolvedTool(toastBodyText, now)) {
        return false;
      }

      // 3. Fallback to single active root conversation when toast body is generic
      if (!correlated) {
        const singleFallback = this._correlateSingleRootFallback(toast.kind);
        if (singleFallback?.isSubagent && this.config.ignoreSubagents !== false) {
          return false;
        }
        correlated = singleFallback;
      }

      const targetId = correlated?.rootConversationId || `pending-permission:${toast.id ?? now}`;

      if (correlated?.rootConversationId) {
        if (toast.kind === 'question' && this._hasRecentHookQuestion(correlated.rootConversationId, now)) {
          return false;
        }
        if (this.isConversationVisibleAndFocused(correlated.rootConversationId)) {
          return false;
        }
      }

      const normBody = normalizeText(toast.body || toast.title || '');
      const toolKeyPart = correlated?.toolCallId || '';
      if (normBody && this._isRecentDup(`perm:${targetId}:${toolKeyPart}:${normBody}`, PERMISSION_DEDUP_MS, now)) {
        return false;
      }

      const itemId = correlated?.toolCallId ? `tool:${correlated.toolCallId}` : (exactKey || `perm:${now}`);
      return this._addItem(
        targetId,
        itemId,
        {
          kind: toast.kind,
          createdAt: now,
          title: correlated?.rootConversationId ? this.getConversationTitle(correlated.rootConversationId) : '',
          toolCallId: correlated?.toolCallId || '',
          notifId: toast.id,
        }
      );
    }

    return false;
  }

  addTestUnread(now = Date.now()) {
    const key = '__test__';
    const itemId = `test:${now}:${Math.random().toString(36).slice(2, 7)}`;
    return this._addItem(
      key,
      itemId,
      {
        kind: 'test',
        createdAt: now,
        title: 'Test Badge',
      }
    );
  }

  clearConversation(conversationKey) {
    if (!conversationKey) {
      return false;
    }
    const deleted = this.unread.delete(conversationKey) || this.unread.delete(snapshotKey(conversationKey));
    if (deleted) {
      this._notify('clear-conversation');
    }
    return deleted;
  }

  clearAll() {
    const hadAny = this.unread.size > 0;
    this.unread.clear();
    if (hadAny) {
      this._notify('clear-all');
    }
    return hadAny;
  }

  restoreFromSnapshot(snapshot, maxAgeMs = 12 * 60 * 60 * 1000, now = Date.now()) {
    if (!snapshot || typeof snapshot !== 'object' || !snapshot.conversations) {
      return false;
    }
    const updatedAt = Date.parse(snapshot.updatedAt || '');
    if (!Number.isFinite(updatedAt) || now - updatedAt > maxAgeMs) {
      return false;
    }
    let restored = false;
    for (const [legacyKey, conv] of Object.entries(snapshot.conversations)) {
      const key = snapshotKey(legacyKey);
      if (!conv || !Array.isArray(conv.items) || conv.items.length === 0) {
        continue;
      }
      const map = new Map();
      for (const item of conv.items) {
        if (!item || !item.id) continue;
        const toolCallId = tag('tool', item.toolCallId);
        const itemId = toolCallId ? `tool:${toolCallId}` : tag('item', item.id);
        map.set(itemId, {
          kind: ITEM_KINDS.has(item.kind) ? item.kind : 'complete',
          createdAt: Number(item.createdAt) || now,
          title: this.config.enabled !== false && typeof conv.title === 'string' ? conv.title : '',
          titleTag: titleTag(conv.title) || tag('title', conv.titleTag),
          toolCallId,
        });
      }
      if (map.size > 0) {
        this.unread.set(key, map);
        restored = true;
      }
    }
    return restored;
  }

  getSnapshot() {
    const conversations = {};
    for (const [key, items] of this.unread.entries()) {
      const title = this.titleCache.get(key) || this._getFirstTitle(items);
      conversations[snapshotKey(key)] = {
        count: items.size,
        titleTag: titleTag(title) || items.values().next().value?.titleTag,
        items: [...items.entries()].map(([id, item]) => ({
          id: tag('item', id),
          kind: ITEM_KINDS.has(item.kind) ? item.kind : 'complete',
          createdAt: item.createdAt,
          toolCallId: tag('tool', item.toolCallId) || undefined,
        })),
      };
    }

    return {
      totalCount: this.totalCount,
      effectiveBadgeCount: this.effectiveBadgeCount,
      permissionCount: this.permissionCount,
      conversations,
      inFlightToolCount: this.inFlightTools.size,
      windowState: {
        agyRunning: this.windowState.agyRunning,
        focused: this.windowState.focused,
        windowCount: this.windowState.windowCount,
      },
      updatedAt: new Date().toISOString(),
    };
  }

  _addItem(conversationKey, itemId, item) {
    let items = this.unread.get(conversationKey);
    if (!items) {
      items = new Map();
      this.unread.set(conversationKey, items);
    }
    if (items.has(itemId) || items.has(tag('item', itemId))) {
      return false;
    }
    items.set(itemId, item);
    this._notify('increment');
    return true;
  }

  _clearInFlightForConversation(conversationId, now = Date.now()) {
    if (!conversationId) {
      return;
    }
    for (const [id, tool] of [...this.inFlightTools.entries()]) {
      if (tool.rootConversationId === conversationId || tool.conversationId === conversationId) {
        this.inFlightTools.delete(id);
        this._rememberResolvedTool(tool, now);
      }
    }
  }

  _clearInFlightByExactConversation(conversationId, now = Date.now()) {
    if (!conversationId) {
      return;
    }
    for (const [id, tool] of [...this.inFlightTools.entries()]) {
      if (tool.conversationId === conversationId) {
        this.inFlightTools.delete(id);
        this._rememberResolvedTool(tool, now);
      }
    }
  }

  _clearPendingInteractiveForConversation(conversationId) {
    if (!conversationId) return false;
    const items = this.unread.get(conversationId);
    if (!items) return false;
    let changed = false;
    for (const [id, item] of [...items.entries()]) {
      if (item.kind === 'question' || item.kind === 'permission') {
        items.delete(id);
        changed = true;
      }
    }
    if (items.size === 0) {
      this.unread.delete(conversationId);
    }
    if (changed) {
      this._notify('cancel-interactive');
    }
    return changed;
  }

  _clearCompletionDedupForConversation(conversationId) {
    if (!conversationId) return;
    this.recentStopCompletions = this.recentStopCompletions.filter((e) => e.convId !== conversationId);
    this.recentToastCompletions = this.recentToastCompletions.filter((e) => e.convId !== conversationId);
  }

  _rememberResolvedTool(tool, now) {
    if (!tool) return;
    this.recentResolvedTools.push({
      toolCallId: tool.toolCallId,
      summaryText: tool.summaryText,
      match: tool.match,
      resolvedAt: now,
    });
    if (this.recentResolvedTools.length > 100) {
      this.recentResolvedTools.shift();
    }
  }

  _matchesRecentlyResolvedTool(toastBody, now) {
    const normToast = normalizeText(toastBody).slice(0, 4096);
    if (!normToast || this.recentResolvedTools.length === 0) {
      return false;
    }
    for (let i = this.recentResolvedTools.length - 1; i >= 0; i -= 1) {
      const tool = this.recentResolvedTools[i];
      if (now - tool.resolvedAt > RESOLVED_TOOL_TTL_MS) continue;
      if (matchesFingerprint(normToast, tool.match) || matchesClippedFingerprint(normToast, tool.match)) {
        return true;
      }
      const normSummary = normalizeText(tool.summaryText);
      if (normSummary && (normToast.includes(normSummary) || normSummary.includes(normToast))) {
        return true;
      }
    }
    return false;
  }

  _hasRecentHookQuestion(convId, now) {
    return this.recentHookQuestions.some((q) => q.convId === convId && now - q.ts < QUESTION_DEDUP_MS);
  }

  _migrateSyntheticConversation(fromKey, toKey, specificItemId = '') {
    if (!fromKey || !toKey || fromKey === toKey) return;
    const fromItems = this.unread.get(fromKey);
    if (!fromItems || fromItems.size === 0) return;
    let toItems = this.unread.get(toKey);
    if (!toItems) {
      toItems = new Map();
      this.unread.set(toKey, toItems);
    }
    if (specificItemId && fromItems.has(specificItemId)) {
      const item = fromItems.get(specificItemId);
      if (!toItems.has(specificItemId)) {
        toItems.set(specificItemId, item);
      }
      fromItems.delete(specificItemId);
      if (fromItems.size === 0) {
        this.unread.delete(fromKey);
      }
      return;
    }
    for (const [id, item] of fromItems.entries()) {
      if (!toItems.has(id)) {
        toItems.set(id, item);
      }
    }
    this.unread.delete(fromKey);
  }

  _consumeRecentToastCompletion(convId, titleLower, now) {
    for (let i = this.recentToastCompletions.length - 1; i >= 0; i -= 1) {
      const t = this.recentToastCompletions[i];
      if (t.matchedByStop || now - t.ts >= COMPLETION_DEDUP_MS) continue;
      const isSyntheticToast = !t.convId || t.convId.startsWith('title:') || t.convId.startsWith('toast-complete:');
      if (t.convId === convId) {
        t.matchedByStop = true;
        return true;
      }
      if (titleLower && t.titleLower && t.titleLower === titleLower && isSyntheticToast) {
        t.matchedByStop = true;
        this._migrateSyntheticConversation(t.convId, convId, t.itemId);
        t.convId = convId;
        return true;
      }
      if (!titleLower && isSyntheticToast && now - t.ts <= UNTITLED_CROSS_SOURCE_DEDUP_MS) {
        t.matchedByStop = true;
        this._migrateSyntheticConversation(t.convId, convId, t.itemId);
        t.convId = convId;
        return true;
      }
    }
    return false;
  }

  _consumeRecentStopCompletion(matchedConvId, titleLower, now) {
    // Pass 1: exact conversationId match if known
    if (matchedConvId) {
      for (let i = this.recentStopCompletions.length - 1; i >= 0; i -= 1) {
        const s = this.recentStopCompletions[i];
        if (s.matchedByToast || now - s.ts >= COMPLETION_DEDUP_MS) continue;
        if (s.convId === matchedConvId) {
          s.matchedByToast = true;
          return true;
        }
      }
    }
    // Pass 2: 1-to-1 title match (covers distinct conversations sharing the same title)
    if (titleLower) {
      for (let i = this.recentStopCompletions.length - 1; i >= 0; i -= 1) {
        const s = this.recentStopCompletions[i];
        if (s.matchedByToast || now - s.ts >= COMPLETION_DEDUP_MS) continue;
        if (s.titleLower && s.titleLower === titleLower) {
          s.matchedByToast = true;
          return true;
        }
      }
    }
    // Pass 3: untitled Stop when summary DB is unavailable
    if (!matchedConvId) {
      for (let i = this.recentStopCompletions.length - 1; i >= 0; i -= 1) {
        const s = this.recentStopCompletions[i];
        if (s.matchedByToast || now - s.ts >= COMPLETION_DEDUP_MS) continue;
        if (!s.titleLower && now - s.ts <= UNTITLED_CROSS_SOURCE_DEDUP_MS) {
          s.matchedByToast = true;
          return true;
        }
      }
    }
    return false;
  }

  _clearResolvedTool(conversationId, toolCallId) {
    let changed = false;

    // Clear exact toolCallId match anywhere
    if (toolCallId) {
      const targetItemId = `tool:${toolCallId}`;
      for (const [key, items] of [...this.unread.entries()]) {
        if (items.delete(targetItemId) || items.delete(`tool:${tag('tool', toolCallId)}`)) {
          changed = true;
          if (items.size === 0) {
            this.unread.delete(key);
          }
        }
      }
    }

    // Also clear any pending permission items belonging to the same conversation or synthetic bucket
    if (conversationId) {
      const items = this.unread.get(conversationId);
      if (items) {
        for (const [id, item] of [...items.entries()]) {
          if (item.kind === 'permission' && (!item.toolCallId || item.toolCallId === toolCallId)) {
            items.delete(id);
            changed = true;
          }
        }
        if (items.size === 0) {
          this.unread.delete(conversationId);
        }
      }
    }

    // If no in-flight tools remain, also clear uncorrelated pending-permission entries
    if (this.inFlightTools.size === 0) {
      for (const key of [...this.unread.keys()]) {
        if (key.startsWith('pending-permission:')) {
          this.unread.delete(key);
          changed = true;
        }
      }
    }

    if (changed) {
      this._notify('tool-resolved');
    }
    return changed;
  }

  _correlateInFlightTool(toastBody, options = {}) {
    const allowSingleRootFallback = options.allowSingleRootFallback !== false;
    if (this.inFlightTools.size === 0) {
      return undefined;
    }

    const normToast = normalizeText(toastBody).slice(0, 4096);
    const tools = [...this.inFlightTools.values()].sort((a, b) => b.startedAt - a.startedAt);

    if (normToast) {
      for (const tool of tools) {
        if (matchesFingerprint(normToast, tool.match)) return tool;
        const normSummary = normalizeText(tool.summaryText);
        if (normSummary && (normToast.includes(normSummary) || normSummary.includes(normToast))) {
          return tool;
        }
      }
    }

    // Don't guess between simultaneous commands with a common prefix.
    const clipped = tools.filter(tool => matchesClippedFingerprint(normToast, tool.match));
    if (clipped.length === 1) return clipped[0];

    if (allowSingleRootFallback) {
      return this._correlateSingleRootFallback();
    }

    return undefined;
  }

  _correlateSingleRootFallback(toastKind = 'permission') {
    const tools = [...this.inFlightTools.values()].sort((a, b) => b.startedAt - a.startedAt);
    if (tools.length === 0) return undefined;

    const candidates = toastKind === 'question'
      ? tools.filter((t) => t.isInteractiveQuestion)
      : tools.filter((t) => !t.isInteractiveQuestion);
    const pool = candidates.length > 0 ? candidates : tools;

    const activeRoots = new Set(
      pool.filter((t) => !t.isSubagent).map((t) => t.rootConversationId).filter(Boolean)
    );
    if (activeRoots.size === 1) {
      return pool.find((t) => !t.isSubagent);
    }
    if (activeRoots.size === 0 && pool.every((t) => t.isSubagent)) {
      return pool[0];
    }
    return undefined;
  }

  _isRecentDup(key, windowMs, now) {
    const prev = this.recentDedup.get(key);
    this.recentDedup.set(key, now);
    return prev !== undefined && now - prev < windowMs;
  }

  _rememberExactId(id) {
    this.seenExactIds.add(id);
    if (this.seenExactIds.size > MAX_SEEN_IDS) {
      const oldest = this.seenExactIds.values().next().value;
      this.seenExactIds.delete(oldest);
    }
  }

  _pruneStale(now) {
    for (const [id, tool] of this.inFlightTools.entries()) {
      if (now - tool.startedAt > IN_FLIGHT_TTL_MS) {
        this.inFlightTools.delete(id);
      }
    }
    this.recentResolvedTools = this.recentResolvedTools.filter((t) => now - t.resolvedAt <= RESOLVED_TOOL_TTL_MS);
    this.recentStopCompletions = this.recentStopCompletions.filter((e) => now - e.ts <= COMPLETION_DEDUP_MS);
    this.recentToastCompletions = this.recentToastCompletions.filter((e) => now - e.ts <= COMPLETION_DEDUP_MS);
    this.recentHookQuestions = this.recentHookQuestions.filter((q) => now - q.ts <= QUESTION_DEDUP_MS);
    for (const [key, ts] of this.recentDedup.entries()) {
      if (now - ts > 60_000) {
        this.recentDedup.delete(key);
      }
    }
  }

  _getFirstTitle(items) {
    for (const item of items.values()) {
      if (item.title) {
        return item.title;
      }
    }
    return '';
  }

  _notify(reason) {
    this.onChange(reason, this);
  }
}
