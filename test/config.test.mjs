import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG, loadConfig, normalizeConfig, saveConfig } from '../scripts/lib/config.mjs';

test('normalizeConfig returns defaults for empty or invalid input', () => {
  assert.deepEqual(normalizeConfig(undefined), DEFAULT_CONFIG);
  assert.deepEqual(
    normalizeConfig({
      badgeMode: 'invalid-mode',
      badgeStyle: 'unknown-style',
      floatingPillCorner: 'middle',
      clearMode: 'unknown',
      maxTaskbarCount: -5,
      pollIntervalMs: 10,
      badgeColor: 'not-a-color',
    }),
    {
      ...DEFAULT_CONFIG,
      maxTaskbarCount: 1,
      pollIntervalMs: 200,
    }
  );
});

test('normalizeConfig clamps upper bounds and preserves valid custom values', () => {
  const cfg = normalizeConfig({
    enabled: false,
    badgeMode: 'native-overlay',
    badgeStyle: 'fluent',
    badgeOpacity: 1.5,
    showTrayIcon: false,
    showFloatingPill: false,
    floatingPillCorner: 'top-right',
    clearMode: 'active-conversation',
    maxTaskbarCount: 5000,
    pollIntervalMs: 999999,
    badgeColor: '#ff5500',
    countTaskComplete: false,
  });

  assert.equal(cfg.enabled, false);
  assert.equal(cfg.badgeMode, 'native-overlay');
  assert.equal(cfg.badgeStyle, 'fluent');
  assert.equal(cfg.badgeOpacity, 1);
  assert.equal(cfg.showTrayIcon, false);
  assert.equal(cfg.showFloatingPill, false);
  assert.equal(cfg.floatingPillCorner, 'top-right');
  assert.equal(cfg.clearMode, 'active-conversation');
  assert.equal(cfg.maxTaskbarCount, 999);
  assert.equal(cfg.pollIntervalMs, 10000);
  assert.equal(cfg.badgeColor, '#FF5500');
  assert.equal(cfg.countTaskComplete, false);
  assert.equal(cfg.countPermissionRequest, true);

  assert.equal(normalizeConfig({ badgeOpacity: 0.05 }).badgeOpacity, 0.3);
  assert.equal(normalizeConfig({ badgeOpacity: 0.5 }).badgeOpacity, 0.5);
});

test('saveConfig and loadConfig persist normalized partial updates', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskbar-reminder-cfg-'));
  try {
    const cfgPath = path.join(dir, 'config.json');
    saveConfig(cfgPath, { badgeMode: 'native-overlay', maxTaskbarCount: 50 });
    const loaded = loadConfig(cfgPath);
    assert.equal(loaded.badgeMode, 'native-overlay');
    assert.equal(loaded.maxTaskbarCount, 50);
    assert.equal(loaded.clearMode, 'window-focus');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
