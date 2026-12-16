import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig } from './lib/config.mjs';
import {
  WATCHER_VERSION,
  appendJsonLine,
  drainQueue,
  isPluginEnabledInGlobalConfig,
  ensureDir,
  readJsonSafe,
  resolvePaths,
  writeJsonAtomic,
} from './lib/paths.mjs';
import { ReminderState } from './lib/state.mjs';
import { ConversationSummaryReader } from './lib/summary-monitor.mjs';
import { WindowsToastMonitor } from './lib/toast-monitor.mjs';
import { BadgeHostBridge } from './lib/badge-bridge.mjs';
import { tag } from './lib/privacy.mjs';
import { sanitizeHookPayload } from './hook.mjs';

export { isPluginEnabledInGlobalConfig };

const AGY_EXIT_GRACE_MS = 15_000;
const RECENT_EVENT_REPLAY_MS = 10_000;

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function createLogger(logPath) {
  return (message) => {
    const line = `[${new Date().toISOString()}] ${message}\n`;
    try {
      ensureDir(path.dirname(logPath));
      if (fs.existsSync(logPath) && fs.statSync(logPath).size > 512 * 1024) {
        fs.writeFileSync(logPath, line, 'utf8');
      } else {
        fs.appendFileSync(logPath, line, 'utf8');
      }
    } catch {
      // ignore log failures
    }
  };
}

