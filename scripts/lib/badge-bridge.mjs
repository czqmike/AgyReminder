import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ensureDir, readJsonSafe } from './paths.mjs';

const MAX_IPC_BUFFER_BYTES = 64 * 1024;
const MAX_RESTART_ATTEMPTS = 5;

const STATIC_VERIFY_SIG_CMD =
  "$s = Get-AuthenticodeSignature -LiteralPath $env:AGY_VERIFY_EXE; " +
  "@{ status = [string]$s.Status; thumbprint = if ($s.SignerCertificate) { [string]$s.SignerCertificate.Thumbprint } else { '' } } | ConvertTo-Json -Compress";

const STATIC_LAUNCH_UIACCESS_CMD = [
  "$argsList = @('--pipe', $env:AGY_LAUNCH_PIPE, '--parent-pid', $env:AGY_LAUNCH_PPID, '--token-file', $env:AGY_LAUNCH_TOKEN_FILE)",
  "$formatted = @($argsList | ForEach-Object { if ($_ -match '[\\s\"]') { '\"' + ($_ -replace '\"', '\\\"') + '\"' } else { $_ } })",
  "Start-Process -FilePath $env:AGY_LAUNCH_EXE -ArgumentList $formatted -WindowStyle Hidden",
].join('; ');

const STATIC_RUN_INSTALLER_CMD = [
  "$ErrorActionPreference = 'Stop'",
  "$argsList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $env:AGY_INSTALL_SCRIPT, '-ResultFile', $env:AGY_INSTALL_RESULT)",
  "if ($env:AGY_INSTALL_UNINSTALL -eq '1') { $argsList += '-Uninstall' } else { $argsList += @('-SourcePath', $env:AGY_INSTALL_SOURCE, '-ManifestPath', $env:AGY_INSTALL_MANIFEST) }",
  "$formatted = @($argsList | ForEach-Object { if ($_ -match '[\\s\"]') { '\"' + ($_ -replace '\"', '\\\"') + '\"' } else { $_ } })",
  "$p = Start-Process -FilePath 'powershell.exe' -ArgumentList $formatted -Verb RunAs -Wait -PassThru -WindowStyle Hidden",
  "exit $p.ExitCode",
].join('; ');

const INSTALLER_ERROR_MESSAGES = {
  not_admin: 'Administrator privileges are required.',
  invalid_install_dir: 'Program Files installation directory validation failed.',
  missing_source: 'Missing BadgeHost.cs source file.',
  missing_manifest: 'Missing UIAccess manifest file.',
  csc_not_found: '.NET Framework 4.x csc.exe was not found.',
  compile_failed: 'BadgeHost UIAccess compilation failed.',
  verify_failed: 'Authenticode signature verification failed.',
  install_failed: 'UIAccess installation failed.',
  uninstall_failed: 'UIAccess uninstallation failed.',
  ownership_unverified: 'Existing installation ownership could not be verified.',
  cert_cleanup_failed: 'Certificate removal was incomplete; retry uiaccess uninstall.',
  rollback_failed: 'Installation failed and rollback was incomplete; run uiaccess uninstall to clean up.',
  uac_canceled: 'UAC prompt was canceled or installer did not complete.',
};

function getSystemRoot(env = process.env) {
  return env.SystemRoot || env.WINDIR || path.join((env.SystemDrive || 'C:') + path.sep, 'Windows');
}

