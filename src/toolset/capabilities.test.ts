import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildCapabilities } from './capabilities.js';
import { SCHEMA_VERSION } from '../contract/envelope.js';

const pkg = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf-8'),
);

test('capabilities: schemaVersion 与 cliVersion', () => {
  const caps = buildCapabilities(pkg.version);
  assert.equal(caps.schemaVersion, SCHEMA_VERSION);
  assert.equal(caps.cliVersion, pkg.version);
});

test('capabilities: search 的公司/年龄筛为服务端，推荐筛选标记未支持', () => {
  const caps = buildCapabilities('x');
  const search = caps.commands.search;
  assert.equal(search.filters.company.mode, 'server');
  assert.equal(search.filters.age.mode, 'server');
  assert.equal(search.filters.page.mode, 'server');
  assert.equal(search.pagination.mode, 'page-loop');

  const recommend = caps.commands.recommend;
  assert.equal(recommend.filters.jobTitle.mode, 'unsupported');
  assert.equal(recommend.filters.page.mode, 'unsupported');

  const talent = caps.commands.talent;
  assert.equal(talent.filters.salary.mode, 'unsupported');
  assert.equal(talent.filters.degree.mode, 'unsupported');
});
