import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatlist, collectChatContacts, mapChatContact } from './chatlist.js';
import { chatmark, chatmarkCommand, previewChatmark } from './chatmark.js';
import { readMeta } from '../contract/envelope.js';

function fakePage(handler: (url: string, body: string) => any) {
  const requests: Array<{ url: string; body: string; clientId: string }> = [];
  const page: any = {
    url: () => 'https://lpt.liepin.com/recommend',
    goto: async () => {},
    mainFrame: () => ({ client: { send: async () => {} } }),
    evaluate: async (_fn: any, ...args: any[]) => {
      if (args.length === 0) return 'synthetic-self-im';
      const [url, body, clientId] = args;
      requests.push({ url, body, clientId });
      return { ok: true, status: 200, text: JSON.stringify(handler(url, body)) };
    },
  };
  return { page, requests };
}

function contact(overrides: Record<string, any> = {}) {
  return {
    name: '张*',
    sex: '男',
    workage: 6,
    edulevel: '本科',
    dq: '深圳',
    company: '某公司',
    title: '硬件工程师',
    latestMsgId: 'm1',
    latestMsgTime: new Date(2026, 5, 3, 10, 2).getTime(),
    unReadCnt: 2,
    direction: '1',
    oppositeImId: 'im-1',
    oppositeUserId: 'user-1',
    imUserType: '2',
    oppositeImUserType: '0',
    sortValue: 's1',
    lastPayload: JSON.stringify({ bodies: [{ type: 'txt', msg: '你好' }] }),
    ...overrides,
  };
}

function contactPage(list: any[], options: { hasMore?: boolean; totalCount?: number } = {}) {
  return {
    flag: 1,
    data: {
      list,
      hasMore: options.hasMore ?? false,
      hasNext: options.hasMore ?? false,
      totalCount: options.totalCount ?? list.length,
    },
  };
}

test('chatlist: 映射稳定 ID、最后消息、未读和双方 IM 类型', async () => {
  const { page } = fakePage(() => contactPage([contact()], { totalCount: 10 }));
  const { items, meta } = await collectChatContacts(page, 'self-im', { limit: 30 });

  assert.deepEqual(items, [{
    name: '张*',
    sex: '男',
    experience: '6年',
    degree: '本科',
    city: '深圳',
    current_company: '某公司',
    current_title: '硬件工程师',
    latest_msg: '你好',
    latest_msg_time: '2026-06-03 10:02',
    latest_msg_id: 'm1',
    unread_count: '2',
    direction: '1',
    im_id: 'im-1',
    user_id: 'user-1',
    im_user_type: '2',
    opposite_im_user_type: '0',
  }]);
  assert.equal(meta.total, 10);
  assert.equal(meta.pageSize, 30);
  assert.equal(meta.stopReason, 'end');
});

test('chatlist --all: 按 sortValue 游标翻页、按 im_id 去重并停止', async () => {
  const requests: string[] = [];
  const { page } = fakePage((_url, body) => {
    requests.push(body);
    const sortValue = new URLSearchParams(body).get('sortValue') || '';
    if (!sortValue) {
      return contactPage([
        contact({ oppositeImId: 'a', sortValue: 's2' }),
        contact({ oppositeImId: 'b', sortValue: 's2' }),
      ], { hasMore: true, totalCount: 3 });
    }
    return contactPage([
      contact({ oppositeImId: 'b', sortValue: 's2' }),
      contact({ oppositeImId: 'c', sortValue: 's3' }),
    ], { hasMore: false, totalCount: 3 });
  });

  const { items, meta } = await collectChatContacts(page, 'self-im', { all: true });

  assert.deepEqual(items.map(item => item.im_id), ['a', 'b', 'c']);
  assert.equal(meta.stopReason, 'end');
  assert.equal(meta.page, 2);
  assert.equal(new URLSearchParams(requests[0]).get('sortValue'), null);
  assert.equal(new URLSearchParams(requests[1]).get('sortValue'), 's2');
});

test('chatlist --unread: 只返回未读会话，meta 反映过滤后的数量', async () => {
  const { page } = fakePage(() => contactPage([
    contact({ oppositeImId: 'a', unReadCnt: 2 }),
    contact({ oppositeImId: 'b', unReadCnt: 0 }),
  ]));

  const result = await chatlist(page, { unread: true });
  assert.deepEqual(result.map((item: any) => item.im_id), ['a']);
  assert.equal(readMeta(result)?.total, 1);
  assert.deepEqual(readMeta(result)?.applied, ['unread', 'limit']);
});

test('chatlist: 没有游标时不会无限翻页', async () => {
  const { page } = fakePage(() => contactPage([contact({ sortValue: '' })], { hasMore: true }));
  const { items, meta } = await collectChatContacts(page, 'self-im', { all: true });
  assert.equal(items.length, 1);
  assert.equal(meta.stopReason, 'end');
});

test('chatmark: 未加 --confirm 直接拒绝，不访问平台', async () => {
  const { page, requests } = fakePage(() => contactPage([contact()]));
  await assert.rejects(() => chatmark(page, { imId: 'im-1' }), /--confirm/);
  assert.equal(requests.length, 0);
});

test('chatmark: 已读请求只带目标 imId，并在回读确认未读清零', async () => {
  let unread = 3;
  const { page, requests } = fakePage((url) => {
    if (url.endsWith('/com.liepin.im.b.chat.readed-msg')) {
      unread = 0;
      return { flag: 1, data: {} };
    }
    return contactPage([contact({ oppositeImId: 'target', unReadCnt: unread })], { totalCount: 1 });
  });

  const result = await chatmark(page, { imId: 'target', confirm: true });

  assert.equal(result.confirmed, true);
  assert.equal(result.unread_before, '3');
  assert.equal(result.unread_after, '0');
  const readRequest = requests.find(request => request.url.endsWith('/com.liepin.im.b.chat.readed-msg'));
  assert.ok(readRequest);
  const body = new URLSearchParams(readRequest!.body);
  assert.equal(body.get('oppositeImId'), 'target');
  assert.equal(body.get('imUserType'), '2');
  assert.equal(body.get('imApp'), '1');
});

test('chatmark: 目标不在列表中时不发已读回执', async () => {
  const { page, requests } = fakePage(() => contactPage([contact({ oppositeImId: 'other' })]));
  await assert.rejects(() => chatmark(page, { imId: 'missing', confirm: true }), /未在聊天列表中找到/);
  assert.equal(requests.some(request => request.url.endsWith('/readed-msg')), false);
});

test('chatmark: 接口失败时抛错，不把结果当成功', async () => {
  const { page } = fakePage((url) => {
    if (url.endsWith('/com.liepin.im.b.chat.readed-msg')) {
      return { flag: 0, code: 'im_5000', msg: '已读失败' };
    }
    return contactPage([contact({ oppositeImId: 'target' })], { totalCount: 1 });
  });

  await assert.rejects(() => chatmark(page, { imId: 'target', confirm: true }), /已读失败/);
});

test('chatmark: dry-run 只输出预检，不访问平台', async () => {
  assert.deepEqual(previewChatmark({ imId: 'target' }), {
    dryRun: true,
    action: 'chatmark',
    im_id: 'target',
    requires: '--confirm',
    note: '这是平台已读回执；不加 --confirm 不会执行。',
  });
  assert.equal(chatmarkCommand.dryRun, previewChatmark);
  assert.equal(chatmarkCommand.func, chatmark);
});
