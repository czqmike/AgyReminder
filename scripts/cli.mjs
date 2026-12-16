import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DEFAULT_CONFIG, loadConfig, saveConfig } from './lib/config.mjs';
import {
  PLUGIN_NAME,
  appendJsonLine,
  ensureDir,
  readJsonSafe,
  resolvePaths,
  purgeRuntimeData,
} from './lib/paths.mjs';
import { publicState, publicWatcher } from './lib/privacy.mjs';
import {
  ensureBadgeHostCompiled,
  getUiAccessStatus,
  probeBadgeHost,
  runUiAccessInstaller,
} from './lib/badge-bridge.mjs';

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function getRunningWatcher(paths) {
  const meta = readJsonSafe(paths.watcherMetaPath);
  if (meta && isProcessAlive(meta.pid)) {
    return meta;
  }
  return undefined;
}

function startWatcher(paths, options = {}) {
  const existing = getRunningWatcher(paths);
  if (existing && !options.replace) {
    return { alreadyRunning: true, pid: existing.pid, previousPid: existing.pid };
  }

  const watcherScript = path.join(paths.pluginRoot, 'scripts', 'watcher.mjs');
  const args = [watcherScript];
  if (options.replace) args.push('--replace');
  if (options.keepAlive) args.push('--keep-alive');

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      PLUGIN_ROOT: paths.pluginRoot,
      PLUGIN_DATA: paths.pluginData,
    },
  });
  child.on('error', () => {
    // handled by waitForWatcherReady timeout
  });
  child.unref();
  return { alreadyRunning: false, pid: child.pid, previousPid: existing?.pid };
}

function waitForWatcherReady(paths, timeoutMs = 5000, options = {}) {
  const { expectedPid, excludePid } = options;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const meta = getRunningWatcher(paths);
    if (
      meta &&
      meta.ready === true &&
      (!expectedPid || meta.pid === expectedPid) &&
      (!excludePid || meta.pid !== excludePid)
    ) {
      return meta;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  return undefined;
}

function stopWatcher(paths) {
  const existing = getRunningWatcher(paths);
  if (!existing) return { ok: true, message: 'Watcher is not running' };
  appendJsonLine(paths.controlPath, { cmd: 'shutdown', ts: Date.now() });
  const deadline = Date.now() + loadConfig(paths.configPath).pollIntervalMs + 3000;
  while (Date.now() < deadline && isProcessAlive(existing.pid)) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  return { ok: !isProcessAlive(existing.pid), stoppedPid: existing.pid };
}

function parseConfigValue(key, rawValue) {
  if (!Object.hasOwn(DEFAULT_CONFIG, key)) {
    throw new RangeError(`Valid config keys: ${Object.keys(DEFAULT_CONFIG).join(', ')}`);
  }
  const sample = DEFAULT_CONFIG[key];
  if (typeof sample === 'boolean') {
    if (rawValue === 'true' || rawValue === '1' || rawValue === 'on') return true;
    if (rawValue === 'false' || rawValue === '0' || rawValue === 'off') return false;
    throw new RangeError(`Key "${key}" expects true or false`);
  }
  if (typeof sample === 'number') {
    const num = Number(rawValue);
    if (!Number.isFinite(num)) throw new RangeError(`Key "${key}" expects a number`);
    return num;
  }
  return String(rawValue);
}

function normalizeComparablePath(p) {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync(resolved).toLowerCase();
  } catch {
    return resolved.toLowerCase();
  }
}

