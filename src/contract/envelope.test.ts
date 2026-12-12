import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA_VERSION,
  ContractError,
  attachMeta,
  buildEnvelope,
  buildErrorEnvelope,
  exitCodeForError,
  readMeta,
} from './envelope.js';

test('buildEnvelope: 固定 schemaVersion/cliVersion/command/ok/data/meta', () => {
  const env = buildEnvelope('search', [{ name: 'A**' }], {
    fetchedAt: '2026-12-12T00:00:00.000Z',
    page: 1,
    hasMore: true,
  }, '0.2.11-fork.1');

  assert.equal(env.schemaVersion, SCHEMA_VERSION);
  assert.equal(env.cliVersion, '0.2.11-fork.1');
  assert.equal(env.command, 'search');
  assert.equal(env.ok, true);
  assert.deepEqual(env.data, [{ name: 'A**' }]);
  assert.equal(env.meta.page, 1);
  assert.equal(env.meta.hasMore, true);
});

test('buildErrorEnvelope: ContractError 带 code/hint/retryable', () => {
  const err = new ContractError('UNSUPPORTED_FILTER', '不支持 --active', '去掉该参数');
  const env = buildErrorEnvelope('search', err, '0.2.11-fork.1');

  assert.equal(env.ok, false);
  assert.equal(env.error.code, 'UNSUPPORTED_FILTER');
  assert.equal(env.error.message, '不支持 --active');
  assert.equal(env.error.hint, '去掉该参数');
  assert.equal(env.error.retryable, false);
});

test('exitCodeForError: 登录/风控/预算/不支持/一般', () => {
  const auth = Object.assign(new Error('x'), { name: 'AuthExpiredError' });
  const risk = Object.assign(new Error('x'), { name: 'RiskControlError' });

  assert.equal(exitCodeForError(auth), 2);
  assert.equal(exitCodeForError(risk), 3);
  assert.equal(exitCodeForError(new ContractError('BUDGET_EXCEEDED', 'x')), 4);
  assert.equal(exitCodeForError(new ContractError('UNSUPPORTED_FILTER', 'x')), 5);
  assert.equal(exitCodeForError(new ContractError('FEATURE_UNAVAILABLE', 'x')), 5);
  assert.equal(exitCodeForError(new Error('x')), 1);
});

test('attachMeta: 不改变数组的 JSON 形状，meta 不可枚举', () => {
  const items = [{ name: 'A**' }];
  const meta = { fetchedAt: '2026-12-12T00:00:00.000Z', page: 1 };
  attachMeta(items, meta);

  assert.equal(JSON.stringify(items), '[{"name":"A**"}]');
  assert.deepEqual(readMeta(items), meta);
  assert.equal(Object.keys(items).includes('__meta'), false);
});
