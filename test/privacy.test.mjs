import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sanitizeHookPayload } from '../scripts/hook.mjs';
import { BadgeHostBridge } from '../scripts/lib/badge-bridge.mjs';
import { WindowsToastMonitor } from '../scripts/lib/toast-monitor.mjs';
import { runWatcher } from '../scripts/watcher.mjs';
import { ReminderState } from '../scripts/lib/state.mjs';
import { ConversationSummaryReader } from '../scripts/lib/summary-monitor.mjs';
import { WATCHER_VERSION, resolvePaths, appendJsonLine, drainQueue } from '../scripts/lib/paths.mjs';

const marker = 'PRIVATE_FIXTURE';
const title = marker + ' Customer Roadmap';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-privacy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, PLUGIN_DATA: dir, PLUGIN_ROOT: dir, USERPROFILE: dir, LOCALAPPDATA: dir };
  const paths = resolvePaths(env);
  fs.writeFileSync(path.join(dir, 'plugin.json'), '{}');
  const run = (args, input = {}) => {
    const result = spawnSync(process.execPath, args, {
      env, windowsHide: true, timeout: 8000, encoding: 'utf8', input: JSON.stringify(input),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!result.stdout.includes(marker) && !result.stdout.includes(JSON.stringify(dir).slice(1, -1)));
    return JSON.parse(result.stdout);
  };
  return { paths, run };
}

function toolEvent(id, command, hookEventName = 'PreToolUse') {
  return {
    hookEventName, conversationId: marker + id,
    toolCall: { id: 'call-' + marker + id, name: 'run_command', args: { CommandLine: command } },
  };
}

test('actual hook queue never contains raw arguments, tool names, IDs or arbitrary metadata', t => {
  const { paths, run } = fixture(t);
  fs.writeFileSync(paths.watcherMetaPath, JSON.stringify({ pid: process.pid, version: WATCHER_VERSION }));
  const payload = toolEvent('A', 'demo --token ' + marker);
  payload.toolCall.name = marker;
  payload.toolCall.args = {
    ...payload.toolCall.args, commandLine: marker, command: marker, Path: marker, path: marker,
    url: 'https://example.invalid/?sig=' + marker, Url: marker, file_path: marker, ServerName: marker,
    ToolName: marker, Content: marker, ArtifactMetadata: { Summary: marker },
  };
  Object.assign(payload, { rootConversationId: marker, stepIdx: { body: marker },
    terminationReason: marker, invocationNum: marker, fullyIdle: marker, result: marker });
  for (const hookEventName of ['PreToolUse', 'PostToolUse']) {
    run(['scripts/hook.mjs', hookEventName], { ...payload, hookEventName });
  }
  const jsonl = fs.readFileSync(paths.eventsPath, 'utf8');
  assert.doesNotMatch(jsonl, /PRIVATE_FIXTURE|--token|example\.invalid|CommandLine|ServerName/);
  const [before, after] = jsonl.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(before.conversationId, after.conversationId);
  assert.equal(before.toolCall.id, after.toolCall.id);
  assert.ok(before.toolCall.match);
  assert.deepEqual(Object.keys(after.toolCall), ['id']);
  fs.writeFileSync(paths.configPath, '{"enabled":false}');
  assert.deepEqual(run(['scripts/hook.mjs', 'PreToolUse'], payload), { decision: 'allow' });
  assert.equal(fs.readFileSync(paths.eventsPath, 'utf8'), jsonl);
});

test('fingerprints distinguish concurrent tools and preserve PostToolUse after a restart', () => {
  const state = new ReminderState();
  const first = toolEvent('A', 'demo --token ' + marker);
  const second = toolEvent('B', 'another task');
  const a = sanitizeHookPayload(first);
  const b = sanitizeHookPayload(second);
  state.handleHookEvent(a, 1000);
  state.handleHookEvent(b, 1100);
  state.handleToastNotification({ kind: 'permission', id: 23, body: 'Approve: DEMO   --token ' + marker + '?' }, 1200);
  const snapshot = state.getSnapshot();
  assert.equal(snapshot.permissionCount, 1);
  assert.deepEqual(Object.keys(snapshot.conversations), [a.conversationId]);
  assert.ok(!JSON.stringify(snapshot).includes(marker));
  const restored = new ReminderState();
  assert.ok(restored.restoreFromSnapshot(snapshot));
  restored.handleHookEvent(sanitizeHookPayload({ ...second, hookEventName: 'PostToolUse' }));
  assert.equal(restored.totalCount, 1);
  restored.handleHookEvent(sanitizeHookPayload({ ...first, hookEventName: 'PostToolUse' }));
  assert.equal(restored.totalCount, 0);
});