export function findCscToolchain(env = process.env) {
  const sysRoot = getSystemRoot(env);
  const candidates = [
    {
      cscPath: path.join(sysRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
      wpfDir: path.join(sysRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'WPF'),
    },
    {
      cscPath: path.join(sysRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
      wpfDir: path.join(sysRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'WPF'),
    },
  ];
  for (const item of candidates) {
    if (fs.existsSync(item.cscPath) && fs.existsSync(item.wpfDir)) {
      return item;
    }
  }
  return undefined;
}

export function computeSourceHash(sourcePath) {
  const bytes = fs.readFileSync(sourcePath);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function computeUiAccessHash(sourcePath, manifestPath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(sourcePath));
  hash.update(Buffer.from('\n---\n', 'utf8'));
  hash.update(fs.readFileSync(manifestPath));
  return hash.digest('hex');
}

function isPeExecutable(filePath) {
  let fd;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 68) return false;
    fd = fs.openSync(filePath, 'r');
    const dos = Buffer.alloc(64);
    if (fs.readSync(fd, dos, 0, 64, 0) !== 64) return false;
    if (dos[0] !== 0x4d || dos[1] !== 0x5a) return false; // 'MZ'
    const peOffset = dos.readUInt32LE(0x3c);
    if (peOffset < 0x40 || peOffset > stat.size - 4) return false;
    const peSig = Buffer.alloc(4);
    if (fs.readSync(fd, peSig, 0, 4, peOffset) !== 4) return false;
    return peSig[0] === 0x50 && peSig[1] === 0x45 && peSig[2] === 0x00 && peSig[3] === 0x00; // 'PE\0\0'
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export function verifyAuthenticodeSignature(exePath) {
  try {
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', STATIC_VERIFY_SIG_CMD],
      {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 8000,
        env: { ...process.env, AGY_VERIFY_EXE: exePath },
      }
    );
    if (res.status !== 0) {
      return { status: 'Unknown', thumbprint: '' };
    }
    const parsed = JSON.parse((res.stdout || '').trim());
    return {
      status: typeof parsed?.status === 'string' ? parsed.status : 'Unknown',
      thumbprint: typeof parsed?.thumbprint === 'string' ? parsed.thumbprint.toUpperCase() : '',
    };
  } catch {
    return { status: 'Unknown', thumbprint: '' };
  }
}

export function getUiAccessStatus(paths, options = {}) {
  if ((options.platform || process.platform) !== 'win32') {
    return { supported: false, installed: false, upToDate: false };
  }
  const exePath = paths?.uiAccessExePath;
  const metaPath = paths?.uiAccessMetaPath;
  const exeExists = Boolean(exePath && fs.existsSync(exePath));
  const peValid = exeExists && isPeExecutable(exePath);
  const meta = metaPath ? readJsonSafe(metaPath, null) : null;

  let sourceMatches = false;
  let exeMatches = false;
  if (
    peValid &&
    paths?.badgeHostSourcePath &&
    fs.existsSync(paths.badgeHostSourcePath) &&
    paths?.badgeHostManifestPath &&
    fs.existsSync(paths.badgeHostManifestPath)
  ) {
    try {
      const expectedSource = computeUiAccessHash(paths.badgeHostSourcePath, paths.badgeHostManifestPath);
      const recordedSource =
        typeof meta?.sourceSha256 === 'string'
          ? meta.sourceSha256.trim().toLowerCase()
          : (paths.uiAccessHashPath && fs.existsSync(paths.uiAccessHashPath)
              ? fs.readFileSync(paths.uiAccessHashPath, 'utf8').trim().toLowerCase()
              : '');
      sourceMatches = recordedSource === expectedSource;

      if (typeof meta?.exeSha256 === 'string' && /^[a-f0-9]{64}$/i.test(meta.exeSha256.trim())) {
        const actualExeHash = computeSourceHash(exePath);
        exeMatches = actualExeHash === meta.exeSha256.trim().toLowerCase();
      }
    } catch {
      sourceMatches = false;
      exeMatches = false;
    }
  }

  const status = {
    supported: true,
    installed: exeExists,
    upToDate: peValid && sourceMatches && exeMatches,
  };

  if (options.verifySignature && exeExists) {
    const verifyImpl = options.verifySignatureImpl || verifyAuthenticodeSignature;
    const sig = verifyImpl(exePath);
    status.signatureStatus = sig?.status || 'Unknown';
    const expectedTp = typeof meta?.certThumbprint === 'string' ? meta.certThumbprint.trim().toUpperCase() : '';
    const actualTp = typeof sig?.thumbprint === 'string' ? sig.thumbprint.trim().toUpperCase() : '';
    status.signatureMatchesOwner = Boolean(
      status.signatureStatus === 'Valid' && expectedTp && actualTp && expectedTp === actualTp
    );
  }

  return status;
}

export function isUiAccessBinaryReady(paths, options = {}) {
  const status = getUiAccessStatus(paths, {
    ...options,
    verifySignature: options.verifySignature !== false,
  });
  return Boolean(
    status.supported &&
    status.installed &&
    status.upToDate &&
    status.signatureStatus === 'Valid' &&
    status.signatureMatchesOwner === true
  );
}

export function runUiAccessInstaller(paths, options = {}) {
  if ((options.platform || process.platform) !== 'win32') {
    return { ok: false, errorCode: 'unsupported_platform', reason: 'UIAccess mode is only supported on Windows.' };
  }
  if (!paths?.uiAccessInstallerPath || !fs.existsSync(paths.uiAccessInstallerPath)) {
    return { ok: false, errorCode: 'missing_installer', reason: 'Missing install-uiaccess.ps1 script.' };
  }

  ensureDir(paths.pluginData);
  const resultFile = path.join(paths.pluginData, `uiaccess-result.${process.pid}.${Date.now()}.tmp.json`);
  const action = options.uninstall ? 'uninstall' : 'install';

  try {
    spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', STATIC_RUN_INSTALLER_CMD],
      {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 120_000,
        env: {
          ...process.env,
          AGY_INSTALL_SCRIPT: paths.uiAccessInstallerPath,
          AGY_INSTALL_SOURCE: paths.badgeHostSourcePath || '',
          AGY_INSTALL_MANIFEST: paths.badgeHostManifestPath || '',
          AGY_INSTALL_RESULT: resultFile,
          AGY_INSTALL_UNINSTALL: options.uninstall ? '1' : '0',
        },
      }
    );

    if (fs.existsSync(resultFile)) {
      const parsed = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      if (parsed && parsed.ok === true) {
        return {
          ok: true,
          action: parsed.action === 'uninstall' ? 'uninstall' : 'install',
          signatureStatus: typeof parsed.signatureStatus === 'string' ? parsed.signatureStatus : undefined,
          removedDir: typeof parsed.removedDir === 'boolean' ? parsed.removedDir : undefined,
          removedCerts: Number.isInteger(parsed.removedCerts) ? parsed.removedCerts : undefined,
        };
      }
      const code =
        typeof parsed?.errorCode === 'string' && Object.hasOwn(INSTALLER_ERROR_MESSAGES, parsed.errorCode)
          ? parsed.errorCode
          : (options.uninstall ? 'uninstall_failed' : 'install_failed');
      return {
        ok: false,
        action,
        errorCode: code,
        reason: INSTALLER_ERROR_MESSAGES[code],
      };
    }

    return {
      ok: false,
      action,
      errorCode: 'uac_canceled',
      reason: INSTALLER_ERROR_MESSAGES.uac_canceled,
    };
  } catch {
    const code = options.uninstall ? 'uninstall_failed' : 'install_failed';
    return {
      ok: false,
      action,
      errorCode: code,
      reason: INSTALLER_ERROR_MESSAGES[code],
    };
  } finally {
    try {
      if (fs.existsSync(resultFile)) fs.unlinkSync(resultFile);
    } catch {
      // ignore
    }
  }
}

