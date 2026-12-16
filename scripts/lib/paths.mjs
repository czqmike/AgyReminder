import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PLUGIN_ROOT = path.resolve(THIS_DIR, '..', '..');
export const PLUGIN_NAME = 'taskbar-reminder';
export const WATCHER_VERSION = '1.0.1';

export function resolvePaths(env = process.env) {
  const homeDir = env.USERPROFILE || env.HOME || os.homedir();
  const localAppData = env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
  const systemDrive = env.SystemDrive || env.SYSTEMDRIVE || 'C:';
  const programFiles = env.ProgramFiles || env.PROGRAMFILES || path.join(systemDrive + path.sep, 'Program Files');
  const pluginRoot = env.PLUGIN_ROOT ? path.resolve(env.PLUGIN_ROOT) : DEFAULT_PLUGIN_ROOT;
  const antigravityDir = path.join(homeDir, '.gemini', 'antigravity');
  const geminiConfigDir = path.join(homeDir, '.gemini', 'config');
  const pluginData = env.PLUGIN_DATA
    ? path.resolve(env.PLUGIN_DATA)
    : path.join(antigravityDir, 'plugin_data', PLUGIN_NAME);
  const uiAccessDir = env.AGY_REMINDER_UIACCESS_DIR
    ? path.resolve(env.AGY_REMINDER_UIACCESS_DIR)
    : path.join(programFiles, 'AgyReminder');

  return {
    homeDir,
    localAppData,
    programFiles,
    pluginRoot,
    pluginData,
    antigravityDir,
    geminiConfigDir,
    globalConfigPath: path.join(geminiConfigDir, 'config.json'),
    globalPluginsDir: path.join(geminiConfigDir, 'plugins'),
    configPath: path.join(pluginData, 'config.json'),
    statePath: path.join(pluginData, 'state.json'),
    eventsPath: path.join(pluginData, 'events.jsonl'),
    controlPath: path.join(pluginData, 'control.jsonl'),
    watcherMetaPath: path.join(pluginData, 'watcher.json'),
    lockPath: path.join(pluginData, 'watcher.lock'),
    logPath: path.join(pluginData, 'watcher.log'),
    binDir: path.join(pluginData, 'bin'),
    badgeHostSourcePath: path.join(pluginRoot, 'scripts', 'native', 'BadgeHost.cs'),
    badgeHostManifestPath: path.join(pluginRoot, 'scripts', 'native', 'BadgeHost.uiaccess.manifest'),
    uiAccessInstallerPath: path.join(pluginRoot, 'scripts', 'native', 'install-uiaccess.ps1'),
    badgeHostExePath: path.join(pluginData, 'bin', 'BadgeHost.exe'),
    badgeHostHashPath: path.join(pluginData, 'bin', 'BadgeHost.sha256'),
    uiAccessDir,
    uiAccessExePath: path.join(uiAccessDir, 'BadgeHost.exe'),
    uiAccessHashPath: path.join(uiAccessDir, 'BadgeHost.sha256'),
    uiAccessMetaPath: path.join(uiAccessDir, 'install-meta.json'),
    wpnDbPath: path.join(localAppData, 'Microsoft', 'Windows', 'Notifications', 'wpndatabase.db'),
    summariesDbPath: path.join(antigravityDir, 'conversation_summaries.db'),
  };
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    try {
      fs.renameSync(tmpPath, filePath);
    } catch {
      fs.copyFileSync(tmpPath, filePath);
    }
  } finally {
    try { fs.unlinkSync(tmpPath); } catch { /* already renamed */ }
  }
}

export function readJsonSafe(filePath, fallback = undefined) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

const LOCK_STALE_MS = 3000;
const LOCK_WAIT_MS = 4000;
const sleepArray = new Int32Array(new SharedArrayBuffer(4));
const abandonedLockIds = new Map();

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readLockRecordStrict(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return { status: 'missing' };
    return { status: 'io_error' };
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && Number.isInteger(parsed.pid)) {
      return { status: 'ok', data: parsed };
    }
    return { status: 'corrupt' };
  } catch {
    return { status: 'corrupt' };
  }
}

function rememberAbandonedLock(lockPath, lockId) {
  let set = abandonedLockIds.get(lockPath);
  if (!set) {
    set = new Set();
    abandonedLockIds.set(lockPath, set);
  }
  set.add(lockId);
}

function releaseOwnedLock(lockPath, lockId) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const rec = readLockRecordStrict(lockPath);
    if (rec.status === 'missing') {
      abandonedLockIds.get(lockPath)?.delete(lockId);
      return true;
    }
    if (rec.status === 'ok' && rec.data.id !== lockId) {
      abandonedLockIds.get(lockPath)?.delete(lockId);
      return true;
    }
    if (rec.status === 'ok' && rec.data.id === lockId) {
      try {
        fs.unlinkSync(lockPath);
        abandonedLockIds.get(lockPath)?.delete(lockId);
        return true;
      } catch (err) {
        if (err?.code === 'ENOENT') {
          abandonedLockIds.get(lockPath)?.delete(lockId);
          return true;
        }
      }
    }
    if (attempt < 4) Atomics.wait(sleepArray, 0, 0, 10);
  }
  rememberAbandonedLock(lockPath, lockId);
  return false;
}