function tryAcquireLockFile(lockPath, record) {
  const tmpLock = `${lockPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpLock, JSON.stringify(record) + '\n', { mode: 0o600, flag: 'wx' });
    try {
      // Atomic link ensures peers never observe a partially-written or empty lock file.
      fs.linkSync(tmpLock, lockPath);
      return true;
    } catch (err) {
      if (err?.code === 'EEXIST') return false;
      // Fallback only if filesystem does not support hard links
      let fd;
      try {
        fd = fs.openSync(lockPath, 'wx', 0o600);
        fs.writeFileSync(fd, JSON.stringify(record) + '\n', 'utf8');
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
    try { fs.unlinkSync(tmpLock); } catch { /* ignore */ }
  }
}

function unlinkStaleLockIfOwnerMatches(lockPath, expectedPid, expectedTs) {
  const reclaimPath = `${lockPath}.reclaim`;
  let reclaimFd;
  try {
    try {
      reclaimFd = fs.openSync(reclaimPath, 'wx', 0o600);
    } catch (err) {
      if (err?.code === 'EEXIST') {
        try {
          const stat = fs.statSync(reclaimPath);
          if (Date.now() - stat.mtimeMs > 5000) {
            fs.unlinkSync(reclaimPath);
          }
        } catch { /* ignore */ }
      }
      return false;
    }

    const current = readJsonSafe(lockPath);
    if (!current) {
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs < 1500) return false;
        fs.unlinkSync(lockPath);
        return true;
      } catch {
        return false;
      }
    }
    if (current.pid === expectedPid && current.ts === expectedTs && !isProcessAlive(current.pid)) {
      try {
        fs.unlinkSync(lockPath);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  } finally {
    if (reclaimFd !== undefined) {
      try { fs.closeSync(reclaimFd); } catch { /* ignore */ }
      try { fs.unlinkSync(reclaimPath); } catch { /* ignore */ }
    }
  }
}

function acquireInstance(paths, replaceExisting) {
  const rootTag = tag('root', paths.pluginRoot);
  const lockRecord = { pid: process.pid, version: WATCHER_VERSION, rootTag, ts: Date.now() };
  const lockPath = paths.lockPath || path.join(paths.pluginData, 'watcher.lock');

  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (tryAcquireLockFile(lockPath, lockRecord)) {
      writeJsonAtomic(paths.watcherMetaPath, {
        pid: process.pid,
        version: WATCHER_VERSION,
        rootTag,
        ready: false,
        hostReady: false,
        uiAccess: false,
        startedAt: new Date().toISOString(),
      });
      return true;
    }

    const existing = readJsonSafe(lockPath);
    if (!existing || !existing.pid) {
      if (!unlinkStaleLockIfOwnerMatches(lockPath, undefined, undefined)) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
      }
      continue;
    }
    if (existing.pid === process.pid || !isProcessAlive(existing.pid)) {
      unlinkStaleLockIfOwnerMatches(lockPath, existing.pid, existing.ts);
      continue;
    }

    const sameVersion = existing.version === WATCHER_VERSION && existing.rootTag === rootTag;
    if (sameVersion && !replaceExisting) {
      return false;
    }

    try {
      appendJsonLine(paths.controlPath, { cmd: 'shutdown', requestedBy: process.pid, ts: Date.now() });
    } catch {
      // ignore
    }

    const deadline = Date.now() + loadConfig(paths.configPath).pollIntervalMs + 2500;
    while (Date.now() < deadline && isProcessAlive(existing.pid)) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
    if (isProcessAlive(existing.pid)) {
      return false;
    }
    // Only remove lock if the dead instance failed to release it (never delete a new owner's lock)
    unlinkStaleLockIfOwnerMatches(lockPath, existing.pid, existing.ts);
  }

  return false;
}

function releaseInstance(paths) {
  const lockPath = paths.lockPath || path.join(paths.pluginData, 'watcher.lock');
  const lock = readJsonSafe(lockPath);
  if (lock && lock.pid === process.pid) {
    try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
  }
  const existing = readJsonSafe(paths.watcherMetaPath);
  if (existing && existing.pid === process.pid) {
    try {
      fs.unlinkSync(paths.watcherMetaPath);
    } catch {
      // ignore
    }
  }
}

export function runWatcher(argv = process.argv.slice(2)) {
  const replaceExisting = argv.includes('--replace');
  const keepAlive = argv.includes('--keep-alive');
  const paths = resolvePaths();
  ensureDir(paths.pluginData);

  if (!isPluginEnabledInGlobalConfig(paths) || !acquireInstance(paths, replaceExisting)) {
    process.exit(0);
  }

  // Replace previous versions' unfiltered diagnostics on the first new write.
  try { fs.unlinkSync(paths.logPath); } catch { /* new or locked log */ }
  const log = createLogger(paths.logPath);
  log(`Starting taskbar-reminder watcher v${WATCHER_VERSION}`);

  let config = loadConfig(paths.configPath);
  let summaryReader;
  let toastMonitor;
  let shuttingDown = false;

  let badgeBridge;
  let lastBadgeKey = '';
  let watcherUiAccess = false;
  let watcherHostReady = false;
  let watcherReady = false;
  const bootTime = Date.now();

  const writeWatcherMeta = () => {
    try {
      writeJsonAtomic(paths.watcherMetaPath, {
        pid: process.pid,
        version: WATCHER_VERSION,
        rootTag: tag('root', paths.pluginRoot),
        ready: watcherReady,
        hostReady: watcherHostReady,
        uiAccess: watcherUiAccess,
        startedAt: new Date(bootTime).toISOString(),
      });
    } catch {
      // ignore meta failures
    }
  };

  const persistSnapshot = () => {
    try {
      writeJsonAtomic(paths.statePath, {
        ...state.getSnapshot(),
        watcherPid: process.pid,
        version: WATCHER_VERSION,
        config,
      });
    } catch {
      log('Failed to persist state snapshot');
    }
  };

  const syncBadge = () => {
    const count = state.effectiveBadgeCount;
    const key = [
      count,
      config.maxTaskbarCount,
      config.badgeMode,
      config.badgeStyle,
      config.badgeOpacity,
      config.badgeColor,
      config.clearMode,
      config.showTrayIcon,
      config.showFloatingPill,
      config.floatingPillCorner,
    ].join('|');
    if (key !== lastBadgeKey) {
      lastBadgeKey = key;
      badgeBridge?.setBadge({
        count,
        maxCount: config.maxTaskbarCount,
        mode: config.badgeMode,
        style: config.badgeStyle,
        opacity: config.badgeOpacity,
        color: config.badgeColor,
        clearMode: config.clearMode,
        showTray: config.showTrayIcon,
        showPill: config.showFloatingPill,
        pillCorner: config.floatingPillCorner,
      });
      log(`Badge sync count=${count} mode=${config.badgeMode} style=${config.badgeStyle}`);
    }
    persistSnapshot();
  };

  const state = new ReminderState({
    config,
    lookupConversationById: (id) => summaryReader?.lookupById(id),
    findConversationByTitle: (title) => summaryReader?.findByTitle(title),
    onChange: () => syncBadge(),
  });

  let agyMissingSince = undefined;

  const startMonitoring = () => {
    agyMissingSince = undefined;
    summaryReader = new ConversationSummaryReader({ dbPath: paths.summariesDbPath, log });
    toastMonitor = new WindowsToastMonitor({
      dbPath: paths.wpnDbPath,
      log,
      onToast: (toast) => {
        if (!config.enabled || shuttingDown) return;
        log(`Toast detected: kind=${toast.kind}`);
        state.handleToastNotification(toast);
      },
    });
    // Re-baseline on resume, skipping notifications from the disabled period.
    toastMonitor.poll();
    summaryReader.refresh(true);
    badgeBridge = new BadgeHostBridge({
      paths,
      log,
      onWindowState: (ws) => {
        if (!config.enabled || shuttingDown) return;
        if (ws.agyRunning) agyMissingSince = undefined;
        else if (agyMissingSince === undefined) agyMissingSince = Date.now();
        if (!state.handleWindowState(ws)) persistSnapshot();
      },
      onReady: (info) => {
        watcherHostReady = true;
        watcherUiAccess = info?.uiAccess === true;
        writeWatcherMeta();
      },
      onDisconnected: () => {
        watcherHostReady = false;
        watcherUiAccess = false;
        writeWatcherMeta();
      },
      onExhausted: (reason) => {
        watcherHostReady = false;
        watcherUiAccess = false;
        writeWatcherMeta();
        if (!keepAlive) {
          shutdown(`BadgeHost exhausted (${reason})`);
        }
      },
      onApplied: (info) => {
        log(`Badge applied: count=${Number(info.count)} buttons=${Number(info.matchedButtons)}`);
      },
      onAction: (actionMsg) => {
        if (!actionMsg || typeof actionMsg !== 'object' || shuttingDown) return;
        if (actionMsg.action === 'clear') {
          log(`One-click clear triggered (${actionMsg.source === 'pill' ? 'pill' : 'tray'})`);
          state.clearAll();
          return;
        }
        if (actionMsg.action === 'test') {
          log('Test unread triggered (tray)');
          state.addTestUnread();
          return;
        }
        const allowedTrayKeys = new Set([
          'badgeStyle',
          'badgeMode',
          'clearMode',
          'showFloatingPill',
          'floatingPillCorner',
        ]);
        if (actionMsg.action === 'set_config' && allowedTrayKeys.has(actionMsg.key)) {
          try {
            const updated = saveConfig(paths.configPath, { [actionMsg.key]: actionMsg.value });
            reloadConfig(updated);
            log(`Tray config updated: ${actionMsg.key}`);
          } catch {
            log('Tray config update failed');
          }
        }
      },
    });
    badgeBridge.start();
    lastBadgeKey = '';
    syncBadge();
  };

  const stopMonitoring = () => {
    badgeBridge?.dispose();
    badgeBridge = undefined;
    watcherHostReady = false;
    watcherUiAccess = false;
    summaryReader = undefined;
    toastMonitor = undefined;
    agyMissingSince = undefined;
  };

  const readEvents = (replay = false) => {
    drainQueue(paths.eventsPath, (rec) => {
      if (shuttingDown || !config.enabled || !Number.isFinite(rec?.ts)) return;
      if (replay && bootTime - rec.ts > RECENT_EVENT_REPLAY_MS) return;
      // Normalize pre-upgrade records before using them for matching.
      state.handleHookEvent(rec.schema === 2 ? rec : sanitizeHookPayload(rec), rec.ts);
    });
  };
  drainQueue(paths.controlPath, () => {});
  state.restoreFromSnapshot(readJsonSafe(paths.statePath, null));
  if (config.enabled) startMonitoring();
  readEvents(true);

  watcherReady = true;
  writeWatcherMeta();

  persistSnapshot();

  let pollTimer;
  let healthTimer;

  const shutdown = (reason) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`Shutting down watcher (${reason})`);
    if (pollTimer) clearInterval(pollTimer);
    if (healthTimer) clearInterval(healthTimer);
    try {
      stopMonitoring();
    } catch {
      // ignore
    }
    releaseInstance(paths);
    setTimeout(() => process.exit(0), 250).unref?.();
  };

  const reloadConfig = (freshConfig = loadConfig(paths.configPath)) => {
    const wasEnabled = config.enabled;
    config = freshConfig;
    if (wasEnabled && !config.enabled) stopMonitoring();
    state.updateConfig(config);
    if (!wasEnabled && config.enabled) startMonitoring();
    restartPollTimer();
  };

  const handleControl = (cmd) => {
    if (shuttingDown || !cmd || typeof cmd !== 'object') return;
    switch (cmd.cmd) {
      case 'test': {
        const times = Math.max(1, Math.min(20, Number(cmd.count || 1)));
        for (let i = 0; i < times; i += 1) {
          state.addTestUnread();
        }
        break;
      }
      case 'clear': {
        state.clearAll();
        break;
      }
      case 'reload-config': {
        reloadConfig();
        break;
      }
      case 'shutdown': {
        shutdown('control shutdown');
        break;
      }
      default:
        break;
    }
  };

  const tick = () => {
    if (shuttingDown) return;
    readEvents();
    drainQueue(paths.controlPath, handleControl);
    if (!shuttingDown) toastMonitor?.poll();
  };

  const restartPollTimer = () => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(tick, config.pollIntervalMs);
  };

  restartPollTimer();

  healthTimer = setInterval(() => {
    if (shuttingDown) return;

    // Exit cleanly if plugin was disabled or uninstalled
    if (!isPluginEnabledInGlobalConfig(paths)) {
      shutdown('plugin disabled or uninstalled');
      return;
    }

    const freshConfig = loadConfig(paths.configPath);
    if (JSON.stringify(freshConfig) !== JSON.stringify(config)) reloadConfig(freshConfig);

    // Exit cleanly if Antigravity closed
    if (!keepAlive && agyMissingSince !== undefined && Date.now() - agyMissingSince >= AGY_EXIT_GRACE_MS) {
      shutdown('Antigravity is no longer running');
    }
  }, 4000);

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', () => {
    log('Uncaught watcher exception');
    shutdown('uncaughtException');
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runWatcher();
}
