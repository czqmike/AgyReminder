import { createHash, randomBytes } from 'node:crypto';

// Domain separation prevents an identical tool ID, title and conversation ID
// from having the same representation. Accept our own tags on snapshot reload.
export function tag(domain, value) {
  if (typeof value !== 'string' || !value) return '';
  if (value.startsWith(domain + ':') && /^[a-f0-9]{64}$/.test(value.slice(domain.length + 1))) {
    return value;
  }
  return domain + ':' + createHash('sha256').update(domain).update('\0').update(value).digest('hex');
}

export function titleTag(title) {
  return typeof title === 'string' ? tag('title', title.trim().toLowerCase()) : '';
}

export function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

const EDGE_LENGTH = 16;

// Only the first selected argument is needed to correlate a permission toast.
// Per-event salt avoids a stable command history across invocations.
export function fingerprint(summary) {
  const text = normalizeText(summary).slice(0, 400).trim();
  if (!text) return undefined;
  const salt = randomBytes(16).toString('hex');
  const match = { salt, length: text.length, digest: commandHash(salt, text) };
  // A toast can omit one end of a long argument. Keep only disjoint
  // edge hashes, never a chain of overlapping, guessable prefixes.
  if (text.length >= 2 * EDGE_LENGTH) {
    match.head = commandHash(salt, text.slice(0, EDGE_LENGTH));
    match.tail = commandHash(salt, text.slice(-EDGE_LENGTH));
  }
  return match;
}

function commandHash(salt, text) {
  return createHash('sha256').update(salt).update(text).digest('hex');
}

export function matchesFingerprint(body, match) {
  if (!match || !/^[a-f0-9]{32}$/.test(match.salt)) return false;
  const { length, salt, digest } = match;
  if (!Number.isInteger(length) || length < 1 || length > 400) return false;
  // Windows may surround the command with a permission prompt.
  for (let i = 0; i + length <= body.length; i++) {
    if (commandHash(salt, body.slice(i, i + length)) === digest) return true;
  }
  return false;
}

export function matchesClippedFingerprint(body, match) {
  if (!match?.head || typeof match.salt !== 'string') return false;
  const clipped = body.replace(/^(?:\.\.\.|…)|(?:\.\.\.|…)$/g, '').trim();
  if (clipped.length < EDGE_LENGTH || clipped.length >= match.length) return false;
  return commandHash(match.salt, clipped.slice(0, EDGE_LENGTH)) === match.head ||
    commandHash(match.salt, clipped.slice(-EDGE_LENGTH)) === match.tail;
}

// Do not spread an on-disk object into CLI output. This also protects users
// running status before the first watcher restart after an upgrade.
export function publicWatcher(meta) {
  if (!meta) return undefined;
  return {
    pid: Number.isSafeInteger(meta.pid) ? meta.pid : undefined,
    ready: meta.ready === true,
    hostReady: meta.hostReady === true,
    uiAccess: meta.uiAccess === true,
    version: typeof meta.version === 'string' && /^\d+\.\d+\.\d+$/.test(meta.version) ? meta.version : undefined,
  };
}

export function publicState(snapshot) {
  if (!snapshot) return null;
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
  return {
    totalCount: count(snapshot.totalCount),
    effectiveBadgeCount: count(snapshot.effectiveBadgeCount),
    permissionCount: count(snapshot.permissionCount),
    inFlightToolCount: count(snapshot.inFlightToolCount),
    windowState: {
      agyRunning: snapshot.windowState?.agyRunning === true,
      focused: snapshot.windowState?.focused === true,
      windowCount: count(snapshot.windowState?.windowCount),
    },
  };
}
