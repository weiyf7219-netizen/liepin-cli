/**
 * 能力清单：告诉调用方每个命令支持什么、怎么生效。
 * 静态声明，不访问平台。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SCHEMA_VERSION } from '../contract/envelope.js';

const pkg = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf-8'),
);

type FilterMode = 'server' | 'client' | 'unsupported' | 'planned';

interface FilterCapability {
  mode: FilterMode;
  note?: string;
}

interface CommandCapability {
  filters: Record<string, FilterCapability>;
  pagination: { mode: string; maxLimit?: number; note?: string };
  output: { text: boolean; json: boolean; envelope: boolean };
}

const capability = (filters: Record<string, FilterMode>, pagination: CommandCapability['pagination'], note?: string): CommandCapability => ({
  filters: Object.fromEntries(Object.entries(filters).map(([name, mode]) => [name, { mode, ...(note ? { note } : {}) }])),
  pagination,
  output: { text: true, json: true, envelope: true },
});

export function buildCapabilities(cliVersion: string) {
  return {
    schemaVersion: SCHEMA_VERSION,
    cliVersion,
    commands: {
      search: capability(
        {
          query: 'server',
          city: 'server',
          experience: 'server',
          salary: 'server',
          degree: 'server',
          industry: 'server',
          'user-status': 'server',
          age: 'server',
          company: 'server',
          'company-scope': 'server',
          'hide-communicated': 'server',
          'hide-viewed': 'server',
          page: 'server',
          limit: 'server',
        },
        { mode: 'page-loop', maxLimit: 40, note: '从 --page 起按 --limit 自动翻页' },
      ),
      recommend: capability(
        {
          jobId: 'server',
          limit: 'server',
          jobTitle: 'unsupported',
          page: 'unsupported',
        },
        { mode: 'single-page', maxLimit: 40, note: '当前只取一页，--page 未接入' },
        '筛选参数尚未暴露；推荐池目前只能按职位取数',
      ),
      talent: capability(
        {
          query: 'server',
          city: 'server',
          experience: 'server',
          salary: 'unsupported',
          degree: 'unsupported',
          page: 'server',
          limit: 'server',
        },
        { mode: 'single-page', maxLimit: 40 },
        '--salary / --degree 尚未接入请求',
      ),
      joblist: capability(
        { status: 'server', page: 'server', limit: 'server' },
        { mode: 'single-page', maxLimit: 40 },
      ),
      chatlist: capability(
        {
          limit: 'server',
          unread: 'client',
          all: 'server',
        },
        { mode: 'cursor', maxLimit: 10000, note: '--all 默认 1000，可用 --limit 提到 10000；按 sortValue 游标翻页，单次请求 pageSize 最多 100' },
      ),
      chatmark: capability(
        { confirm: 'client' },
        { mode: 'none' },
        '平台已读回执；不发消息，但候选人可能看到「已读」',
      ),
      chatmsg: capability({ limit: 'server' }, { mode: 'single-page' }),
      resume: capability({ talentId: 'server' }, { mode: 'none' }),
      greet: capability({ ejobId: 'server', jobId: 'server', message: 'server' }, { mode: 'none' }),
    } as Record<string, CommandCapability>,
  };
}

export const capabilitiesCommand = {
  name: 'capabilities',
  description: '输出机器可读的命令能力清单',
  args: [] as Array<{ name: string; type: string; required?: boolean; positional?: boolean; default?: unknown; help: string }>,
  columns: [] as Array<{ header: string; key: string; width: number; noTruncate?: boolean }>,
  requiresPage: false,
  func: async () => buildCapabilities(pkg.version),
};
