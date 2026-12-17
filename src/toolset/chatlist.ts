/**
 * 猎聘聊天列表命令 - 招聘者端
 */

import type { RecruitPage } from '../browser/recruit-page.js';
import { LIEPIN_LPT_API, navigateToLpt, lptFetch, readLptImId } from '../common/lpt-utils.js';
import { sleepRandom } from '../common/utils.js';
import { attachMeta, type EnvelopeMeta, type StopReason } from '../contract/envelope.js';

/** 单次请求的 pageSize 上限；平台会接受更大的值，但控制在 100 避免响应过大。 */
const MAX_PAGE_SIZE = 100;
/** `--all` 的默认/硬上限；平台前端自身按 10000 截断。 */
const DEFAULT_ALL_CONTACTS = 1000;
const MAX_ALL_CONTACTS = 10000;
const MAX_ALL_PAGES = 500;

export interface ChatlistOptions {
  limit?: number;
  unread?: boolean;
  all?: boolean;
  pageSize?: number;
}

export interface ChatContact {
  name: string;
  sex: string;
  experience: string;
  degree: string;
  city: string;
  current_company: string;
  current_title: string;
  latest_msg: string;
  latest_msg_time: string;
  latest_msg_id: string;
  unread_count: string;
  direction: string;
  im_id: string;
  user_id: string;
  im_user_type: string;
  opposite_im_user_type: string;
}

interface ContactPage {
  list: any[];
  hasMore: boolean | null;
  total: number | null;
}

interface ContactCollection {
  items: ChatContact[];
  meta: EnvelopeMeta;
}

function positiveInt(value: unknown, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.floor(parsed);
}

/** 猎聘聊天列表分页使用 sortValue 游标，不是 curPage；curPage 只用于前端展示。 */
export function buildContactBody(
  imId: string,
  options: { pageSize: number; curPage: number; sortValue?: string },
): string {
  const form = new URLSearchParams();
  form.set('imUserType', '2');
  form.set('imId', imId);
  form.set('imApp', '1');
  form.set('pageSize', String(options.pageSize));
  form.set('curPage', String(options.curPage));
  if (options.sortValue) form.set('sortValue', options.sortValue);
  return form.toString();
}

async function fetchContactPage(
  page: RecruitPage,
  imId: string,
  options: { pageSize: number; curPage: number; sortValue?: string },
): Promise<ContactPage> {
  const data = await lptFetch(page, `${LIEPIN_LPT_API}/api/com.liepin.im.b.contact.get-contact-list`, {
    body: buildContactBody(imId, options),
    clientId: '40342',
  });

  if (data.flag !== 1) {
    throw new Error(`获取聊天列表失败: ${data.msg || data.message || JSON.stringify(data).slice(0, 200)}`);
  }

  const list = Array.isArray(data.data?.list) ? data.data.list : [];
  const hasMore = typeof data.data?.hasMore === 'boolean'
    ? data.data.hasMore
    : typeof data.data?.hasNext === 'boolean'
      ? data.data.hasNext
      : null;
  const totalCount = Number(data.data?.totalCount);
  const total = Number.isFinite(totalCount) && totalCount > 0 ? totalCount : null;

  return { list, hasMore, total };
}

function formatTime(value: unknown): string {
  const ts = value ? new Date(Number(value)) : null;
  if (!ts || Number.isNaN(ts.getTime())) return '';
  return `${ts.getFullYear()}-${String(ts.getMonth() + 1).padStart(2, '0')}-${String(ts.getDate()).padStart(2, '0')} ${String(ts.getHours()).padStart(2, '0')}:${String(ts.getMinutes()).padStart(2, '0')}`;
}

export function mapChatContact(c: any): ChatContact {
  let latestMsg = '';
  try {
    const payload = JSON.parse(c.lastPayload || '{}');
    const body = payload.bodies?.[0];
    if (body?.type === 'txt') latestMsg = body.msg || '';
  } catch (_) {}

  return {
    name: c.name || '',
    sex: c.sex || '',
    experience: c.workage ? `${c.workage}年` : '',
    degree: c.edulevel || '',
    city: c.dq || '',
    current_company: c.company || '',
    current_title: c.title || '',
    latest_msg: latestMsg,
    latest_msg_time: formatTime(c.latestMsgTime),
    latest_msg_id: String(c.latestMsgId || ''),
    unread_count: String(c.unReadCnt || 0),
    direction: String(c.direction ?? ''),
    // chatmsg / chatmark 需要的"对方 imId"，而非自己的 imId
    im_id: String(c.oppositeImId || ''),
    user_id: String(c.oppositeUserId || ''),
    im_user_type: String(c.imUserType ?? ''),
    opposite_im_user_type: String(c.oppositeImUserType ?? ''),
  };
}

