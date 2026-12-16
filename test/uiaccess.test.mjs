import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  BadgeHostBridge,
  computeSourceHash,
  computeUiAccessHash,
  getUiAccessStatus,
  isUiAccessBinaryReady,
} from '../scripts/lib/badge-bridge.mjs';

const FAKE_THUMBPRINT = 'AABBCCDDEEFF00112233445566778899AABBCCDD';

function makeTempPaths(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-uiaccess-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const nativeDir = path.join(root, 'native');
  const uiAccessDir = path.join(root, 'program-files');
  const binDir = path.join(root, 'bin');
  const pluginData = path.join(root, 'data');
  fs.mkdirSync(nativeDir, { recursive: true });
  fs.mkdirSync(uiAccessDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(pluginData, { recursive: true });

  const badgeHostSourcePath = path.join(nativeDir, 'BadgeHost.cs');
  const badgeHostManifestPath = path.join(nativeDir, 'BadgeHost.uiaccess.manifest');
  fs.writeFileSync(badgeHostSourcePath, '// BadgeHost source v1\n', 'utf8');
  fs.writeFileSync(badgeHostManifestPath, '<assembly uiAccess="true" />\n', 'utf8');

  return {
    root,
    pluginData,
    binDir,
    badgeHostSourcePath,
    badgeHostManifestPath,
    badgeHostExePath: path.join(binDir, 'BadgeHost.exe'),
    badgeHostHashPath: path.join(binDir, 'BadgeHost.sha256'),
    uiAccessDir,
    uiAccessExePath: path.join(uiAccessDir, 'BadgeHost.exe'),
    uiAccessHashPath: path.join(uiAccessDir, 'BadgeHost.sha256'),
    uiAccessMetaPath: path.join(uiAccessDir, 'install-meta.json'),
  };
}

function seedValidUiAccessArtifact(paths, thumbprint = FAKE_THUMBPRINT) {
  const peStub = Buffer.alloc(128, 0);
  peStub.write('MZ', 0, 'ascii');
  peStub.writeUInt32LE(0x40, 0x3c); // e_lfanew -> 0x40
  peStub.write('PE\0\0', 0x40, 'ascii');
  fs.writeFileSync(paths.uiAccessExePath, peStub);
  const sourceSha256 = computeUiAccessHash(paths.badgeHostSourcePath, paths.badgeHostManifestPath);
  const exeSha256 = computeSourceHash(paths.uiAccessExePath);
  fs.writeFileSync(paths.uiAccessHashPath, sourceSha256 + '\n', 'utf8');
  fs.writeFileSync(
    paths.uiAccessMetaPath,
    JSON.stringify({ schema: 1, certThumbprint: thumbprint, sourceSha256, exeSha256 }) + '\n',
    'utf8'
  );
  return { sourceSha256, exeSha256 };
}

test('computeUiAccessHash and getUiAccessStatus verify PE header, binary hash, manifest hash, and signer', (t) => {
  const paths = makeTempPaths(t);
  const validSig = () => ({ status: 'Valid', thumbprint: FAKE_THUMBPRINT });
  const wrongSigner = () => ({ status: 'Valid', thumbprint: '1111111111111111111111111111111111111111' });

  assert.equal(isUiAccessBinaryReady(paths, { platform: 'linux' }), false);
  assert.deepEqual(getUiAccessStatus(paths, { platform: 'win32' }), {
    supported: true,
    installed: false,
    upToDate: false,
  });

  // Plain text and bare 64-byte MZ stub without valid PE header must be rejected
  fs.writeFileSync(paths.uiAccessExePath, 'not-a-pe-executable', 'utf8');
  const hash1 = computeUiAccessHash(paths.badgeHostSourcePath, paths.badgeHostManifestPath);
  fs.writeFileSync(paths.uiAccessHashPath, hash1 + '\n', 'utf8');
  assert.equal(isUiAccessBinaryReady(paths, { platform: 'win32', verifySignatureImpl: validSig }), false);

  const bareMz = Buffer.concat([Buffer.from('MZ', 'ascii'), Buffer.alloc(62, 0)]);
  fs.writeFileSync(paths.uiAccessExePath, bareMz);
  fs.writeFileSync(
    paths.uiAccessMetaPath,
    JSON.stringify({ schema: 1, certThumbprint: FAKE_THUMBPRINT, sourceSha256: hash1, exeSha256: computeSourceHash(paths.uiAccessExePath) }) + '\n',
    'utf8'
  );
  assert.equal(isUiAccessBinaryReady(paths, { platform: 'win32', verifySignatureImpl: validSig }), false);

  // Valid PE + matching meta + matching signer passes
  seedValidUiAccessArtifact(paths);
  assert.equal(isUiAccessBinaryReady(paths, { platform: 'win32', verifySignatureImpl: validSig }), true);

  // Mismatched signer thumbprint is rejected
  assert.equal(isUiAccessBinaryReady(paths, { platform: 'win32', verifySignatureImpl: wrongSigner }), false);

  // Tampered EXE bytes fail exeSha256 verification
  fs.appendFileSync(paths.uiAccessExePath, Buffer.from([1, 2, 3, 4]));
  assert.equal(isUiAccessBinaryReady(paths, { platform: 'win32', verifySignatureImpl: validSig }), false);

  // Manifest change invalidates source hash
  seedValidUiAccessArtifact(paths);
  fs.writeFileSync(paths.badgeHostManifestPath, '<assembly uiAccess="true" v="2" />\n', 'utf8');
  const hash2 = computeUiAccessHash(paths.badgeHostSourcePath, paths.badgeHostManifestPath);
  assert.notEqual(hash1, hash2);
  assert.equal(isUiAccessBinaryReady(paths, { platform: 'win32', verifySignatureImpl: validSig }), false);
});

test('BadgeHostBridge authenticates Named Pipe handshake, ignores invalid JSON null, and shuts down cleanly', { skip: process.platform !== 'win32', timeout: 5000 }, async (t) => {
  const paths = makeTempPaths(t);
  seedValidUiAccessArtifact(paths);
  const validSig = () => ({ status: 'Valid', thumbprint: FAKE_THUMBPRINT });

  const received = [];
  let readyInfo;
  let clientSocket;
  const quitSeen = new Promise((resolve, reject) => {
    const failTimer = setTimeout(() => reject(new Error('Timed out waiting for pipe quit')), 3500);
    t.after(() => clearTimeout(failTimer));

    const bridge = new BadgeHostBridge({
      paths,
      platform: 'win32',
      verifySignatureImpl: validSig,
      onReady: (info) => {
        readyInfo = info;
      },
      spawn: (_cmd, _args, opts) => {
        const pipeName = opts?.env?.AGY_LAUNCH_PIPE;
        const tokenFile = opts?.env?.AGY_LAUNCH_TOKEN_FILE;
        assert.ok(pipeName, 'Expected AGY_LAUNCH_PIPE env var');
        assert.ok(tokenFile && fs.existsSync(tokenFile), 'Expected handshake token file');
        const token = fs.readFileSync(tokenFile, 'utf8').trim();
        fs.unlinkSync(tokenFile);

        const pipePath = `\\\\.\\pipe\\${pipeName}`;
        clientSocket = net.connect(pipePath, () => {
          // Valid JSON null must not throw before or after handshake
          clientSocket.write('null\n');
          clientSocket.write(JSON.stringify({ type: 'ready', pid: 4242, uiAccess: true, token }) + '\n');
          clientSocket.write('null\n');
        });
        let buf = '';
        clientSocket.setEncoding('utf8');
        clientSocket.on('data', (chunk) => {
          buf += chunk;
          let idx = buf.indexOf('\n');
          while (idx >= 0) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (line) {
              const msg = JSON.parse(line);
              received.push(msg);
              if (msg.cmd === 'quit') {
                clearTimeout(failTimer);
                resolve();
              }
            }
            idx = buf.indexOf('\n');
          }
        });

        const fakeLauncher = new EventEmitter();
        fakeLauncher.unref = () => {};
        return fakeLauncher;
      },
    });
    t.after(() => {
      bridge.dispose();
      clientSocket?.destroy();
    });

    assert.equal(bridge.start(), true);
    setTimeout(() => {
      bridge.setBadge({ count: 3, style: 'accent', mode: 'top-right' });
      setTimeout(() => bridge.dispose(), 80);
    }, 120);
  });

  await quitSeen;
  assert.deepEqual(readyInfo, { pid: 4242, uiAccess: true });
  assert.ok(received.some((m) => m.cmd === 'set' && m.count === 3));
  assert.ok(received.some((m) => m.cmd === 'quit'));
});