test('summary reader and hooks agree on opaque parent IDs, deduplication and truncated title clearing', t => {
  const { paths } = fixture(t);
  const reader = new ConversationSummaryReader({ dbPath: path.join(paths.pluginRoot, 'plugin.json') });
  reader._getDatabaseSync = () => class {
    prepare() {
      return { all: () => [
        { conversation_id: marker, title },
        { conversation_id: 'child', title: 'Child', parent_conversation_id: marker, nesting_depth: 1 },
      ] };
    }
    close() {}
  };
  const options = { lookupConversationById: id => reader.lookupById(id),
    findConversationByTitle: value => reader.findByTitle(value) };
  const state = new ReminderState(options);
  const stop = id => sanitizeHookPayload({ hookEventName: 'Stop', conversationId: id });
  state.handleHookEvent(stop('child'));
  assert.equal(state.totalCount, 0);
  state.handleHookEvent(stop(marker));
  state.handleToastNotification({ kind: 'complete', id: 99, conversationTitle: title });
  assert.equal(state.totalCount, 1);
  const snapshot = state.getSnapshot();
  assert.ok(!JSON.stringify(snapshot).includes(marker));
  const restored = new ReminderState(options);
  restored.restoreFromSnapshot(snapshot);
  restored.handleWindowState({ focused: true, foregroundTitle: title.slice(0, 20) + '...' });
  assert.equal(restored.totalCount, 0);
  assert.ok(!JSON.stringify(restored.getSnapshot()).includes(marker));
});

test('title-only toasts survive a restart without persisting their titles or object keys', () => {
  const state = new ReminderState();
  state.handleToastNotification({ kind: 'complete', id: 7, conversationTitle: title });
  const snapshot = state.getSnapshot();
  assert.ok(!JSON.stringify(snapshot).includes(marker));
  const restored = new ReminderState();
  restored.restoreFromSnapshot(snapshot);
  assert.equal(restored.totalCount, 1);
  restored.handleWindowState({ focused: true, foregroundTitle: title + ' - demo - Antigravity' });
  assert.equal(restored.totalCount, 0);
});

test('interactive event metadata, new turns, and canceled stops work after sanitizing', () => {
  const state = new ReminderState();
  for (const name of ['ask_question', 'write_file', 'edit_file']) {
    const event = toolEvent(name, marker);
    event.toolCall.name = name;
    event.toolCall.args.ArtifactMetadata = { RequestFeedback: true, Summary: marker };
    state.handleHookEvent(sanitizeHookPayload(event));
    assert.equal(state.totalCount, 1);
    state.handleHookEvent(sanitizeHookPayload({ ...event, hookEventName: 'PreInvocation', invocationNum: 0 }));
    state.handleHookEvent(sanitizeHookPayload({ ...event, hookEventName: 'Stop', terminationReason: 'USER_CANCELED' }));
    assert.equal(state.totalCount, 0);
  }
});