function copyPluginBundle(sourceRoot, targetDir) {
  const srcNorm = normalizeComparablePath(sourceRoot);
  const dstNorm = normalizeComparablePath(targetDir);
  if (
    srcNorm === dstNorm ||
    dstNorm.startsWith(srcNorm + path.sep) ||
    srcNorm.startsWith(dstNorm + path.sep)
  ) {
    throw new RangeError('Refusing to install over the same or nested directory.');
  }

  const includeItems = [
    'plugin.json',
    'hooks.json',
    'README.md',
    'LICENSE',
    'assets',
    'skills',
    'scripts',
  ];

  const parentDir = path.dirname(targetDir);
  ensureDir(parentDir);
  const stamp = `${process.pid}.${Date.now()}`;
  const stagingDir = path.join(parentDir, `.${path.basename(targetDir)}.staging.${stamp}`);
  const backupDir = path.join(parentDir, `.${path.basename(targetDir)}.backup.${stamp}`);
  let movedOldToBackup = false;
  try {
    ensureDir(stagingDir);
    for (const item of includeItems) {
      const src = path.join(sourceRoot, item);
      if (!fs.existsSync(src)) continue;
      fs.cpSync(src, path.join(stagingDir, item), { recursive: true });
    }

    if (fs.existsSync(targetDir)) {
      try {
        fs.renameSync(targetDir, backupDir);
        movedOldToBackup = true;
      } catch (renameErr) {
        if (!['EBUSY', 'EPERM', 'EACCES'].includes(renameErr?.code)) throw renameErr;
        // Fallback with per-item backups when targetDir itself has an open directory handle
        const itemBackups = [];
        try {
          for (const item of includeItems) {
            const staged = path.join(stagingDir, item);
            if (!fs.existsSync(staged)) continue;
            const dst = path.join(targetDir, item);
            const itemBak = path.join(targetDir, `.${item}.bak.${stamp}`);
            let hadOld = false;
            if (fs.existsSync(dst)) {
              fs.renameSync(dst, itemBak);
              hadOld = true;
            }
            itemBackups.push({ dst, itemBak, hadOld });
            fs.cpSync(staged, dst, { recursive: true });
          }
          for (const b of itemBackups) {
            if (b.hadOld) {
              try { fs.rmSync(b.itemBak, { recursive: true, force: true }); } catch { /* ignore */ }
            }
          }
        } catch (copyErr) {
          for (const b of itemBackups.reverse()) {
            try { fs.rmSync(b.dst, { recursive: true, force: true }); } catch { /* ignore */ }
            if (b.hadOld && fs.existsSync(b.itemBak)) {
              try { fs.renameSync(b.itemBak, b.dst); } catch { /* ignore */ }
            }
          }
          throw copyErr;
        }
        return;
      }
    }
    fs.renameSync(stagingDir, targetDir);
    if (movedOldToBackup) {
      try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } catch (err) {
    if (movedOldToBackup && !fs.existsSync(targetDir) && fs.existsSync(backupDir)) {
      try { fs.renameSync(backupDir, targetDir); } catch { /* ignore */ }
    }
    throw err;
  } finally {
    try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function main() {
  const paths = resolvePaths();
  const [cmd = 'status', ...rest] = process.argv.slice(2);

  switch (cmd) {
    case 'status': {
      const watcher = getRunningWatcher(paths);
      const config = loadConfig(paths.configPath);
      const state = readJsonSafe(paths.statePath, null);
      console.log(
        JSON.stringify(
          {
            plugin: PLUGIN_NAME,
            watcherRunning: Boolean(watcher),
            watcher: publicWatcher(watcher),
            config,
            state: publicState(state),
          },
          null,
          2
        )
      );
      return;
    }

    case 'probe': {
      const probe = probeBadgeHost(paths);
      const result = probe.ok ? { ok: true, probe: probe.probe } : { ok: false, reason: 'BadgeHost probe failed' };
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.ok ? 0 : 1;
      return;
    }

    case 'compile': {
      const force = rest.includes('--force');
      const compiled = ensureBadgeHostCompiled(paths, { force });
      const result = compiled.ok ? { ok: true, cached: compiled.cached } : { ok: false, reason: 'BadgeHost compilation failed' };
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.ok ? 0 : 1;
      return;
    }

    case 'start':
    case 'restart': {
      const replace = cmd === 'restart' || rest.includes('--replace');
      const keepAlive = rest.includes('--keep-alive');
      const started = startWatcher(paths, { replace, keepAlive });
      const waitOpts = started.alreadyRunning
        ? { expectedPid: started.pid }
        : { expectedPid: started.pid, excludePid: replace ? started.previousPid : undefined };
      const active = waitForWatcherReady(paths, 6000, waitOpts);
      const ok = Boolean(active);
      console.log(
        JSON.stringify(
          {
            ok,
            alreadyRunning: started.alreadyRunning,
            pid: started.pid,
            active: publicWatcher(active),
            ...(ok ? {} : { reason: 'Watcher did not become ready in time' }),
          },
          null,
          2
        )
      );
      if (!ok) process.exitCode = 1;
      return;
    }

    case 'stop': {
      const result = stopWatcher(paths);
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
      return;
    }

    case 'purge': {
      if (!stopWatcher(paths).ok || getRunningWatcher(paths)) {
        console.log(JSON.stringify({ ok: false, reason: 'Watcher still active. No files removed.' }));
        process.exitCode = 1;
        return;
      }
      purgeRuntimeData(paths);
      console.log(JSON.stringify({ ok: true, purged: true }));
      return;
    }

    case 'test': {
      const count = Math.max(1, Math.min(20, Number.parseInt(rest[0] || '1', 10) || 1));
      if (!getRunningWatcher(paths)) {
        const started = startWatcher(paths);
        const active = waitForWatcherReady(paths, 5000, { expectedPid: started.pid });
        if (!active) {
          console.log(JSON.stringify({ ok: false, reason: 'Watcher did not become ready in time' }, null, 2));
          process.exitCode = 1;
          return;
        }
      }
      appendJsonLine(paths.controlPath, { cmd: 'test', count, ts: Date.now() });
      console.log(JSON.stringify({ ok: true, addedTestUnread: count }, null, 2));
      return;
    }

    case 'clear': {
      if (getRunningWatcher(paths)) {
        appendJsonLine(paths.controlPath, { cmd: 'clear', ts: Date.now() });
      } else {
        // A stopped watcher would otherwise restore the old count on startup.
        try { fs.unlinkSync(paths.statePath); } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
      }
      console.log(JSON.stringify({ ok: true, cleared: true }, null, 2));
      return;
    }

    case 'config': {
      if (rest[0] === 'set' && rest.length >= 3) {
        const key = rest[1];
        const value = parseConfigValue(key, rest[2]);
        const updated = saveConfig(paths.configPath, { [key]: value });
        if (getRunningWatcher(paths)) {
          appendJsonLine(paths.controlPath, { cmd: 'reload-config', ts: Date.now() });
        }
        console.log(JSON.stringify({ ok: true, config: updated }, null, 2));
        return;
      }
      if (rest[0] === 'reset') {
        const reset = saveConfig(paths.configPath, { ...DEFAULT_CONFIG });
        if (getRunningWatcher(paths)) {
          appendJsonLine(paths.controlPath, { cmd: 'reload-config', ts: Date.now() });
        }
        console.log(JSON.stringify({ ok: true, config: reset }, null, 2));
        return;
      }
      console.log(JSON.stringify(loadConfig(paths.configPath), null, 2));
      return;
    }

    case 'uiaccess': {
      const action = rest[0] || 'status';
      if (action === 'install') {
        stopWatcher(paths);
        const result = runUiAccessInstaller(paths, { uninstall: false });
        console.log(JSON.stringify(result, null, 2));
        process.exitCode = result.ok ? 0 : 1;
        return;
      }
      if (action === 'uninstall') {
        stopWatcher(paths);
        const result = runUiAccessInstaller(paths, { uninstall: true });
        console.log(JSON.stringify(result, null, 2));
        process.exitCode = result.ok ? 0 : 1;
        return;
      }
      const watcher = getRunningWatcher(paths);
      const uiStatus = getUiAccessStatus(paths, { verifySignature: true });
      console.log(
        JSON.stringify(
          {
            ...uiStatus,
            runningWithUiAccess: Boolean(watcher && watcher.uiAccess === true),
          },
          null,
          2
        )
      );
      return;
    }

    case 'install-global': {
      const targetDir = path.join(paths.globalPluginsDir, PLUGIN_NAME);
      copyPluginBundle(paths.pluginRoot, targetDir);
      console.log(JSON.stringify({ ok: true, installedTo: '~/.gemini/config/plugins/' + PLUGIN_NAME }, null, 2));
      return;
    }

    default: {
      console.log(
        [
          'Usage: node scripts/cli.mjs <command> [args]',
          'Commands:',
          '  status                         Show watcher status, config, and unread counts',
          '  test [count]                   Add test unread count(s) to verify the taskbar badge',
          '  clear                          Clear all unread counts and hide the taskbar badge',
          '  purge                          Stop watcher and remove runtime history, keeping config and binaries',
          '  config                         Print current configuration',
          '  config set <key> <value>       Update config (e.g. badgeStyle accent|fluent|minimal|classic, badgeOpacity 0.5, badgeMode top-right|native-overlay)',
          '  config reset                   Reset configuration to defaults',
          '  start | restart | stop         Control the background watcher process',
          '  probe                          Verify Windows taskbar COM and UIA Antigravity buttons',
          '  compile [--force]              Compile BadgeHost.cs to BadgeHost.exe',
          '  uiaccess status|install|uninstall  Manage zero-flicker UIAccess mode (Program Files + local cert)',
          '  install-global                 Install clean plugin bundle into ~/.gemini/config/plugins/taskbar-reminder',
        ].join('\n')
      );
    }
  }
}

try {
  main();
} catch (err) {
  // Node filesystem errors and stacks can contain the full profile path.
  const reason = err instanceof RangeError && /^(Valid config keys|Key "|Refusing to install)/.test(err.message)
    ? err.message : 'Command failed. Check plugin files and permissions.';
  console.error(JSON.stringify({ ok: false, reason }));
  process.exitCode = 1;
}
