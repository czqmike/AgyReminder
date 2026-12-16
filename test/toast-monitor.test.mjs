import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyAntigravityToast,
  decodeXmlEntities,
  extractToastTexts,
} from '../scripts/lib/toast-monitor.mjs';

test('extractToastTexts parses Antigravity permission toast XML and entities', () => {
  const xml = `<toast>
 <visual>
  <binding template="ToastGeneric">
   <text>Requesting your permission:</text>
   <text>npm test &amp; echo &quot;ok&quot;</text>
  </binding>
 </visual>
</toast>`;

  const texts = extractToastTexts(Buffer.from(xml, 'utf8'));
  assert.deepEqual(texts, [
    'Requesting your permission:',
    'npm test & echo "ok"',
  ]);

  const classified = classifyAntigravityToast(texts, 201);
  assert.equal(classified.id, 201);
  assert.equal(classified.kind, 'permission');
  assert.equal(classified.body, 'npm test & echo "ok"');
});

test('classifyAntigravityToast parses Antigravity finished toast with CJK title', () => {
  const xml = `<toast>
 <visual>
  <binding template="ToastGeneric">
   <text>Antigravity</text>
   <text>Agent finished: 接口联调与测试汇总</text>
  </binding>
 </visual>
</toast>`;

  const texts = extractToastTexts(xml);
  const classified = classifyAntigravityToast(texts, 202);
  assert.equal(classified.kind, 'complete');
  assert.equal(classified.conversationTitle, '接口联调与测试汇总');
});

test('classifyAntigravityToast detects user input questions and ignores system updates', () => {
  const q = classifyAntigravityToast(['Antigravity', 'Waiting for your input on plan review'], 100);
  assert.equal(q.kind, 'question');

  const ignored = classifyAntigravityToast(['Antigravity', 'Update available: v2.41.0'], 101);
  assert.equal(ignored, undefined);
});

test('decodeXmlEntities handles numeric entities', () => {
  assert.equal(decodeXmlEntities('A &#39;B&#39; &#x21;'), "A 'B' !");
});

test('classifyAntigravityToast prioritizes structured completion titles containing Approval or Quota', () => {
  const approvalDone = classifyAntigravityToast(['Antigravity', 'Agent finished: Approval flow'], 301);
  assert.equal(approvalDone?.kind, 'complete');
  assert.equal(approvalDone?.conversationTitle, 'Approval flow');

  const quotaDone = classifyAntigravityToast(['Antigravity', 'Agent finished: Quota checks'], 302);
  assert.equal(quotaDone?.kind, 'complete');
  assert.equal(quotaDone?.conversationTitle, 'Quota checks');
});