test('status protects even legacy data and purge is scoped, repeatable and keeps settings', t => {
  const { paths, run } = fixture(t);
  const cli = cmd => run(['scripts/cli.mjs', cmd]);
  fs.writeFileSync(paths.statePath, JSON.stringify({
    conversations: { [marker]: { title } }, totalCount: 3, lastEventSummary: marker,
    windowState: { foregroundTitle: title }, permissionCount: 1, effectiveBadgeCount: 3,
  }));
  fs.writeFileSync(paths.watcherMetaPath, JSON.stringify({ pid: process.pid, pluginRoot: marker, pluginData: marker }));
  const status = cli('status');
  assert.equal(status.state.totalCount, 3);
  assert.equal(status.watcherRunning, true);
  assert.equal(status.state.conversations, undefined);
  fs.unlinkSync(paths.watcherMetaPath);
  const unrelated = path.join(paths.pluginData, 'keep.txt');
  fs.writeFileSync(unrelated, marker);
  fs.writeFileSync(paths.configPath, '{"badgeStyle":"classic"}');
  const history = [paths.eventsPath, paths.controlPath, paths.logPath, paths.eventsPath + '.processing',
    paths.statePath + '.123.456.tmp', paths.watcherMetaPath + '.123.456.tmp'];
  for (const file of history) fs.writeFileSync(file, marker);
  assert.ok(cli('clear').cleared);
  assert.ok(fs.existsSync(paths.logPath));
  assert.ok(!fs.existsSync(paths.statePath));
  fs.writeFileSync(paths.statePath, marker);
  for (let i = 0; i < 2; i++) assert.ok(cli('purge').purged);
  for (const file of [...history, paths.statePath]) assert.ok(!fs.existsSync(file));
  assert.equal(fs.readFileSync(unrelated, 'utf8'), marker);
  assert.equal(cli('config').badgeStyle, 'classic');
});

test('queue consumption removes processed records, preserves concurrent appends, and handles partial tails without duplicates', t => {
  const { paths } = fixture(t);
  const received = [];
  appendJsonLine(paths.eventsPath, { id: 1 });
  drainQueue(paths.eventsPath, event => {
    received.push(event.id);
    if (event.id === 1) appendJsonLine(paths.eventsPath, { id: 2 });
  });
  drainQueue(paths.eventsPath, event => received.push(event.id));
  assert.deepEqual(received, [1, 2]);
  assert.ok(!fs.existsSync(paths.eventsPath));
  assert.ok(!fs.existsSync(paths.eventsPath + '.processing'));

  // Split partial tail write must neither duplicate earlier records nor lose the trailing record
  const partialBatch = paths.eventsPath + '.processing';
  const splitReceived = [];
  fs.writeFileSync(partialBatch, '{"id":10}\n{"id":11}', 'utf8');
  drainQueue(paths.eventsPath, event => splitReceived.push(event.id));
  assert.deepEqual(splitReceived, [10]);
  assert.ok(fs.existsSync(partialBatch));
  fs.appendFileSync(partialBatch, '\n', 'utf8');
  drainQueue(paths.eventsPath, event => splitReceived.push(event.id));
  assert.deepEqual(splitReceived, [10, 11]);
  assert.ok(!fs.existsSync(partialBatch));

  // Transient EBUSY on unlink must keep offset and not replay already-consumed records
  const busyReceived = [];
  fs.writeFileSync(partialBatch, '{"id":20}\n', 'utf8');
  let failOnce = true;
  const realUnlink = fs.unlinkSync;
  t.mock.method(fs, 'unlinkSync', (p) => {
    if (failOnce && p === partialBatch) {
      failOnce = false;
      const err = new Error('busy');
      err.code = 'EBUSY';
      throw err;
    }
    return realUnlink(p);
  });
  drainQueue(paths.eventsPath, event => busyReceived.push(event.id));
  drainQueue(paths.eventsPath, event => busyReceived.push(event.id));
  assert.deepEqual(busyReceived, [20]);
  assert.ok(!fs.existsSync(partialBatch));
  assert.ok(!fs.existsSync(paths.eventsPath + '.lock'));
});

test('clipped prompts use unique fingerprints and avoid guessing between shared prefixes', () => {
  const state = new ReminderState();
  const line = 'unique fixture for a long command --token ' + marker;
  const first = sanitizeHookPayload(toolEvent('A', line));
  const second = sanitizeHookPayload(toolEvent('B', 'something else entirely --token ' + marker));
  state.handleHookEvent(first);
  state.handleHookEvent(second);
  state.handleToastNotification({ id: 50, kind: 'permission', body: line.slice(0, 24) + '…' });
  assert.deepEqual(Object.keys(state.getSnapshot().conversations), [first.conversationId]);
  state.clearAll();
  state.handleHookEvent(sanitizeHookPayload(toolEvent('C', line + '-other')));
  state.handleToastNotification({ id: 51, kind: 'permission', body: line.slice(0, 24) + '…' });
  assert.match(Object.keys(state.getSnapshot().conversations)[0], /^pending-permission:/);
});

