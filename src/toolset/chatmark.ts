/**
 * 猎聘「清未读」命令 - 招聘者端
 *
 * 平台已读接口（抓包 + 前端代码确认）：
 *   POST /api/com.liepin.im.b.chat.readed-msg
 *   body: oppositeImId=<对方imId>&imUserType=2&imApp=1
 *   resp: { flag:1, data:{} }
 *
 * 它是平台写操作：不发消息，但会把该会话标为已读（候选人可能看到「已读」）。
 * 因此命令必须显式 --confirm；默认只允许 --dry-run 预检。
 */

import type { RecruitPage } from '../browser/recruit-page.js';
import { LIEPIN_LPT_API, navigateToLpt, lptFetch, readLptImId } from '../common/lpt-utils.js';
import { findChatContactByImId } from './chatlist.js';

export interface ChatmarkOptions {
  imId: string;
  confirm?: boolean;
}

export interface ChatmarkResult {
  success: boolean;
  confirmed: boolean;
  im_id: string;
  name: string;
  unread_before: string | null;
  unread_after: string | null;
  message: string;
}

export function previewChatmark(options: ChatmarkOptions) {
  return {
    dryRun: true,
    action: 'chatmark',
    im_id: String(options.imId || ''),
    requires: '--confirm',
    note: '这是平台已读回执；不加 --confirm 不会执行。',
  };
}

export async function chatmark(page: RecruitPage, options: ChatmarkOptions): Promise<ChatmarkResult> {
  const targetImId = String(options.imId || '').trim();
  if (!targetImId) {
    throw new Error('对方 imId 不能为空（取 chatlist 结果里的 im_id）');
  }
  if (options.confirm !== true) {
    throw new Error('chatmark 是平台写操作，会把该会话标为已读；确认后请加 --confirm');
  }

  // 落到 LPT 同源页面拿 cookie/imId（与 chatlist/chatmsg 一致）
  await navigateToLpt(page, '/recommend', 3);
  const imId = await readLptImId(page);
  if (!imId) {
    throw new Error('无法读取自己的 imId，请确保已登录招聘者端');
  }

  // 写之前先确认目标存在，避免把无效 ID 当成成功。
  const before = await findChatContactByImId(page, imId, targetImId);
  if (!before) {
    throw new Error('未在聊天列表中找到目标 im_id，未发送已读回执');
  }

  const body = new URLSearchParams();
  body.set('oppositeImId', targetImId);
  body.set('imUserType', '2');
  body.set('imApp', '1');

  const response = await lptFetch(page, `${LIEPIN_LPT_API}/api/com.liepin.im.b.chat.readed-msg`, {
    body: body.toString(),
    clientId: '40342',
  });
  if (response.flag !== 1) {
    throw new Error(`清未读失败: ${response.msg || response.message || JSON.stringify(response).slice(0, 200)}`);
  }

  // 回读确认：只认可目标会话 unread_count 变为 0，无法定位则标为未确认。
  const after = await findChatContactByImId(page, imId, targetImId);
  if (!after) {
    return {
      success: true,
      confirmed: false,
      im_id: targetImId,
      name: before.name,
      unread_before: before.unread_count,
      unread_after: null,
      message: '已提交已读回执，但回读时未能在聊天列表定位目标；结果未确认，请人工核对',
    };
  }

  const confirmed = Number(after.unread_count) === 0;
  return {
    success: true,
    confirmed,
    im_id: targetImId,
    name: after.name || before.name,
    unread_before: before.unread_count,
    unread_after: after.unread_count,
    message: confirmed
      ? '已确认该会话未读清零'
      : `已提交已读回执，但目标会话仍有未读（${after.unread_count}）；结果未确认，请人工核对`,
  };
}

/** 清未读命令定义 */
export const chatmarkCommand = {
  name: 'chatmark',
  description: '把指定会话标为已读（平台写操作，需 --confirm）',
  args: [
    {
      name: 'imId',
      type: 'string',
      required: true,
      positional: true,
      help: '对方 imId（chatlist 返回的 im_id）',
    },
    {
      name: 'confirm',
      type: 'bool',
      default: false,
      help: '确认执行平台已读回执；不加只会在检查后拒绝执行',
    },
    {
      name: 'dry-run',
      type: 'bool',
      default: false,
      help: '只输出预检，不访问平台',
    },
  ],
  columns: [
    { header: '结果', key: 'message', width: 60 },
    { header: '姓名', key: 'name', width: 10 },
    { header: '清前未读', key: 'unread_before', width: 10 },
    { header: '清后未读', key: 'unread_after', width: 10 },
    { header: '已确认', key: 'confirmed', width: 8 },
  ],
  dryRun: previewChatmark,
  func: chatmark,
};