export function ensureBadgeHostCompiled(paths, options = {}) {
  if ((options.platform || process.platform) !== 'win32') {
    return { ok: false, reason: 'non-windows' };
  }

  const { badgeHostSourcePath, badgeHostExePath, badgeHostHashPath, binDir } = paths;
  if (!fs.existsSync(badgeHostSourcePath)) {
    return { ok: false, reason: 'Missing BadgeHost.cs' };
  }

  const sourceHash = computeSourceHash(badgeHostSourcePath);
  if (
    !options.force &&
    fs.existsSync(badgeHostExePath) &&
    fs.existsSync(badgeHostHashPath)
  ) {
    try {
      const existingHash = fs.readFileSync(badgeHostHashPath, 'utf8').trim();
      if (existingHash === sourceHash) {
        return { ok: true, exePath: badgeHostExePath, cached: true };
      }
    } catch {
      // recompile
    }
  }

  const toolchain = findCscToolchain();
  if (!toolchain) {
    return { ok: false, reason: '.NET Framework 4.x csc.exe not found' };
  }

  ensureDir(binDir);
  const tempExe = `${badgeHostExePath}.${process.pid}.tmp.exe`;
  const args = [
    '/nologo',
    '/optimize+',
    '/target:winexe',
    `/out:${tempExe}`,
    '/r:System.dll',
    '/r:System.Core.dll',
    '/r:System.Drawing.dll',
    '/r:System.Windows.Forms.dll',
    '/r:System.Web.Extensions.dll',
    `/r:${path.join(toolchain.wpfDir, 'UIAutomationClient.dll')}`,
    `/r:${path.join(toolchain.wpfDir, 'UIAutomationTypes.dll')}`,
    `/r:${path.join(toolchain.wpfDir, 'WindowsBase.dll')}`,
    badgeHostSourcePath,
  ];

  const res = spawnSync(toolchain.cscPath, args, {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 30_000,
  });

  if (res.status !== 0 || !fs.existsSync(tempExe)) {
    try {
      if (fs.existsSync(tempExe)) fs.unlinkSync(tempExe);
    } catch {
      // ignore
    }
    return { ok: false, reason: `csc exited with code ${res.status ?? 'unknown'}` };
  }

  try {
    fs.renameSync(tempExe, badgeHostExePath);
  } catch {
    try {
      fs.copyFileSync(tempExe, badgeHostExePath);
      fs.unlinkSync(tempExe);
    } catch {
      return { ok: true, exePath: tempExe, cached: false };
    }
  }

  fs.writeFileSync(badgeHostHashPath, sourceHash + '\n', 'utf8');
  return { ok: true, exePath: badgeHostExePath, cached: false };
}

