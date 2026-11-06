import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diagnose, localDay, recordDiagnosis, recordRequest } from '../src/telemetry.mjs';
import { messagesStreamToEvents } from '../src/formats/anthropic.mjs';
import { chatUsageToInternal } from '../src/formats/chat.mjs';

const at = Date.parse('2026-11-05T12:00:00Z');
const context = { connectionId: 'conn', providerId: 'grok', accountId: 'a', model: 'grok-code' };

test('diagnoses use fixed safe categories and remedies without copying remote text', () => {
  for (const [error, expected] of [[{ code: 'invalid_grant' }, 'session_expired'], [{ status: 401 }, 'authentication'], [{ status: 403 }, 'model_access'], [{ status: 404 }, 'model_missing'], [{ status: 429, code: 'insufficient_quota' }, 'quota_exhausted'], [{ status: 402 }, 'quota_exhausted'], [{ status: 429 }, 'rate_limit'], [{ status: 503 }, 'provider_busy'], [{ name: 'TimeoutError' }, 'timeout'], [{ cause: { code: 'ENOTFOUND' } }, 'network'], [{ status: 400 }, 'configuration'], [{ code: 'all_accounts_unavailable' }, 'pool_unavailable'], [{ status: 500 }, 'upstream_error']]) {
    const result = diagnose({ ...error, message: 'secret bearer api-key prompt private-output' });
    assert.equal(result.code, expected); assert.ok(result.title); assert.ok(result.detail); assert.ok(result.action);
    assert.ok(!JSON.stringify(result).includes('secret'));
  }
  assert.equal(diagnose({ status: 502 }, { cancelled: true }).code, 'cancelled');
});

test('daily aggregates count unknown usage and cancellation honestly, and use Istanbul calendar days', () => {
  assert.equal(localDay(Date.parse('2026-11-05T20:59:59Z')), '2026-11-05');
  assert.equal(localDay(Date.parse('2026-11-05T21:00:00Z')), '2026-11-06');
  let d = recordRequest({}, context, { input: 5, output: 2 }, 'success', 123, at);
  d = recordRequest(d, context, null, 'success', 177, at);
  d = recordRequest(d, context, { input: 0, output: 0, reported: false }, 'failure', 50, at);
  d = recordRequest(d, context, null, 'cancelled', 20, at);
  const row = d.analytics.daily[0];
  assert.deepEqual([row.requests, row.successes, row.failures, row.cancelled, row.usageKnown, row.inputTokens, row.outputTokens, row.latencyTotalMs, row.latencyCount], [4, 2, 1, 1, 1, 5, 2, 300, 2]);
  d = recordRequest(d, { ...context, model: 'another' }, null, 'failure', 20, at + 91 * 86400000);
  assert.equal(d.analytics.daily.length, 1, 'old daily buckets expire');
  d.analytics.daily = Array.from({ length: 5000 }, (_, i) => ({ ...row, key: `bucket${i}`, day: localDay(at) }));
  d = recordRequest(d, { ...context, model: 'new' }, null, 'success', 10, at);
  assert.equal(d.analytics.daily.length, 5000, 'aggregate cardinality is bounded');
});

test('diagnoses deduplicate and resolve only on success for the same account and model', () => {
  const diagnostic = diagnose({ status: 401 });
  let d = recordDiagnosis({}, context, diagnostic, at);
  const id = d.diagnostics[0].id;
  d = recordDiagnosis(d, context, diagnostic, at + 1);
  assert.equal(d.diagnostics.length, 1); assert.equal(d.diagnostics[0].occurrences, 2); assert.equal(d.diagnostics[0].id, id);
  d = recordRequest(d, { ...context, accountId: 'backup' }, null, 'success', 10, at + 2);
  assert.equal(d.diagnostics[0].resolvedAt, undefined);
  d = recordRequest(d, context, null, 'success', 10, at + 3);
  assert.equal(d.diagnostics[0].resolvedAt, at + 3);
  for (let i = 0; i < 105; i++) d = recordDiagnosis(d, { ...context, accountId: String(i) }, diagnostic, at + 4);
  assert.equal(d.diagnostics.length, 100);
});

test('missing and partial Anthropic/OpenAI usage is not reported as measured zero', async () => {
  const response = new Response('event: message_start\ndata: {"type":"message_start","message":{}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n');
  let usage;
  for await (const event of messagesStreamToEvents(response)) if (event.t === 'done') usage = event.usage;
  assert.equal(usage.reported, false);
  assert.equal(chatUsageToInternal({ prompt_tokens: 2 }).reported, false);
  assert.equal(chatUsageToInternal(null), null);
});
