import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../scripts/lib/config.mjs';
import { ReminderState, matchesWindowTitle } from '../scripts/lib/state.mjs';

test('matchesWindowTitle supports full, project-suffixed, and truncated Antigravity titles', () => {
  assert.equal(matchesWindowTitle('Refactor Auth Flow', 'Refactor Auth Flow - Demo - An...'), true);
  assert.equal(
    matchesWindowTitle('Implement Taskbar Notification Badge', 'Implement Taskbar Notific...'),
    true
  );
  assert.equal(matchesWindowTitle('接口联调与测试汇总', '接口联调与测试汇总 - DemoApp - Ant...'), true);
  assert.equal(matchesWindowTitle('接口联调与测试汇总', 'Refactor Auth Flow - Demo - An...'), false);
  assert.equal(matchesWindowTitle('', 'Refactor Auth Flow - Demo - An...'), false);
});

test('Stop hook counts background completion, ignores subagents and USER_CANCELED, and deduplicates with toast', () => {
  const titles = {
    'conv-a': { conversationId: 'conv-a', title: 'Refactor Auth Flow', parentConversationId: '', nestingDepth: 0 },
    'conv-b': { conversationId: 'conv-b', title: '接口联调与测试汇总', parentConversationId: '', nestingDepth: 0 },
    'sub-1': { conversationId: 'sub-1', title: '', parentConversationId: 'conv-a', nestingDepth: 1 },
  };

  const state = new ReminderState({
    config: { ...DEFAULT_CONFIG, clearMode: 'active-conversation' },
    lookupConversationById: (id) => titles[id],
    findConversationByTitle: (t) => Object.values(titles).find((x) => x.title === t),
  });

  // Focused on Conv A
  state.handleWindowState({ agyRunning: true, focused: true, foregroundTitle: 'Refactor Auth Flow - Demo - An...' });

  // Conv A finishes while visible -> suppressed!
  state.handleHookEvent({ hookEventName: 'Stop', conversationId: 'conv-a', rootConversationId: 'conv-a', terminationReason: 'NO_TOOL_CALL' }, 1000);
  assert.equal(state.totalCount, 0);

  // Subagent finishes -> ignored!
  state.handleHookEvent({ hookEventName: 'Stop', conversationId: 'sub-1', rootConversationId: 'conv-a', terminationReason: 'NO_TOOL_CALL' }, 1100);
  assert.equal(state.totalCount, 0);

  // Conv B canceled -> ignored!
  state.handleHookEvent({ hookEventName: 'Stop', conversationId: 'conv-b', rootConversationId: 'conv-b', terminationReason: 'USER_CANCELED' }, 1200);
  assert.equal(state.totalCount, 0);

  // Conv B finishes while user is looking at Conv A -> +1!
  state.handleHookEvent({ hookEventName: 'Stop', conversationId: 'conv-b', rootConversationId: 'conv-b', terminationReason: 'NO_TOOL_CALL' }, 2000);
  assert.equal(state.totalCount, 1);

  // Toast for Conv B arrives 1 second later -> deduplicated (still 1)!
  state.handleToastNotification({ id: 500, kind: 'complete', conversationTitle: '接口联调与测试汇总' }, 3000);
  assert.equal(state.totalCount, 1);

  // Reverse order: Conv A finishes after user switches away (unfocused), toast arrives first, then Stop hook
  state.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });
  state.handleToastNotification({ id: 501, kind: 'complete', conversationTitle: 'Refactor Auth Flow' }, 5000);
  assert.equal(state.totalCount, 2);
  state.handleHookEvent({ hookEventName: 'Stop', conversationId: 'conv-a', rootConversationId: 'conv-a', terminationReason: 'NO_TOOL_CALL' }, 6000);
  assert.equal(state.totalCount, 2);

  // User returns to Antigravity on Conv A -> clears ONLY Conv A, Conv B remains (count 1)!
  state.handleWindowState({ agyRunning: true, focused: true, foregroundTitle: 'Refactor Auth Flow - Demo - An...' });
  assert.equal(state.totalCount, 1);

  // User clicks Conv B -> clears Conv B (count 0)!
  state.handleWindowState({ agyRunning: true, focused: true, foregroundTitle: '接口联调与测试汇总 - DemoApp - An...' });
  assert.equal(state.totalCount, 0);
});