function tryPublishLockFile(lockPath, record) {
  const tmpPath = `${lockPath}.${process.pid}.${record.id}.tmp`;
  const payload = JSON.stringify(record) + '\n';
  try {
    fs.writeFileSync(tmpPath, payload, { mode: 0o600, flag: 'wx' });
    try {
      fs.linkSync(tmpPath, lockPath);
      return true;
    } catch (err) {
      if (err?.code === 'EEXIST') return false;
      let fd;
      try {
        fd = fs.openSync(lockPath, 'wx', 0o600);
        fs.writeFileSync(fd, payload, 'utf8');
        return true;
      } catch (openErr) {
        if (openErr?.code === 'EEXIST') return false;
        throw openErr;
      } finally {
        if (fd !== undefined) {
          try { fs.closeSync(fd); } catch { /* ignore */ }
        }
      }
    }
  } finally {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
  }
}

function inspectLockForReclaim(filePath) {
  const rec = readLockRecordStrict(filePath);
  if (rec.status === 'missing' || rec.status === 'io_error') {
    return { reclaimable: false };
  }
  if (rec.status === 'ok') {
    const ownedAbandoned =
      rec.data.pid === process.pid && Boolean(abandonedLockIds.get(filePath)?.has(rec.data.id));
    if (ownedAbandoned || !isPidAlive(rec.data.pid)) {
      return { reclaimable: true, pid: rec.data.pid, id: rec.data.id, ownedAbandoned };
    }
    return { reclaimable: false };
  }
  // Only genuinely corrupt JSON (not I/O errors) older than LOCK_STALE_MS is reclaimable
  try {
    const stat = fs.statSync(filePath);
    return { reclaimable: Date.now() - stat.mtimeMs > LOCK_STALE_MS, corrupt: true };
  } catch {
    return { reclaimable: false };
  }
}

function reclaimStaleQueueLock(lockPath) {
  const reclaimPath = lockPath + '.reclaim';
  const myReclaim = { pid: process.pid, id: crypto.randomBytes(8).toString('hex'), ts: Date.now() };
  if (!tryPublishLockFile(reclaimPath, myReclaim)) {
    const reclaimState = inspectLockForReclaim(reclaimPath);
    if (reclaimState.reclaimable) {
      try {
        const cur = readLockRecordStrict(reclaimPath);
        if (
          (cur.status === 'corrupt' && reclaimState.corrupt) ||
          (cur.status === 'ok' && cur.data.pid === reclaimState.pid && cur.data.id === reclaimState.id &&
            (reclaimState.ownedAbandoned || !isPidAlive(cur.data.pid)))
        ) {
          fs.unlinkSync(reclaimPath);
          if (reclaimState.ownedAbandoned) abandonedLockIds.get(reclaimPath)?.delete(reclaimState.id);
        }
      } catch { /* ignore */ }
    }
    return false;
  }

  try {
    const lockState = inspectLockForReclaim(lockPath);
    if (!lockState.reclaimable) {
      return false;
    }
    try {
      fs.unlinkSync(lockPath);
      if (lockState.ownedAbandoned) abandonedLockIds.get(lockPath)?.delete(lockState.id);
      return true;
    } catch {
      return false;
    }
  } finally {
    releaseOwnedLock(reclaimPath, myReclaim.id);
  }
}

function withQueueLock(filePath, fn) {
  const lockPath = filePath + '.lock';
  ensureDir(path.dirname(lockPath));
  const deadline = Date.now() + LOCK_WAIT_MS;
  const lockRecord = { pid: process.pid, id: crypto.randomBytes(8).toString('hex'), ts: Date.now() };
  let acquired = false;

  while (!acquired) {
    if (tryPublishLockFile(lockPath, lockRecord)) {
      acquired = true;
      break;
    }

    if (Date.now() >= deadline) {
      const busy = new Error('Queue lock timeout');
      busy.code = 'EBUSY';
      throw busy;
    }

    const state = inspectLockForReclaim(lockPath);
    if (state.reclaimable) {
      const reclaimed = reclaimStaleQueueLock(lockPath);
      if (reclaimed && tryPublishLockFile(lockPath, lockRecord)) {
        acquired = true;
        break;
      }
    }

    if (Date.now() >= deadline) {
      const busy = new Error('Queue lock timeout');
      busy.code = 'EBUSY';
      throw busy;
    }
    Atomics.wait(sleepArray, 0, 0, 10);
  }

  try {
    return fn();
  } finally {
    releaseOwnedLock(lockPath, lockRecord.id);
  }
}