test('BadgeHostBridge rejects unauthenticated pipe client and falls back to portable mode', { skip: process.platform !== 'win32', timeout: 5000 }, async (t) => {
  const paths = makeTempPaths(t);
  seedValidUiAccessArtifact(paths);
  const validSig = () => ({ status: 'Valid', thumbprint: FAKE_THUMBPRINT });

  let rogueSocket;
  const fellBack = new Promise((resolve, reject) => {
    const failTimer = setTimeout(() => reject(new Error('Timed out waiting for fallback')), 3500);
    t.after(() => clearTimeout(failTimer));

    const bridge = new BadgeHostBridge({
      paths,
      platform: 'win32',
      verifySignatureImpl: validSig,
      uiAccessConnectTimeoutMs: 1000,
      spawn: (_cmd, _args, opts) => {
        const pipePath = `\\\\.\\pipe\\${opts.env.AGY_LAUNCH_PIPE}`;
        rogueSocket = net.connect(pipePath, () => {
          rogueSocket.write(JSON.stringify({ type: 'ready', pid: 9999, uiAccess: true, token: 'wrong-token' }) + '\n');
        });
        const fakeLauncher = new EventEmitter();
        fakeLauncher.unref = () => {};
        return fakeLauncher;
      },
    });
    bridge._startPortable = () => {
      clearTimeout(failTimer);
      resolve(true);
      return true;
    };
    t.after(() => {
      bridge.dispose();
      rogueSocket?.destroy();
    });
    bridge.start();
  });

  assert.equal(await fellBack, true);
});