test('Permission toast correlates with PreToolUse and clears immediately on PostToolUse', () => {
  const titles = {
    'conv-a': { conversationId: 'conv-a', title: 'Refactor Auth Flow', parentConversationId: '', nestingDepth: 0 },
    'conv-b': { conversationId: 'conv-b', title: 'Deploy Script', parentConversationId: '', nestingDepth: 0 },
  };

  const state = new ReminderState({
    config: { ...DEFAULT_CONFIG, clearMode: 'active-conversation' },
    lookupConversationById: (id) => titles[id],
    findConversationByTitle: (t) => Object.values(titles).find((x) => x.title === t),
  });

  // User is viewing Conv A while Conv B runs a command requiring permission
  state.handleWindowState({ agyRunning: true, focused: true, foregroundTitle: 'Refactor Auth Flow - Demo - An...' });
  state.handleHookEvent(
    {
      hookEventName: 'PreToolUse',
      conversationId: 'conv-b',
      rootConversationId: 'conv-b',
      toolCall: { id: 'toolu_99', name: 'run_command', args: { CommandLine: 'npm publish --dry-run' } },
    },
    10_000
  );
  assert.equal(state.totalCount, 0);

  // Antigravity emits permission toast
  state.handleToastNotification(
    {
      id: 900,
      kind: 'permission',
      title: 'Requesting your permission:',
      body: 'npm publish --dry-run',
    },
    10_500
  );
  assert.equal(state.totalCount, 1);
  assert.equal(state.permissionCount, 1);

  // Re-focusing Conv A does NOT clear Conv B's pending permission!
  state.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });
  state.handleWindowState({ agyRunning: true, focused: true, foregroundTitle: 'Refactor Auth Flow - Demo - An...' });
  assert.equal(state.totalCount, 1);

  // Approving tool triggers PostToolUse -> clears immediately!
  state.handleHookEvent(
    {
      hookEventName: 'PostToolUse',
      conversationId: 'conv-b',
      rootConversationId: 'conv-b',
      toolCall: { id: 'toolu_99', name: 'run_command', args: { CommandLine: 'npm publish --dry-run' } },
    },
    15_000
  );
  assert.equal(state.totalCount, 0);
});

test('ask_question and ArtifactMetadata.RequestFeedback count immediately and clear on PostToolUse or PreInvocation', () => {
  const state = new ReminderState({
    config: { ...DEFAULT_CONFIG },
  });
  state.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });

  state.handleHookEvent(
    {
      hookEventName: 'PreToolUse',
      conversationId: 'conv-q',
      rootConversationId: 'conv-q',
      toolCall: { id: 'toolu_q1', name: 'ask_question', args: {} },
    },
    1000
  );
  assert.equal(state.totalCount, 1);

  state.handleHookEvent(
    {
      hookEventName: 'PostToolUse',
      conversationId: 'conv-q',
      rootConversationId: 'conv-q',
      toolCall: { id: 'toolu_q1', name: 'ask_question', args: {} },
    },
    2000
  );
  assert.equal(state.totalCount, 0);

  state.handleHookEvent(
    {
      hookEventName: 'PreToolUse',
      conversationId: 'conv-p',
      rootConversationId: 'conv-p',
      toolCall: {
        id: 'toolu_p1',
        name: 'write_file',
        args: { Path: 'plan.md', ArtifactMetadata: { RequestFeedback: true } },
      },
    },
    3000
  );
  assert.equal(state.totalCount, 1);

  // User submits a new message in conv-p -> clears unread!
  state.handleHookEvent(
    {
      hookEventName: 'PreInvocation',
      conversationId: 'conv-p',
      rootConversationId: 'conv-p',
      invocationNum: 0,
    },
    4000
  );
  assert.equal(state.totalCount, 0);
});

