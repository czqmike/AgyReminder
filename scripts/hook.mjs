import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { loadConfig } from './lib/config.mjs';
import { appendJsonLine, readJsonSafe, resolvePaths, isPluginEnabledInGlobalConfig, WATCHER_VERSION } from './lib/paths.mjs';
import { fileURLToPath } from 'node:url';
import { tag, fingerprint } from './lib/privacy.mjs';
import { extractToolSummary, isArtifactFeedbackRequest } from './lib/state.mjs';

const EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop']);
const STOP_REASONS = new Set([
  'NO_TOOL_CALL',
  'COMPLETED',
  'END_TURN',
  'STOP',
  'USER_CANCELED',
  'ERROR',
  'MAX_TOKEN_BUDGET_EXCEEDED',
  'ABORTED',
]);

export function sanitizeHookPayload(rawPayload, fallbackEventName = '') {
  const input = rawPayload || {};
  const event = EVENTS.has(fallbackEventName) ? fallbackEventName : input.hookEventName;
  const out = {
    schema: 2,
    ts: Date.now(),
    hookEventName: EVENTS.has(event) ? event : '',
    conversationId: tag('conv', input.conversationId),
    rootConversationId: tag('conv', input.rootConversationId),
  };
  if (event === 'PreInvocation' && Number.isSafeInteger(Number(input.invocationNum))) {
    out.invocationNum = Number(input.invocationNum);
  }
  if (event === 'Stop') {
    if (Number.isSafeInteger(input.executionNum)) out.executionNum = input.executionNum;
    if (typeof input.terminationReason === 'string' && STOP_REASONS.has(input.terminationReason)) {
      out.terminationReason = input.terminationReason;
    }
    if (input.fullyIdle === false) out.fullyIdle = false;
  }
  const tool = input.toolCall;
  if (tool && (event === 'PreToolUse' || event === 'PostToolUse')) {
    out.toolCall = { id: tag('tool', tool.id) };
    if (event === 'PreToolUse') {
      if (Number.isSafeInteger(input.stepIdx)) out.stepIdx = input.stepIdx;
      const args = tool.args || {};
      // Only the interaction category crosses the hook boundary, never an
      // arbitrary MCP name, command, URL, path, body or tool result.
      const interactive = tool.name === 'ask_question' || isArtifactFeedbackRequest(tool.name, args);
      if (interactive) out.toolCall.interactive = true;
      out.toolCall.match = fingerprint(extractToolSummary(tool.name, args));
    }
  }
  return out;
}

export function buildHookResponse(hookEventName) {
  // Antigravity requires PreToolUse hooks to emit an explicit "allow" decision;
  // an empty object {} can be treated as a denial on older builds.
  if (hookEventName === 'PreToolUse') {
    return { decision: 'allow' };
  }
  return {};
}

function isProcessAlive(pid) {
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

export function ensureWatcherRunning(paths) {
  const meta = readJsonSafe(paths.watcherMetaPath);
  if (meta?.version === WATCHER_VERSION && isProcessAlive(meta.pid)) {
    return { started: false, pid: meta.pid };
  }

  const watcherScript = path.join(paths.pluginRoot, 'scripts', 'watcher.mjs');
  if (!fs.existsSync(watcherScript)) {
    return { started: false, error: 'watcher.mjs not found' };
  }

  const child = spawn(process.execPath, [watcherScript], {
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
    // Fail open if spawning the background watcher fails asynchronously.
  });
  child.unref();
  return { started: true, pid: child.pid };
}

async function readStdinText() {
  if (process.stdin.isTTY) {
    return '';
  }
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function main() {
  const fallbackEvent = process.argv[2] || '';
  let detectedEvent = fallbackEvent;

  try {
    const rawText = await readStdinText();
    let payload = {};
    if (rawText) {
      try {
        payload = JSON.parse(rawText);
      } catch {
        payload = {};
      }
    }

    if (!EVENTS.has(fallbackEvent) && typeof payload?.hookEventName === 'string' && payload.hookEventName) {
      detectedEvent = payload.hookEventName;
    }

    const paths = resolvePaths();
    const config = loadConfig(paths.configPath);
    if (config.enabled && isPluginEnabledInGlobalConfig(paths)) {
      const record = sanitizeHookPayload(payload, fallbackEvent);
      if (record.hookEventName) {
        appendJsonLine(paths.eventsPath, record);
        ensureWatcherRunning(paths);
      }
    }
  } catch {
    // Hooks must always fail open and never block Antigravity.
  }

  const responseEvent = EVENTS.has(fallbackEvent) ? fallbackEvent : detectedEvent;
  process.stdout.write(JSON.stringify(buildHookResponse(responseEvent)) + '\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