test('BadgeHostBridge falls back to portable mode when UIAccess handshake times out', { skip: process.platform !== 'win32', timeout: 5000 }, async (t) => {
  const paths = makeTempPaths(t);
  seedValidUiAccessArtifact(paths);
  const validSig = () => ({ status: 'Valid', thumbprint: FAKE_THUMBPRINT });

  const portableFallback = new Promise((resolve, reject) => {
    const failTimer = setTimeout(() => reject(new Error('Timed out waiting for timeout fallback')), 3000);
    t.after(() => clearTimeout(failTimer));

    const bridge = new BadgeHostBridge({
      paths,
      platform: 'win32',
      verifySignatureImpl: validSig,
      uiAccessConnectTimeoutMs: 80,
      spawn: () => {
        const fakeLauncher = new EventEmitter();
        fakeLauncher.unref = () => {};
        return fakeLauncher;
      },
    });
    bridge._startPortable = () => {
      clearTimeout(failTimer);
      resolve(true);
      return true;
    };
    t.after(() => bridge.dispose());
    bridge.start();
  });

  assert.equal(await portableFallback, true);
});

test('BadgeHostBridge triggers onExhausted during rapid ready-then-crash loops', { skip: process.platform !== 'win32', timeout: 5000 }, async (t) => {
  const paths = makeTempPaths(t);
  let exhaustedReason = '';
  const bridge = new BadgeHostBridge({
    paths,
    platform: 'win32',
    preferUiAccess: false,
    stableResetMs: 5000,
    onExhausted: (reason) => { exhaustedReason = reason; },
  });
  t.after(() => bridge.dispose());

  // Simulate 6 rapid ready->disconnect cycles before stableResetMs elapses
  for (let i = 0; i < 6; i += 1) {
    bridge._handleMessage(JSON.stringify({ type: 'ready', pid: 1000 + i, uiAccess: false }));
    if (bridge.restartTimer) {
      clearTimeout(bridge.restartTimer);
      bridge.restartTimer = undefined;
    }
    bridge._scheduleRestart(`crash-${i}`);
  }
  assert.equal(exhaustedReason, 'crash-5');
});

test('install-uiaccess.ps1 helper functions preserve HashSet for 0, 1, and 2 thumbprints and validate install-meta ownership', { skip: process.platform !== 'win32' }, (t) => {
  const scriptPath = path.resolve('scripts', 'native', 'install-uiaccess.ps1');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ps1-helper-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const badMeta = path.join(tmpDir, 'bad.json');
  const goodMeta = path.join(tmpDir, 'good.json');
  fs.writeFileSync(badMeta, JSON.stringify({ schema: 1 }) + '\n', 'utf8');
  fs.writeFileSync(
    goodMeta,
    JSON.stringify({
      schema: 1,
      certSubject: 'CN=AgyReminder Local UIAccess',
      certThumbprint: FAKE_THUMBPRINT,
      ownedThumbprints: [FAKE_THUMBPRINT, '1111111111111111111111111111111111111111'],
    }) + '\n',
    'utf8'
  );

  const psCmd = `
$ErrorActionPreference = 'Stop'
$src = Get-Content -LiteralPath $env:TEST_PS1 -Raw -Encoding utf8
$tokens = $null; $errs = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput($src, [ref]$tokens, [ref]$errs)
if ($errs.Count -gt 0) { throw 'parse error' }
$CertSubject = 'CN=AgyReminder Local UIAccess'
foreach ($fn in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and ($n.Name -eq 'Read-InstallMeta' -or $n.Name -eq 'Get-OwnedThumbprintsFromMeta') }, $true)) {
  Invoke-Expression $fn.Extent.Text
}
$mBad = Read-InstallMeta -MetaPath $env:TEST_BAD
$mGood = Read-InstallMeta -MetaPath $env:TEST_GOOD
$s0 = Get-OwnedThumbprintsFromMeta -Meta $null
[void]$s0.Add('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
$s1 = Get-OwnedThumbprintsFromMeta -Meta ([pscustomobject]@{ certThumbprint = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB' })
[void]$s1.Add('CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC')
$s2 = Get-OwnedThumbprintsFromMeta -Meta $mGood
[void]$s2.Add('DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD')
@{
  badNull = ($null -eq $mBad)
  goodOk = ($null -ne $mGood)
  c0 = $s0.Count
  c1 = $s1.Count
  c2 = $s2.Count
} | ConvertTo-Json -Compress
`;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...process.env, TEST_PS1: scriptPath, TEST_BAD: badMeta, TEST_GOOD: goodMeta },
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const out = JSON.parse(res.stdout.trim());
  assert.deepEqual(out, { badNull: true, goodOk: true, c0: 1, c1: 2, c2: 3 });
});