test('window-focus clearMode suppresses while focused and clears all on switching back to Antigravity', () => {
  const state = new ReminderState({
    config: { ...DEFAULT_CONFIG, clearMode: 'window-focus' },
  });

  // Already focused in Antigravity -> new completions and permission toasts do not trigger badge
  state.handleWindowState({ agyRunning: true, focused: true, foregroundTitle: 'Any - Antigravity' });
  state.handleHookEvent({ hookEventName: 'Stop', conversationId: 'conv-fg', rootConversationId: 'conv-fg', terminationReason: 'NO_TOOL_CALL' }, 500);
  state.handleToastNotification({ id: 700, kind: 'permission', title: 'Requesting your permission:', body: 'npm test' }, 600);
  assert.equal(state.totalCount, 0);

  // Switch away -> background completions & permissions accumulate
  state.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });
  state.handleHookEvent({ hookEventName: 'Stop', conversationId: 'conv-1', rootConversationId: 'conv-1', terminationReason: 'NO_TOOL_CALL' }, 1000);
  state.handleToastNotification({ id: 701, kind: 'permission', title: 'Requesting your permission:', body: 'npm test' }, 2000);
  assert.equal(state.totalCount, 2);

  // Switch back to Antigravity -> clears all immediately
  state.handleWindowState({ agyRunning: true, focused: true, foregroundTitle: 'Anything - Antigravity' });
  assert.equal(state.totalCount, 0);
});

test('restoreFromSnapshot reloads fresh unread items and skips stale snapshots', () => {
  const now = Date.now();
  const state = new ReminderState({ config: { ...DEFAULT_CONFIG } });

  const stale = state.restoreFromSnapshot(
    {
      updatedAt: new Date(now - 24 * 60 * 60 * 1000).toISOString(),
      conversations: {
        'conv-old': { title: 'Old', items: [{ id: 'i1', kind: 'complete', createdAt: now }] },
      },
    },
    12 * 60 * 60 * 1000,
    now
  );
  assert.equal(stale, false);
  assert.equal(state.totalCount, 0);

  const fresh = state.restoreFromSnapshot(
    {
      updatedAt: new Date(now - 5000).toISOString(),
      conversations: {
        'conv-live': { title: 'Live Task', items: [{ id: 'i2', kind: 'permission', createdAt: now }] },
      },
    },
    12 * 60 * 60 * 1000,
    now
  );
  assert.equal(fresh, true);
  assert.equal(state.totalCount, 1);
  assert.equal(state.permissionCount, 1);
});

test('delayed permission toast after PostToolUse is suppressed and never misattributed to another conversation', () => {
  const state = new ReminderState({ config: { ...DEFAULT_CONFIG, clearMode: 'active-conversation' } });
  state.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });

  state.handleHookEvent({
    hookEventName: 'PreToolUse',
    conversationId: 'conv-a',
    rootConversationId: 'conv-a',
    toolCall: { id: 'tool-a', name: 'run_command', args: { CommandLine: 'npm run build-a' } },
  }, 1000);
  state.handleHookEvent({
    hookEventName: 'PreToolUse',
    conversationId: 'conv-b',
    rootConversationId: 'conv-b',
    toolCall: { id: 'tool-b', name: 'run_command', args: { CommandLine: 'npm run build-b' } },
  }, 1100);
  state.handleHookEvent({
    hookEventName: 'PostToolUse',
    conversationId: 'conv-a',
    rootConversationId: 'conv-a',
    toolCall: { id: 'tool-a', name: 'run_command' },
  }, 1200);

  // Delayed permission toast for already-resolved tool A arrives while tool B is still in flight
  state.handleToastNotification({
    id: 910,
    kind: 'permission',
    title: 'Requesting your permission:',
    body: 'npm run build-a',
  }, 1500);
  assert.equal(state.totalCount, 0);
  assert.equal(state.inFlightTools.size, 1);
});