export function probeBadgeHost(paths) {
  const compiled = ensureBadgeHostCompiled(paths);
  if (!compiled.ok) {
    return compiled;
  }

  const res = spawnSync(compiled.exePath, ['--probe'], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 15_000,
  });
  if (res.status !== 0) {
    return { ok: false, reason: `probe exited with code ${res.status ?? 'unknown'}` };
  }
  try {
    return { ok: true, exePath: compiled.exePath, probe: JSON.parse(res.stdout.trim()) };
  } catch {
    return { ok: false, reason: 'Invalid probe output' };
  }
}

export class BadgeHostBridge {
  constructor(options = {}) {
    this.paths = options.paths;
    this.onWindowState = options.onWindowState || (() => {});
    this.onApplied = options.onApplied || (() => {});
    this.onAction = options.onAction || (() => {});
    this.onReady = options.onReady || (() => {});
    this.onDisconnected = options.onDisconnected || (() => {});
    this.onExhausted = options.onExhausted || (() => {});
    this.onError = options.onError || (() => {});
    this.log = options.log || (() => {});
    this.spawnImpl = options.spawn || spawn;
    this.verifySignatureImpl = options.verifySignatureImpl;
    this.platform = options.platform || process.platform;
    this.preferUiAccess = options.preferUiAccess !== false;
    this.uiAccessConnectTimeoutMs = Number(options.uiAccessConnectTimeoutMs) || 4500;
    this.stableResetMs = Number.isFinite(Number(options.stableResetMs)) ? Number(options.stableResetMs) : 10_000;

    this.child = undefined;
    this.pipeServer = undefined;
    this.pipeSocket = undefined;
    this.pipeConnectTimer = undefined;
    this.stableResetTimer = undefined;
    this.expectedPipeToken = undefined;
    this.handshakeTokenFile = undefined;
    this.handshakeDone = false;
    this.transportMode = 'none';
    this.uiAccessActive = false;
    this.hostPid = undefined;
    this.buffer = '';
    this.disposed = false;
    this.restartAttempts = 0;
    this.lastCommand = {
      count: 0,
      maxCount: 99,
      mode: 'top-right',
      style: 'accent',
      opacity: 0.5,
      color: '#4285F4',
      clearMode: 'window-focus',
      showTray: true,
      showPill: true,
      pillCorner: 'bottom-right',
    };
    this.restartTimer = undefined;
  }

