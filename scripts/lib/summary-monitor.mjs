import fs from 'node:fs';
import { tag, titleTag } from './privacy.mjs';

export class ConversationSummaryReader {
  constructor(options = {}) {
    this.dbPath = options.dbPath;
    this.log = options.log || (() => {});
    this._cache = new Map();
    this._byTitle = new Map();
    this._lastRefreshAt = 0;
    this._refreshIntervalMs = options.refreshIntervalMs || 1500;
    this._DatabaseSync = undefined;
    this._sqliteChecked = false;
  }

  _getDatabaseSync() {
    if (!this._sqliteChecked) {
      this._sqliteChecked = true;
      try {
        const mod = process.getBuiltinModule?.('node:sqlite');
        this._DatabaseSync = mod?.DatabaseSync;
      } catch {
        this._DatabaseSync = undefined;
      }
      if (!this._DatabaseSync) {
        this.log('Conversation summary reader disabled: node:sqlite unavailable (Node.js >= 22.13 required)');
      }
    }
    return this._DatabaseSync;
  }

  refresh(force = false) {
    const now = Date.now();
    if (!force && now - this._lastRefreshAt < this._refreshIntervalMs) {
      return;
    }
    this._lastRefreshAt = now;

    if (!this.dbPath || !fs.existsSync(this.dbPath)) {
      return;
    }
    const DatabaseSync = this._getDatabaseSync();
    if (!DatabaseSync) {
      return;
    }

    let db;
    try {
      db = new DatabaseSync(this.dbPath, { readOnly: true });
      const rows = db
        .prepare(
          `SELECT conversation_id, title, parent_conversation_id, nesting_depth
           FROM conversation_summaries
           ORDER BY last_modified_time DESC
           LIMIT 200`
        )
        .all();

      const nextCache = new Map();
      const nextByTitle = new Map();
      const titleCounts = new Map();

      for (const row of rows) {
        const entry = {
          conversationId: tag('conv', row.conversation_id),
          title: (row.title || '').trim(),
          parentConversationId: tag('conv', row.parent_conversation_id),
          nestingDepth: Number(row.nesting_depth || 0),
        };
        if (!entry.conversationId) {
          continue;
        }
        nextCache.set(entry.conversationId, entry);
        if (entry.title && !entry.parentConversationId && entry.nestingDepth === 0) {
          const titleKey = titleTag(entry.title);
          const count = (titleCounts.get(titleKey) || 0) + 1;
          titleCounts.set(titleKey, count);
          if (count === 1) {
            nextByTitle.set(titleKey, entry);
            nextCache.set(titleKey, entry);
          } else {
            // Multiple root conversations share this title; avoid ambiguous lookup.
            nextByTitle.delete(titleKey);
            nextCache.delete(titleKey);
          }
        }
      }

      this._cache = nextCache;
      this._byTitle = nextByTitle;
    } catch (error) {
      if (!/locked|busy/i.test(String(error?.message || ''))) {
        this.log('Conversation summary read failed');
      }
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close error
      }
    }
  }

  lookupById(conversationId) {
    if (!conversationId) {
      return undefined;
    }
    this.refresh(false);
    let found = this._cache.get(conversationId);
    if (!found) {
      this.refresh(true);
      found = this._cache.get(conversationId);
    }
    return found;
  }

  findByTitle(title) {
    if (typeof title !== 'string' || !title.trim()) {
      return undefined;
    }
    const key = titleTag(title);
    this.refresh(false);
    let found = this._byTitle.get(key);
    if (!found) {
      this.refresh(true);
      found = this._byTitle.get(key);
    }
    return found;
  }
}