export function appendJsonLine(filePath, record) {
  ensureDir(path.dirname(filePath));
  const line = JSON.stringify(record) + '\n';
  withQueueLock(filePath, () => {
    fs.appendFileSync(filePath, line, { mode: 0o600 });
  });
}

export function isPluginEnabledInGlobalConfig(paths) {
  const manifestPath = path.join(paths.pluginRoot, 'plugin.json');
  if (!fs.existsSync(manifestPath)) {
    return false;
  }
  const globalCfg = readJsonSafe(paths.globalConfigPath, {});
  const dirName = path.basename(paths.pluginRoot);
  const entry =
    globalCfg?.plugins?.[dirName] ||
    globalCfg?.plugins?.[PLUGIN_NAME];
  if (entry && entry.enabled === false) {
    return false;
  }
  return true;
}

const queueOffsets = new Map();

// Rotate the queue under the shared queue lock so no writer can hold an open
// handle to the renamed batch while it is consumed and unlinked.
export function drainQueue(filePath, onRecord) {
  const batch = filePath + '.processing';
  for (let pass = 0; pass < 2; pass++) {
    try {
      const hasBatch = withQueueLock(filePath, () => {
        if (fs.existsSync(batch)) {
          return true;
        }
        queueOffsets.delete(batch);
        if (!fs.existsSync(filePath)) {
          return false;
        }
        fs.renameSync(filePath, batch);
        return true;
      });
      if (!hasBatch) return;

      let offset = queueOffsets.get(batch) || 0;
      let fullyDrained = false;

      for (let reads = 0; reads < 64; reads++) {
        const buf = fs.readFileSync(batch);
        if (buf.length < offset) {
          offset = 0;
        }
        if (buf.length === offset) {
          fullyDrained = true;
          break;
        }

        const slice = buf.subarray(offset);
        const lastNl = slice.lastIndexOf(0x0a);
        const hasPartialTail = lastNl < slice.length - 1;

        if (lastNl >= 0) {
          const consumeEnd = offset + lastNl + 1;
          const chunk = buf.subarray(offset, consumeEnd).toString('utf8');
          offset = consumeEnd;
          queueOffsets.set(batch, offset);

          for (const line of chunk.split('\n')) {
            if (!line.trim()) continue;
            let record;
            try { record = JSON.parse(line); } catch { continue; }
            onRecord(record);
          }
        }

        if (hasPartialTail) {
          const stat = fs.statSync(batch);
          const ageMs = Date.now() - stat.mtimeMs;
          if (ageMs < 1000) {
            queueOffsets.set(batch, offset);
            return;
          }
          const tail = buf.subarray(offset).toString('utf8').trim();
          let parsedTail;
          let validJson = false;
          if (tail) {
            try {
              parsedTail = JSON.parse(tail);
              validJson = true;
            } catch {
              validJson = false;
            }
          }
          if (validJson) {
            offset = buf.length;
            queueOffsets.set(batch, offset);
            onRecord(parsedTail);
          } else if (ageMs < 10_000) {
            // Keep incomplete tail intact until writer finishes or 10s corruption timeout
            queueOffsets.set(batch, offset);
            return;
          } else {
            offset = buf.length;
            queueOffsets.set(batch, offset);
          }
        }

        if (fs.statSync(batch).size <= offset) {
          fullyDrained = true;
          break;
        }
      }

      if (!fullyDrained) {
        queueOffsets.set(batch, offset);
        return;
      }

      // Only clear consumed offset AFTER unlink succeeds so EBUSY retries never replay records
      fs.unlinkSync(batch);
      queueOffsets.delete(batch);
    } catch (err) {
      if (['ENOENT', 'EBUSY', 'EPERM'].includes(err.code)) return;
      throw err;
    }
  }
}

export function purgeRuntimeData(paths) {
  // Called only after the watcher has stopped. Leave config, binaries,
  // unrelated files and both source databases alone.
  const targets = [paths.eventsPath, paths.controlPath, paths.statePath, paths.logPath,
    paths.watcherMetaPath, paths.lockPath, paths.lockPath ? paths.lockPath + '.reclaim' : undefined,
    paths.eventsPath + '.processing', paths.controlPath + '.processing',
    paths.eventsPath + '.lock', paths.controlPath + '.lock',
    paths.eventsPath + '.lock.reclaim', paths.controlPath + '.lock.reclaim'].filter(Boolean);
  if (!fs.existsSync(paths.pluginData)) return;
  for (const name of fs.readdirSync(paths.pluginData)) {
    if (
      /^(state|watcher)\.json\.\d+\.\d+\.tmp$/.test(name) ||
      /^uiaccess-result\.\d+\.\d+\.tmp\.json$/.test(name) ||
      /^handshake\.\d+\.[a-f0-9]+\.tmp$/.test(name)
    ) {
      targets.push(path.join(paths.pluginData, name));
    }
  }
  for (const file of targets) {
    try { fs.unlinkSync(file); } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
}
