import fs from 'node:fs';

const PERMISSION_PATTERNS = [
  /requesting your permission/i,
  /permission required/i,
  /needs? your permission/i,
  /awaiting (?:your )?approval/i,
  /needs? (?:your )?approval/i,
  /requires? (?:your )?approval/i,
  /approve (?:command|action|tool|request|file|access|this)/i,
  /请求.*权限/,
  /需要.*权限/,
  /请求.*批准/,
  /等待.*确认/,
];

const QUESTION_PATTERNS = [
  /waiting for (?:your )?(?:input|response|answer|feedback|review)/i,
  /needs? your (?:input|response|feedback|review)/i,
  /asked a question/i,
  /review required/i,
  /等待.*(?:输入|回复|反馈|审核)/,
  /需要.*(?:输入|回复|反馈)/,
];

const FINISHED_PATTERNS = [
  /^agent finished\s*:\s*(.*)$/i,
  /^task finished\s*:\s*(.*)$/i,
  /^task completed\s*:\s*(.*)$/i,
  /^finished\s*:\s*(.*)$/i,
  /^completed\s*:\s*(.*)$/i,
  /^(?:任务|代理)已完成\s*[:：]\s*(.*)$/,
];

const IGNORE_PATTERNS = [
  /update available/i,
  /new version/i,
  /quota/i,
  /plan updated/i,
  /signed out/i,
];

export function decodeXmlEntities(value) {
  return String(value || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

export function extractToastTexts(xmlPayload) {
  if (!xmlPayload) {
    return [];
  }
  const xml = xmlPayload instanceof Uint8Array
    ? Buffer.from(xmlPayload).toString('utf8')
    : String(xmlPayload);

  const texts = [];
  const regex = /<text(?:\s[^>]*)?>([\s\S]*?)<\/text>/gi;
  let match;
  while ((match = regex.exec(xml)) !== null) {
    const cleaned = decodeXmlEntities(match[1]).trim();
    if (cleaned) {
      texts.push(cleaned);
    }
  }
  return texts;
}

export function classifyAntigravityToast(texts, id = undefined) {
  if (!Array.isArray(texts) || texts.length === 0) {
    return undefined;
  }

  const title = texts[0] || '';
  const body = texts.slice(1).join(' ').trim();
  const combined = texts.join('\n');

  // Check explicit structured completion titles first so conversation titles
  // containing words like "Approval" or "Quota" are not misclassified.
  for (const line of texts) {
    for (const re of FINISHED_PATTERNS) {
      const m = line.match(re);
      if (m) {
        return {
          id,
          kind: 'complete',
          title,
          body,
          conversationTitle: (m[1] || '').trim(),
          rawText: combined,
        };
      }
    }
  }

  if (IGNORE_PATTERNS.some((re) => re.test(combined))) {
    return undefined;
  }

  if (PERMISSION_PATTERNS.some((re) => re.test(title) || re.test(combined))) {
    return {
      id,
      kind: 'permission',
      title,
      body,
      rawText: combined,
    };
  }

  if (QUESTION_PATTERNS.some((re) => re.test(title) || re.test(combined))) {
    return {
      id,
      kind: 'question',
      title,
      body,
      rawText: combined,
    };
  }

  return undefined;
}

export class WindowsToastMonitor {
  constructor(options = {}) {
    this.dbPath = options.dbPath;
    this.onToast = options.onToast || (() => {});
    this.log = options.log || (() => {});
    this.lastSeenId = 0;
    this.initialized = false;
    this.handlerIds = [];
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
        this.log('Notification monitor disabled: node:sqlite unavailable (Node.js >= 22.13 required)');
      }
    }
    return this._DatabaseSync;
  }

  poll() {
    if (process.platform !== 'win32' || !this.dbPath || !fs.existsSync(this.dbPath)) {
      return [];
    }

    const DatabaseSync = this._getDatabaseSync();
    if (!DatabaseSync) {
      return [];
    }

    let db;
    try {
      db = new DatabaseSync(this.dbPath, { readOnly: true });
      const handlers = db
        .prepare(
          "SELECT RecordId FROM NotificationHandler WHERE PrimaryId = 'electron.app.Antigravity' OR LOWER(PrimaryId) = 'antigravity' OR LOWER(PrimaryId) LIKE 'electron.app.antigravity%'"
        )
        .all();

      if (!handlers || handlers.length === 0) {
        return [];
      }

      const ids = handlers
        .map((h) => Number(h.RecordId))
        .filter((n) => Number.isInteger(n) && n > 0);
      if (ids.length === 0) {
        return [];
      }
      this.handlerIds = ids;

      const placeholders = ids.map(() => '?').join(',');

      if (!this.initialized) {
        const maxRow = db
          .prepare(`SELECT MAX(Id) AS maxId FROM Notification WHERE HandlerId IN (${placeholders})`)
          .get(...ids);
        this.lastSeenId = Number(maxRow?.maxId || 0);
        this.initialized = true;
        this.log('Notification monitor initialized');
        return [];
      }

      const rows = db
        .prepare(
          `SELECT Id, CAST(ArrivalTime AS TEXT) AS ArrivalTime, Payload
           FROM Notification
           WHERE HandlerId IN (${placeholders}) AND Id > ?
           ORDER BY Id ASC
           LIMIT 50`
        )
        .all(...ids, this.lastSeenId);

      const emitted = [];
      for (const row of rows) {
        const rowId = Number(row.Id);
        if (Number.isFinite(rowId) && rowId > this.lastSeenId) {
          this.lastSeenId = rowId;
        }
        const texts = extractToastTexts(row.Payload);
        const classified = classifyAntigravityToast(texts, rowId);
        if (classified) {
          classified.arrivalTime = row.ArrivalTime;
          emitted.push(classified);
          this.onToast(classified);
        }
      }
      return emitted;
    } catch (error) {
      // Transient SQLITE_BUSY / locked error is normal while Windows WPN writes WAL.
      if (!/locked|busy/i.test(String(error?.message || ''))) {
        this.log('Notification read failed');
      }
      return [];
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close error
      }
    }
  }
}
