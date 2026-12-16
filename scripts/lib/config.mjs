import { readJsonSafe, writeJsonAtomic } from './paths.mjs';

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  badgeMode: 'top-right',
  badgeStyle: 'accent',
  badgeOpacity: 0.5,
  showTrayIcon: true,
  showFloatingPill: true,
  floatingPillCorner: 'bottom-right',
  clearMode: 'window-focus',
  maxTaskbarCount: 99,
  pollIntervalMs: 500,
  countTaskComplete: true,
  countPermissionRequest: true,
  countUserQuestion: true,
  ignoreSubagents: true,
  badgeColor: '#4285F4',
});

export const VALID_BADGE_MODES = new Set(['top-right', 'native-overlay']);
export const VALID_BADGE_STYLES = new Set(['fluent', 'minimal', 'accent', 'classic']);
export const VALID_CLEAR_MODES = new Set(['active-conversation', 'window-focus']);
export const VALID_PILL_CORNERS = new Set(['bottom-right', 'top-right', 'bottom-left']);

export function normalizeConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};

  const badgeMode = VALID_BADGE_MODES.has(input.badgeMode)
    ? input.badgeMode
    : DEFAULT_CONFIG.badgeMode;

  const badgeStyle = VALID_BADGE_STYLES.has(input.badgeStyle)
    ? input.badgeStyle
    : DEFAULT_CONFIG.badgeStyle;

  const floatingPillCorner = VALID_PILL_CORNERS.has(input.floatingPillCorner)
    ? input.floatingPillCorner
    : DEFAULT_CONFIG.floatingPillCorner;

  const clearMode = VALID_CLEAR_MODES.has(input.clearMode)
    ? input.clearMode
    : DEFAULT_CONFIG.clearMode;

  const maxTaskbarCount = clampInt(
    input.maxTaskbarCount,
    1,
    999,
    DEFAULT_CONFIG.maxTaskbarCount
  );

  const pollIntervalMs = clampInt(
    input.pollIntervalMs,
    200,
    10000,
    DEFAULT_CONFIG.pollIntervalMs
  );

  const badgeOpacity = clampFloat(
    input.badgeOpacity,
    0.3,
    1.0,
    DEFAULT_CONFIG.badgeOpacity
  );

  const badgeColor =
    typeof input.badgeColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(input.badgeColor.trim())
      ? input.badgeColor.trim().toUpperCase()
      : DEFAULT_CONFIG.badgeColor;

  return {
    enabled: input.enabled !== false,
    badgeMode,
    badgeStyle,
    badgeOpacity,
    showTrayIcon: input.showTrayIcon !== false,
    showFloatingPill: input.showFloatingPill !== false,
    floatingPillCorner,
    clearMode,
    maxTaskbarCount,
    pollIntervalMs,
    countTaskComplete: input.countTaskComplete !== false,
    countPermissionRequest: input.countPermissionRequest !== false,
    countUserQuestion: input.countUserQuestion !== false,
    ignoreSubagents: input.ignoreSubagents !== false,
    badgeColor,
  };
}

export function loadConfig(configPath) {
  const raw = readJsonSafe(configPath, {});
  return normalizeConfig(raw);
}

export function saveConfig(configPath, partialOrFull) {
  const current = loadConfig(configPath);
  const merged = normalizeConfig({ ...current, ...partialOrFull });
  writeJsonAtomic(configPath, merged);
  return merged;
}

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  const rounded = Math.floor(num);
  return Math.min(max, Math.max(min, rounded));
}

function clampFloat(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  const clamped = Math.min(max, Math.max(min, num));
  return Math.round(clamped * 100) / 100;
}
