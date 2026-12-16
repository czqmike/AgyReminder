import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildHookResponse, sanitizeHookPayload } from '../scripts/hook.mjs';

test('buildHookResponse returns explicit allow decision for PreToolUse and empty object otherwise', () => {
  assert.deepEqual(buildHookResponse('PreToolUse'), { decision: 'allow' });
  assert.deepEqual(buildHookResponse('PostToolUse'), {});
  assert.deepEqual(buildHookResponse('Stop'), {});
  assert.deepEqual(buildHookResponse('SessionStart'), {});
  assert.deepEqual(buildHookResponse('PreInvocation'), {});
});

test('sanitizeHookPayload strips sensitive/large bodies while preserving correlation fields', () => {
  const out = sanitizeHookPayload({
    hookEventName: 'PreToolUse',
    conversationId: 'c1',
    rootConversationId: 'r1',
    stepIdx: 7,
    toolCall: {
      id: 't1',
      name: 'write_file',
      args: {
        Path: path.join(os.tmpdir(), 'sample-repo', 'plan.md'),
        Content: 'VERY SECRET LARGE FILE CONTENT',
        ArtifactMetadata: { RequestFeedback: true, Summary: 'secret' },
      },
    },
    result: 'DO NOT PERSIST',
  });

  assert.equal(out.hookEventName, 'PreToolUse');
  assert.match(out.conversationId, /^conv:[a-f0-9]{64}$/);
  assert.notEqual(out.rootConversationId, out.conversationId);
  assert.match(out.toolCall.id, /^tool:[a-f0-9]{64}$/);
  assert.equal(out.toolCall.args, undefined);
  assert.equal(out.toolCall.interactive, true);
  assert.ok(out.toolCall.match.digest);
  assert.doesNotMatch(JSON.stringify(out), /plan\.md|secret|DO NOT PERSIST/i);
  assert.equal(out.result, undefined);
});

test('hook.mjs PreToolUse always outputs decision allow even when disabled or malformed', () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'taskbar-reminder-hook-'));
  try {
    fs.writeFileSync(path.join(tmpData, 'config.json'), JSON.stringify({ enabled: false }), 'utf8');
    const hookScript = path.resolve('scripts', 'hook.mjs');

    const resPre = spawnSync(process.execPath, [hookScript, 'PreToolUse'], {
      input: JSON.stringify({
        hookEventName: 'PreToolUse',
        conversationId: 'conv-test',
        toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'echo hi' } },
      }),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: tmpData },
      windowsHide: true,
    });
    assert.equal(resPre.status, 0);
    assert.deepEqual(JSON.parse(resPre.stdout.trim()), { decision: 'allow' });

    const resBad = spawnSync(process.execPath, [hookScript, 'PreToolUse'], {
      input: '{not valid json',
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: tmpData },
      windowsHide: true,
    });
    assert.equal(resBad.status, 0);
    assert.deepEqual(JSON.parse(resBad.stdout.trim()), { decision: 'allow' });

    const resConflict = spawnSync(process.execPath, [hookScript, 'PreToolUse'], {
      input: JSON.stringify({ hookEventName: 'Stop', conversationId: 'conv-test' }),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: tmpData },
      windowsHide: true,
    });
    assert.equal(resConflict.status, 0);
    assert.deepEqual(JSON.parse(resConflict.stdout.trim()), { decision: 'allow' });

    const resUnknown = spawnSync(process.execPath, [hookScript, 'PreToolUse'], {
      input: JSON.stringify({ hookEventName: 'UnknownEvent', conversationId: 'conv-test' }),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: tmpData },
      windowsHide: true,
    });
    assert.equal(resUnknown.status, 0);
    assert.deepEqual(JSON.parse(resUnknown.stdout.trim()), { decision: 'allow' });

    const resStop = spawnSync(process.execPath, [hookScript, 'Stop'], {
      input: JSON.stringify({
        hookEventName: 'Stop',
        conversationId: 'conv-test',
        rootConversationId: 'conv-test',
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
      }),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: tmpData },
      windowsHide: true,
    });
    assert.equal(resStop.status, 0);
    assert.deepEqual(JSON.parse(resStop.stdout.trim()), {});

    const resStopConflict = spawnSync(process.execPath, [hookScript, 'Stop'], {
      input: JSON.stringify({ hookEventName: 'PreToolUse', conversationId: 'conv-test' }),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: tmpData },
      windowsHide: true,
    });
    assert.equal(resStopConflict.status, 0);
    assert.deepEqual(JSON.parse(resStopConflict.stdout.trim()), {});
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