test('watcher migrates legacy files, suspends all readers, and resumes without retaining titles', t => {
  const { paths } = fixture(t);
  for (const key of ['PLUGIN_ROOT', 'PLUGIN_DATA', 'LOCALAPPDATA', 'USERPROFILE']) {
    const old = process.env[key];
    process.env[key] = paths.pluginData;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const timers = new Map();
  t.mock.method(globalThis, 'setInterval', (callback, ms) => {
    timers.set(ms, callback);
    return callback;
  });
  t.mock.method(globalThis, 'clearInterval', () => {});
  t.mock.method(globalThis, 'setTimeout', () => ({ unref() {} }));
  const handlers = new Set(['uncaughtException', 'SIGTERM', 'SIGINT']);
  const on = process.on;
  t.mock.method(process, 'on', function (event, callback) {
    return handlers.has(event) ? this : on.call(this, event, callback);
  });
  let host, toast;
  const starts = t.mock.method(BadgeHostBridge.prototype, 'start', function () { host = this; });
  const stops = t.mock.method(BadgeHostBridge.prototype, 'dispose', () => {});
  const polls = t.mock.method(WindowsToastMonitor.prototype, 'poll', function () { toast = this; });
  const refresh = t.mock.method(ConversationSummaryReader.prototype, 'refresh', () => {});
  const read = file => fs.readFileSync(file, 'utf8');
  const snapshot = () => JSON.parse(read(paths.statePath));
  const checkFiles = () => {
    for (const file of [paths.statePath, paths.logPath, paths.watcherMetaPath]) {
      assert.ok(!read(file).includes(marker));
      assert.ok(!read(file).includes(JSON.stringify(paths.pluginData).slice(1, -1)));
    }
  };
  fs.writeFileSync(paths.logPath, marker);
  fs.writeFileSync(paths.statePath, JSON.stringify({
    updatedAt: new Date().toISOString(), conversations: { [marker]: { title, items: [{ id: marker, kind: 'complete' }] } },
  }));
  appendJsonLine(paths.eventsPath, { ...toolEvent('old', marker), ts: Date.now() });
  runWatcher([]);
  assert.equal(snapshot().totalCount, 1);
  assert.equal(snapshot().inFlightToolCount, 1);
  checkFiles();
  host.onWindowState({ agyRunning: true, focused: true, foregroundTitle: title });
  assert.equal(snapshot().totalCount, 0);
  host.onWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });
  toast.onToast({ id: 21, kind: 'complete', title, conversationTitle: marker + '-toast' });
  assert.equal(snapshot().totalCount, 1);
  checkFiles();

  const tick = () => timers.get(500)();
  const toggle = enabled => {
    fs.writeFileSync(paths.configPath, JSON.stringify({ enabled }));
    appendJsonLine(paths.controlPath, { cmd: 'reload-config' });
    tick();
  };
  toggle(false);
  assert.equal(stops.mock.callCount(), 1);
  assert.equal(snapshot().effectiveBadgeCount, 0);
  const before = read(paths.statePath);
  const calls = [polls.mock.callCount(), refresh.mock.callCount()];
  host.onWindowState({ agyRunning: true, focused: true, foregroundTitle: marker });
  toast.onToast({ id: 22, kind: 'complete', title, conversationTitle: marker + '-disabled' });
  tick();
  assert.equal(read(paths.statePath), before);
  assert.deepEqual([polls.mock.callCount(), refresh.mock.callCount()], calls);
  toggle(true);
  assert.equal(starts.mock.callCount(), 2);
  assert.equal(snapshot().effectiveBadgeCount, 1);
  checkFiles();
  appendJsonLine(paths.controlPath, { cmd: 'shutdown' });
  tick();
  assert.ok(!fs.existsSync(paths.watcherMetaPath));
});