test('subagent Stop preserves parent in-flight tools and ignores subagent questions', () => {
  const state = new ReminderState({ config: { ...DEFAULT_CONFIG, clearMode: 'active-conversation' } });
  state.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });

  state.handleHookEvent({
    hookEventName: 'PreToolUse',
    conversationId: 'conv-parent',
    rootConversationId: 'conv-parent',
    toolCall: { id: 'tool-parent', name: 'run_command', args: { CommandLine: 'echo parent' } },
  }, 1000);
  state.handleHookEvent({
    hookEventName: 'PreToolUse',
    conversationId: 'conv-sub',
    rootConversationId: 'conv-parent',
    toolCall: { id: 'tool-sub-q', name: 'ask_question', args: {} },
  }, 1050);
  assert.equal(state.totalCount, 0);

  state.handleHookEvent({
    hookEventName: 'Stop',
    conversationId: 'conv-sub',
    rootConversationId: 'conv-parent',
    terminationReason: 'NO_TOOL_CALL',
  }, 1100);
  assert.equal(state.inFlightTools.has('tool-parent'), true);
  assert.equal(state.inFlightTools.has('tool-sub-q'), false);
});

test('distinct questions, rapid new turns, same-title conversations, untitled Stop+toast dedup, and non-idle/cancel stops behave accurately', () => {
  const titles = {
    'conv-1': { conversationId: 'conv-1', title: 'Same Title', parentConversationId: '', nestingDepth: 0 },
    'conv-2': { conversationId: 'conv-2', title: 'Same Title', parentConversationId: '', nestingDepth: 0 },
  };
  const state = new ReminderState({
    config: { ...DEFAULT_CONFIG, clearMode: 'active-conversation' },
    lookupConversationById: (id) => titles[id],
  });
  state.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });

  // Two distinct questions in the same conversation within 15s both count
  state.handleHookEvent({
    hookEventName: 'PreToolUse',
    conversationId: 'conv-1',
    rootConversationId: 'conv-1',
    toolCall: { id: 'q-1', name: 'ask_question', args: {} },
  }, 1000);
  state.handleHookEvent({
    hookEventName: 'PreToolUse',
    conversationId: 'conv-1',
    rootConversationId: 'conv-1',
    toolCall: { id: 'q-2', name: 'ask_question', args: {} },
  }, 2000);
  assert.equal(state.totalCount, 2);

  // USER_CANCELED clears unresolved questions instead of leaving stale badges
  state.handleHookEvent({
    hookEventName: 'Stop',
    conversationId: 'conv-1',
    rootConversationId: 'conv-1',
    terminationReason: 'USER_CANCELED',
  }, 2500);
  assert.equal(state.totalCount, 0);

  // Non-idle and error stops do not count as completed turns
  state.handleHookEvent({
    hookEventName: 'Stop',
    conversationId: 'conv-1',
    rootConversationId: 'conv-1',
    terminationReason: 'ERROR',
  }, 3000);
  state.handleHookEvent({
    hookEventName: 'Stop',
    conversationId: 'conv-1',
    rootConversationId: 'conv-1',
    terminationReason: 'NO_TOOL_CALL',
    fullyIdle: false,
  }, 3100);
  assert.equal(state.totalCount, 0);

  // Two distinct conversations sharing a title both count independently
  state.handleHookEvent({
    hookEventName: 'Stop',
    conversationId: 'conv-1',
    rootConversationId: 'conv-1',
    executionNum: 1,
    terminationReason: 'NO_TOOL_CALL',
  }, 4000);
  state.handleHookEvent({
    hookEventName: 'Stop',
    conversationId: 'conv-2',
    rootConversationId: 'conv-2',
    executionNum: 1,
    terminationReason: 'NO_TOOL_CALL',
  }, 4200);
  assert.equal(state.totalCount, 2);

  // Fresh turn on conv-1 completing within 15s counts after PreInvocation(0)
  state.handleHookEvent({
    hookEventName: 'PreInvocation',
    conversationId: 'conv-1',
    rootConversationId: 'conv-1',
    invocationNum: 0,
  }, 5000);
  assert.equal(state.totalCount, 1);
  state.handleHookEvent({
    hookEventName: 'Stop',
    conversationId: 'conv-1',
    rootConversationId: 'conv-1',
    executionNum: 2,
    terminationReason: 'NO_TOOL_CALL',
  }, 6000);
  assert.equal(state.totalCount, 2);

  // Without summary DB: untitled Stop + finish toast within 5s deduplicates to 1
  const noSummary = new ReminderState({ config: { ...DEFAULT_CONFIG } });
  noSummary.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });
  noSummary.handleHookEvent({
    hookEventName: 'Stop',
    conversationId: 'conv-nosum',
    rootConversationId: 'conv-nosum',
    executionNum: 1,
    terminationReason: 'NO_TOOL_CALL',
  }, 10_000);
  noSummary.handleToastNotification({
    id: 920,
    kind: 'complete',
    conversationTitle: 'Untitled DB Task',
  }, 11_000);
  assert.equal(noSummary.totalCount, 1);

  // Without summary DB: Toast first -> Stop migrates key -> PreInvocation(0) clears to 0
  const noSummaryRev = new ReminderState({ config: { ...DEFAULT_CONFIG } });
  noSummaryRev.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });
  noSummaryRev.handleToastNotification({ id: 921, kind: 'complete', conversationTitle: 'Reverse Order' }, 20_000);
  assert.equal(noSummaryRev.totalCount, 1);
  noSummaryRev.handleHookEvent({
    hookEventName: 'Stop',
    conversationId: 'conv-rev',
    rootConversationId: 'conv-rev',
    executionNum: 1,
    terminationReason: 'NO_TOOL_CALL',
  }, 21_000);
  assert.equal(noSummaryRev.totalCount, 1);
  noSummaryRev.handleHookEvent({
    hookEventName: 'PreInvocation',
    conversationId: 'conv-rev',
    rootConversationId: 'conv-rev',
    invocationNum: 0,
  }, 22_000);
  assert.equal(noSummaryRev.totalCount, 0);

  // Same-title dual conversations: 2 Stops + 2 Toasts = 2 (1-to-1 dedup)
  const sameTitle = new ReminderState({
    config: { ...DEFAULT_CONFIG, clearMode: 'active-conversation' },
    lookupConversationById: (id) => titles[id],
    findConversationByTitle: () => undefined, // ambiguous title returns undefined
  });
  sameTitle.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });
  sameTitle.handleHookEvent({ hookEventName: 'Stop', conversationId: 'conv-1', rootConversationId: 'conv-1', executionNum: 1, terminationReason: 'NO_TOOL_CALL' }, 30_000);
  sameTitle.handleHookEvent({ hookEventName: 'Stop', conversationId: 'conv-2', rootConversationId: 'conv-2', executionNum: 1, terminationReason: 'NO_TOOL_CALL' }, 30_100);
  sameTitle.handleToastNotification({ id: 930, kind: 'complete', conversationTitle: 'Same Title' }, 30_200);
  sameTitle.handleToastNotification({ id: 931, kind: 'complete', conversationTitle: 'Same Title' }, 30_300);
  assert.equal(sameTitle.totalCount, 2);

  // Same command run again in another conversation within 20s still counts permission
  const sameCmd = new ReminderState({ config: { ...DEFAULT_CONFIG, clearMode: 'active-conversation' } });
  sameCmd.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });
  sameCmd.handleHookEvent({ hookEventName: 'PreToolUse', conversationId: 'c1', rootConversationId: 'c1', toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'npm test' } } }, 40_000);
  sameCmd.handleHookEvent({ hookEventName: 'PostToolUse', conversationId: 'c1', rootConversationId: 'c1', toolCall: { id: 't1', name: 'run_command' } }, 40_500);
  sameCmd.handleHookEvent({ hookEventName: 'PreToolUse', conversationId: 'c2', rootConversationId: 'c2', toolCall: { id: 't2', name: 'run_command', args: { CommandLine: 'npm test' } } }, 41_000);
  sameCmd.handleToastNotification({ id: 940, kind: 'permission', title: 'Requesting your permission:', body: 'npm test' }, 41_200);
  assert.equal(sameCmd.totalCount, 1);

  // Subagent question toast must also be ignored even while parent has a normal tool in flight
  const subToast = new ReminderState({ config: { ...DEFAULT_CONFIG, clearMode: 'active-conversation' } });
  subToast.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });
  subToast.handleHookEvent({ hookEventName: 'PreToolUse', conversationId: 'parent-a', rootConversationId: 'parent-a', toolCall: { id: 'tparent', name: 'run_command', args: { CommandLine: 'npm test' } } }, 49_900);
  subToast.handleHookEvent({ hookEventName: 'PreToolUse', conversationId: 'sub-a', rootConversationId: 'parent-a', toolCall: { id: 'tsq', name: 'ask_question', args: {} } }, 50_000);
  subToast.handleToastNotification({ id: 950, kind: 'question', title: 'Antigravity', body: 'Waiting for your input' }, 50_100);
  assert.equal(subToast.totalCount, 0);

  // Same command executed twice sequentially in same conversation within 8s both trigger permission
  const repeatCmd = new ReminderState({ config: { ...DEFAULT_CONFIG, clearMode: 'active-conversation' } });
  repeatCmd.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });
  repeatCmd.handleHookEvent({ hookEventName: 'PreToolUse', conversationId: 'c1', rootConversationId: 'c1', toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'npm test' } } }, 60_000);
  repeatCmd.handleToastNotification({ id: 960, kind: 'permission', title: 'Requesting your permission:', body: 'npm test' }, 60_100);
  assert.equal(repeatCmd.totalCount, 1);
  repeatCmd.handleHookEvent({ hookEventName: 'PostToolUse', conversationId: 'c1', rootConversationId: 'c1', toolCall: { id: 't1', name: 'run_command' } }, 60_500);
  assert.equal(repeatCmd.totalCount, 0);
  repeatCmd.handleHookEvent({ hookEventName: 'PreToolUse', conversationId: 'c1', rootConversationId: 'c1', toolCall: { id: 't2', name: 'run_command', args: { CommandLine: 'npm test' } } }, 61_000);
  repeatCmd.handleToastNotification({ id: 961, kind: 'permission', title: 'Requesting your permission:', body: 'npm test' }, 61_100);
  assert.equal(repeatCmd.totalCount, 1);

  // Two same-title toasts arriving BEFORE their Stops migrate one-by-one without wiping the second unread
  const twoToastsFirst = new ReminderState({
    config: { ...DEFAULT_CONFIG, clearMode: 'active-conversation' },
    lookupConversationById: (id) => titles[id],
    findConversationByTitle: () => undefined,
  });
  twoToastsFirst.handleWindowState({ agyRunning: true, focused: false, foregroundTitle: '' });
  twoToastsFirst.handleToastNotification({ id: 970, kind: 'complete', conversationTitle: 'Same Title' }, 70_000);
  twoToastsFirst.handleToastNotification({ id: 971, kind: 'complete', conversationTitle: 'Same Title' }, 70_100);
  assert.equal(twoToastsFirst.totalCount, 2);
  twoToastsFirst.handleHookEvent({ hookEventName: 'Stop', conversationId: 'conv-1', rootConversationId: 'conv-1', executionNum: 1, terminationReason: 'NO_TOOL_CALL' }, 70_200);
  assert.equal(twoToastsFirst.totalCount, 2);
  twoToastsFirst.clearConversation('conv-1');
  assert.equal(twoToastsFirst.totalCount, 1);

  // titleCache stays capped at 500 entries even when populated via getConversationTitle()
  const capped = new ReminderState({
    config: { ...DEFAULT_CONFIG },
    lookupConversationById: (id) => ({ conversationId: id, title: `Title ${id}` }),
  });
  for (let i = 0; i < 605; i += 1) {
    capped.getConversationTitle(`conv-${i}`);
  }
  assert.equal(capped.titleCache.size, 500);
});