  start() {
    if (this.platform !== 'win32' || this.disposed) {
      return false;
    }

    if (
      this.preferUiAccess &&
      isUiAccessBinaryReady(this.paths, {
        platform: this.platform,
        verifySignature: true,
        verifySignatureImpl: this.verifySignatureImpl,
      })
    ) {
      return this._startUiAccess(this.paths.uiAccessExePath);
    }

    return this._startPortable();
  }

  _clearStableResetTimer() {
    if (this.stableResetTimer) {
      clearTimeout(this.stableResetTimer);
      this.stableResetTimer = undefined;
    }
  }

  _scheduleRestart(reason) {
    this._clearStableResetTimer();
    if (this.disposed || this.restartTimer) return;
    if (this.restartAttempts >= MAX_RESTART_ATTEMPTS) {
      this.log(`BadgeHost restart limit reached (${reason})`);
      this.onExhausted(reason);
      return;
    }
    const delayMs = Math.min(30_000, 1500 * Math.pow(2, this.restartAttempts));
    this.restartAttempts += 1;
    this.log(`BadgeHost unavailable (${reason}); scheduling restart in ${delayMs}ms`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      if (!this.disposed) {
        this.start();
      }
    }, delayMs);
    this.restartTimer.unref?.();
  }

  _startPortable() {
    if (this.disposed) return false;
    const compiled = ensureBadgeHostCompiled(this.paths, { platform: this.platform });
    if (!compiled.ok) {
      this.log('BadgeHost compile failed');
      this.onError(compiled.reason);
      this._scheduleRestart('compile-failed');
      return false;
    }

    this._spawnChild(compiled.exePath);
    return true;
  }

  _cleanupTokenFile() {
    if (this.handshakeTokenFile) {
      try {
        if (fs.existsSync(this.handshakeTokenFile)) fs.unlinkSync(this.handshakeTokenFile);
      } catch {
        // ignore
      }
      this.handshakeTokenFile = undefined;
    }
  }

  _startUiAccess(exePath) {
    if (this.disposed) return false;
    this._cleanupPipe();
    this.buffer = '';
    this.uiAccessActive = false;
    this.hostPid = undefined;
    this.handshakeDone = false;
    this.transportMode = 'uiaccess-pipe';

    const pipeName = `agy-reminder-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
    const pipePath = `\\\\.\\pipe\\${pipeName}`;
    const token = crypto.randomBytes(24).toString('hex');
    this.expectedPipeToken = token;

    const tokenDir = this.paths.pluginData || path.dirname(this.paths.badgeHostExePath);
    ensureDir(tokenDir);
    const tokenFile = path.join(tokenDir, `handshake.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tokenFile, token + '\n', { mode: 0o600, flag: 'wx' });
      this.handshakeTokenFile = tokenFile;
    } catch {
      this._cleanupPipe();
      return this._startPortable();
    }

    let accepted = false;
    const fallbackToPortable = (reason) => {
      if (this.disposed || this.handshakeDone) return;
      this._cleanupPipe();
      this.log(`UIAccess launch fallback (${reason}); starting portable BadgeHost`);
      this._startPortable();
    };

    const server = net.createServer((socket) => {
      if (this.disposed || accepted) {
        socket.destroy();
        return;
      }
      accepted = true;
      this.pipeSocket = socket;
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        if (!this.disposed) this._onStdout(chunk);
      });
      socket.on('error', () => {
        // close listener handles recovery
      });
      socket.once('close', () => {
        if (this.pipeSocket === socket) {
          const wasReady = this.handshakeDone;
          this.pipeSocket = undefined;
          this.uiAccessActive = false;
          this.hostPid = undefined;
          this.handshakeDone = false;
          this._cleanupPipe();
          if (!this.disposed) {
            if (!wasReady) {
              fallbackToPortable('handshake-closed');
            } else {
              this.onDisconnected('pipe-disconnected');
              this._scheduleRestart('pipe-disconnected');
            }
          }
        }
      });
    });

    this.pipeServer = server;
    server.on('error', () => {
      fallbackToPortable('pipe-server-error');
    });

    server.listen(pipePath, () => {
      if (this.disposed) {
        this._cleanupPipe();
        return;
      }
      try {
        const launcher = this.spawnImpl(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', STATIC_LAUNCH_UIACCESS_CMD],
          {
            windowsHide: true,
            stdio: 'ignore',
            env: {
              ...process.env,
              AGY_LAUNCH_EXE: exePath,
              AGY_LAUNCH_PIPE: pipeName,
              AGY_LAUNCH_PPID: String(process.pid),
              AGY_LAUNCH_TOKEN_FILE: tokenFile,
            },
          }
        );
        launcher.once('error', () => fallbackToPortable('launcher-spawn-error'));
        launcher.unref?.();
      } catch {
        fallbackToPortable('launcher-exception');
        return;
      }

      // Keep timeout running until verified `ready` handshake completes
      this.pipeConnectTimer = setTimeout(() => {
        this.pipeConnectTimer = undefined;
        fallbackToPortable('handshake-timeout');
      }, this.uiAccessConnectTimeoutMs);
      this.pipeConnectTimer.unref?.();
    });

    return true;
  }

  _cleanupPipe() {
    if (this.pipeConnectTimer) {
      clearTimeout(this.pipeConnectTimer);
      this.pipeConnectTimer = undefined;
    }
    this.expectedPipeToken = undefined;
    this._cleanupTokenFile();
    if (this.pipeSocket) {
      try { this.pipeSocket.destroy(); } catch { /* ignore */ }
      this.pipeSocket = undefined;
    }
    if (this.pipeServer) {
      try { this.pipeServer.close(); } catch { /* ignore */ }
      this.pipeServer = undefined;
    }
  }

  _spawnChild(exePath) {
    if (this.disposed) return;
    this.transportMode = 'stdio';
    this.uiAccessActive = false;
    this.hostPid = undefined;
    this.handshakeDone = true;

    const child = this.spawnImpl(exePath, ['--parent-pid', String(process.pid)], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this.buffer = '';
    let settled = false;

    const onTerminated = (reason) => {
      if (settled) return;
      settled = true;
      if (this.child === child) {
        this.child = undefined;
        this.hostPid = undefined;
      }
      if (!this.disposed) {
        this.onDisconnected(reason);
        this._scheduleRestart(reason);
      }
    };

    child.stdin?.on('error', () => {
      // ignore EPIPE on shutdown/restart
    });

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
      if (!this.disposed) this._onStdout(chunk);
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk) => {
      const text = chunk.trim();
      if (text) this.log('BadgeHost stderr received');
    });

    child.once('error', (err) => {
      this.log('BadgeHost spawn failed');
      this.onError(err.message);
      onTerminated('spawn-error');
    });

    child.once('exit', (code) => {
      onTerminated(`exit-${code ?? 'null'}`);
    });

    this._sendRaw({ cmd: 'set', ...this.lastCommand });
  }

  setBadge(params) {
    const validStyles = new Set(['fluent', 'minimal', 'accent', 'classic']);
    const validCorners = new Set(['bottom-right', 'top-right', 'bottom-left']);
    const rawOp = Number(params?.opacity);
    const opacity = Number.isFinite(rawOp) ? Math.min(1, Math.max(0.3, rawOp)) : 0.5;
    const next = {
      count: Math.max(0, Math.floor(Number(params?.count || 0))),
      maxCount: Math.max(1, Math.floor(Number(params?.maxCount || 99))),
      mode: params?.mode === 'native-overlay' ? 'native-overlay' : 'top-right',
      style: validStyles.has(params?.style) ? params.style : 'accent',
      opacity,
      color: typeof params?.color === 'string' ? params.color : '#4285F4',
      clearMode: params?.clearMode === 'active-conversation' ? 'active-conversation' : 'window-focus',
      showTray: params?.showTray !== false,
      showPill: params?.showPill !== false,
      pillCorner: validCorners.has(params?.pillCorner) ? params.pillCorner : 'bottom-right',
    };
    this.lastCommand = next;
    if (this.handshakeDone) {
      this._sendRaw({ cmd: 'set', ...next });
    }
  }

  dispose() {
    this.disposed = true;
    this._clearStableResetTimer();
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = undefined;
    }
    if (this.pipeConnectTimer) {
      clearTimeout(this.pipeConnectTimer);
      this.pipeConnectTimer = undefined;
    }
    this._cleanupTokenFile();
    if (this.pipeSocket) {
      try {
        if (this.handshakeDone) {
          this._sendRaw({ cmd: 'set', count: 0, maxCount: 99, mode: this.lastCommand.mode, color: this.lastCommand.color });
          this._sendRaw({ cmd: 'quit' });
        }
        this.pipeSocket.end();
      } catch {
        // ignore
      }
      this.pipeSocket = undefined;
    }
    if (this.pipeServer) {
      try { this.pipeServer.close(); } catch { /* ignore */ }
      this.pipeServer = undefined;
    }
    if (this.child) {
      try {
        this._sendRaw({ cmd: 'set', count: 0, maxCount: 99, mode: this.lastCommand.mode, color: this.lastCommand.color });
        this._sendRaw({ cmd: 'quit' });
        this.child.stdin?.end();
      } catch {
        // ignore
      }
      const ref = this.child;
      setTimeout(() => {
        try {
          if (!ref.killed) ref.kill();
        } catch {
          // ignore
        }
      }, 600).unref?.();
      this.child = undefined;
    }
  }

  _sendRaw(obj) {
    if (this.pipeSocket && !this.pipeSocket.destroyed) {
      try {
        this.pipeSocket.write(JSON.stringify(obj) + '\n');
        return true;
      } catch {
        return false;
      }
    }
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed) {
      return false;
    }
    try {
      this.child.stdin.write(JSON.stringify(obj) + '\n');
      return true;
    } catch {
      return false;
    }
  }

  _onStdout(chunk) {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer, 'utf8') > MAX_IPC_BUFFER_BYTES) {
      this.buffer = '';
      if (this.transportMode === 'uiaccess-pipe' && this.pipeSocket) {
        this.log('BadgeHost IPC buffer limit exceeded; disconnecting');
        try { this.pipeSocket.destroy(); } catch { /* ignore */ }
      }
      return;
    }
    let idx = this.buffer.indexOf('\n');
    while (idx >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, '').trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) {
        this._handleMessage(line);
      }
      idx = this.buffer.indexOf('\n');
    }
  }

  _handleMessage(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') {
      return;
    }

    if (this.transportMode === 'uiaccess-pipe' && !this.handshakeDone) {
      if (msg.type !== 'ready' || typeof msg.token !== 'string' || msg.token !== this.expectedPipeToken) {
        this.log('BadgeHost pipe failed handshake authentication; disconnecting');
        try { this.pipeSocket?.destroy(); } catch { /* ignore */ }
        return;
      }
      this.handshakeDone = true;
      this.expectedPipeToken = undefined;
      this._cleanupTokenFile();
      if (this.pipeConnectTimer) {
        clearTimeout(this.pipeConnectTimer);
        this.pipeConnectTimer = undefined;
      }
    }

    if (msg.type === 'window_state') {
      this.onWindowState(msg);
    } else if (msg.type === 'applied') {
      this.onApplied(msg);
    } else if (msg.type === 'action') {
      this.onAction(msg);
    } else if (msg.type === 'error') {
      this.log('BadgeHost reported an error');
      this.onError(typeof msg.message === 'string' ? msg.message : 'unknown');
    } else if (msg.type === 'ready') {
      this._clearStableResetTimer();
      this.stableResetTimer = setTimeout(() => {
        this.stableResetTimer = undefined;
        if (!this.disposed) this.restartAttempts = 0;
      }, this.stableResetMs);
      this.stableResetTimer.unref?.();
      this.hostPid = Number.isInteger(msg.pid) ? msg.pid : undefined;
      this.uiAccessActive = msg.uiAccess === true;
      this.log(`BadgeHost ready (pid=${Number(msg.pid) || 0} uiAccess=${this.uiAccessActive})`);
      this.onReady({ pid: this.hostPid, uiAccess: this.uiAccessActive });
      this._sendRaw({ cmd: 'set', ...this.lastCommand });
    }
  }
}