/** 拉取聊天列表；`all` 时按 sortValue 游标翻页，直到结束或达到上限。 */
export async function collectChatContacts(
  page: RecruitPage,
  imId: string,
  options: ChatlistOptions,
): Promise<ContactCollection> {
  const startedAt = Date.now();
  const all = options.all === true;
  const requestedLimit = options.limit === undefined ? undefined : positiveInt(options.limit, 30);
  const maxContacts = all
    ? Math.min(requestedLimit ?? DEFAULT_ALL_CONTACTS, MAX_ALL_CONTACTS)
    : Math.min(requestedLimit ?? 30, MAX_ALL_CONTACTS);
  const pageSize = Math.min(
    positiveInt(options.pageSize, all ? MAX_PAGE_SIZE : Math.min(maxContacts, MAX_PAGE_SIZE)),
    MAX_PAGE_SIZE,
  );

  const contacts: ChatContact[] = [];
  const seen = new Set<string>();
  let sortValue = '';
  let curPage = 0;
  let stopReason: StopReason | null = null;
  let total: number | null = null;
  let hasMore: boolean | null = null;

  while (contacts.length < maxContacts) {
    const remaining = maxContacts - contacts.length;
    const size = Math.min(pageSize, remaining);
    const response = await fetchContactPage(page, imId, { pageSize: size, curPage, sortValue });
    if (total === null && response.total !== null) total = response.total;
    hasMore = response.hasMore;

    if (response.list.length === 0) {
      stopReason = 'end';
      break;
    }

    let added = 0;
    for (const raw of response.list) {
      const id = String(raw?.oppositeImId || '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const mapped = mapChatContact(raw);
      contacts.push(mapped);
      added++;
      if (contacts.length >= maxContacts) break;
    }

    if (!all) {
      stopReason = response.hasMore === false
        ? 'end'
        : contacts.length >= maxContacts
          ? 'limit'
          : 'end';
      break;
    }
    if (contacts.length >= maxContacts) {
      stopReason = 'limit';
      break;
    }
    if (total !== null && contacts.length >= total) {
      stopReason = 'end';
      break;
    }
    if (response.hasMore === false) {
      stopReason = 'end';
      break;
    }

    const lastSortValue = String(response.list[response.list.length - 1]?.sortValue || '');
    if (!lastSortValue || lastSortValue === sortValue) {
      // 平台没有给出下一页游标，或游标没有前进：不能假装还有下一页。
      stopReason = added === 0 ? 'end' : 'limit';
      break;
    }

    sortValue = lastSortValue;
    curPage++;
    if (curPage >= MAX_ALL_PAGES) {
      stopReason = 'limit';
      break;
    }
    await sleepRandom(200, 500);
  }

  if (stopReason === null) stopReason = contacts.length >= maxContacts ? 'limit' : 'end';

  const meta: EnvelopeMeta = {
    fetchedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    page: all ? curPage + 1 : 1,
    pageSize,
    hasMore: stopReason === 'limit' ? true : stopReason === 'end' ? false : hasMore,
    total,
    effective: {
      unread: options.unread === true,
      all,
      limit: maxContacts,
      pageSize,
    },
    queryEcho: null,
    queryEchoSource: 'request',
    applied: options.unread === true ? ['unread'] : [],
    ignored: [],
    stopReason,
  };

  return { items: contacts, meta };
}

export async function chatlist(page: RecruitPage, options: ChatlistOptions): Promise<any[]> {
  // 落到 LPT 同源页面拿 cookie/imId（IM 数据走 api-lpt 接口，不依赖页面 DOM）；
  // 旧 /im 路由已被猎聘改版删除会 404，改用有效路由 /recommend
  await navigateToLpt(page, '/recommend', 3);

  const imId = await readLptImId(page);
  if (!imId) {
    throw new Error('无法读取 imId，请确保已登录招聘者端');
  }

  const { items, meta } = await collectChatContacts(page, imId, options);
  const filtered = options.unread === true
    ? items.filter(item => Number(item.unread_count) > 0)
    : items;

  if (options.unread === true) {
    meta.applied = ['unread', 'limit', ...(options.all ? ['all'] : [])];
    meta.total = filtered.length;
    meta.hasMore = meta.stopReason === 'limit' ? true : false;
  } else if (options.all) {
    meta.applied = ['limit', 'all'];
  }

  return attachMeta(filtered, meta);
}

/** 在聊天列表中按对方 imId 定位联系人；找到即停，用于写操作前后的存在性/已读核验。 */
export async function findChatContactByImId(
  page: RecruitPage,
  imId: string,
  targetImId: string,
  maxContacts = DEFAULT_ALL_CONTACTS,
): Promise<ChatContact | null> {
  const limit = Math.min(positiveInt(maxContacts, DEFAULT_ALL_CONTACTS), MAX_ALL_CONTACTS);
  const seen = new Set<string>();
  let sortValue = '';
  let curPage = 0;

  while (seen.size < limit) {
    const pageSize = Math.min(MAX_PAGE_SIZE, limit - seen.size);
    const response = await fetchContactPage(page, imId, { pageSize, curPage, sortValue });
    if (response.list.length === 0) return null;

    for (const raw of response.list) {
      const id = String(raw?.oppositeImId || '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (id === targetImId) return mapChatContact(raw);
      if (seen.size >= limit) return null;
    }

    if (response.hasMore === false) return null;
    if (response.total !== null && seen.size >= response.total) return null;

    const lastSortValue = String(response.list[response.list.length - 1]?.sortValue || '');
    if (!lastSortValue || lastSortValue === sortValue) return null;

    sortValue = lastSortValue;
    curPage++;
    if (curPage >= MAX_ALL_PAGES) return null;
    await sleepRandom(200, 500);
  }

  return null;
}

/** 聊天列表命令定义 */
export const chatlistCommand = {
  name: 'chatlist',
  description: '查看聊天列表（招聘端）',
  args: [
    {
      name: 'limit',
      type: 'int',
      help: '最多返回条数（默认 30；--all 时默认 1000，单次请求最多 100）',
    },
    {
      name: 'unread',
      type: 'bool',
      default: false,
      help: '只返回 unread_count > 0 的会话',
    },
    {
      name: 'all',
      type: 'bool',
      default: false,
      help: '按 sortValue 游标翻页拉取全部会话（最多 1000 条）',
    },
  ],
  columns: [
    { header: '姓名', key: 'name', width: 10 },
    { header: '职位', key: 'current_title', width: 20 },
    { header: '公司', key: 'current_company', width: 15 },
    { header: '最后消息', key: 'latest_msg', width: 30 },
    { header: '时间', key: 'latest_msg_time', width: 15 },
    { header: '未读', key: 'unread_count', width: 5 },
  ],
  func: chatlist,
};
