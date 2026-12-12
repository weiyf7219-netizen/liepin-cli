/**
 * 猎聘推荐候选人命令
 */

import type { RecruitPage } from '../browser/recruit-page.js';
import { RECOMMEND_COLUMNS } from '../common/utils.js';
import { LIEPIN_LPT_API, lptFetch, navigateToLpt } from '../common/lpt-utils.js';
import { attachMeta, type EnvelopeMeta } from '../contract/envelope.js';

export interface RecommendOptions {
  jobTitle?: string;
  jobId?: string;
  page?: number;
  limit?: number;
}

function buildRecommendBody(ejobId: number | string, limit: number, operateKind: string = 'LOGIN'): string {
  const form = new URLSearchParams();
  form.set('lpRecommendQueryInputVo', JSON.stringify({
    pageSize: Math.min(Number(limit) || 20, 40),
    ejobId: Number(ejobId) || 0,
    siftConditionVo: {
      requireWorkYear: ['0'],
      requireDegree: ['000'],
      minSalary: 0,
      maxSalary: 0,
      schoolTag: ['0'],
      pcMinAge: '',
      pcMaxAge: '',
      graduateCodes: [],
      seekWill: ['000'],
      studentUsercHopeKinds: [],
      sex: '000',
      industries: ['000'],
      jobFrequency: '000',
    },
    queryKind: '5',
    operateKind,
  }));
  return form.toString();
}

function mapRecommendCandidate(item: any) {
  const resume = item.resume || {};
  const latestWork = resume.workExpList?.[0] || {};
  const want = resume.jobWant || {};

  return {
    name: resume.showName || '',
    title: want.wantTitle || latestWork.rwdsTitle || '',
    company: latestWork.rwdCompname || '',
    salary: want.wantSalary || '',
    experience: resume.workYearsShow || '',
    education: resume.eduLevelShow || '',
    city: want.wantDqName || resume.cityName || '',
    active_status: resume.activeStatus || '',
    talentId: resume.enresId || '',
    resume_id: resume.url ? (new URL(resume.url, 'https://lpt.liepin.com').searchParams.get('resIdEncode') || '') : '',
    user_id: resume.enusercId || '',
    im_id: resume.imId || '',
    url: resume.url || '',
    job_id: String(item.job?.jobId || ''),
    job_title: item.job?.jobTitle || '',
  };
}

export async function recommend(page: RecruitPage, options: RecommendOptions): Promise<any[]> {
  const startedAt = Date.now();
  const { jobId = '', limit = 20 } = options;

  // 导航到推荐页面
  await navigateToLpt(page, '/recommend', 2);

  const initBody = new URLSearchParams({
    ejobId: jobId || '0',
  });
  const init = await lptFetch(page, `${LIEPIN_LPT_API}/api/com.liepin.recruitbff.lpt.recommend.init`, {
    body: initBody.toString(),
  });

  if (init.flag !== 1) {
    throw new Error(`获取推荐初始化失败: ${JSON.stringify(init).slice(0, 200)}`);
  }

  const ejobId = jobId || init.data?.ejobId || init.data?.jobs?.[0]?.jobId;
  if (!ejobId) {
    throw new Error('获取推荐候选人失败：没有可用职位，请先在猎聘招聘者端发布或选择职位');
  }

  const response = await lptFetch(
    page,
    `${LIEPIN_LPT_API}/api/com.liepin.recruitbff.lpt.recommend.get-recommend-resumes`,
    { body: buildRecommendBody(ejobId, limit) },
  );

  // 处理响应
  if (response.flag !== 1 || !Array.isArray(response.data?.list)) {
    throw new Error('获取推荐候选人失败：' + (response?.message || response?.msg || '未知错误'));
  }

  // 映射结果
  const items = response.data.list.slice(0, Number(limit) || 20).map(mapRecommendCandidate);

  const ignored: string[] = [];
  if (options.jobTitle) ignored.push('jobTitle');
  if (Number(options.page) > 1) ignored.push('page');

  const effective = { jobId: String(ejobId), limit: Number(limit) || 20 } as Record<string, unknown>;
  const meta: EnvelopeMeta = {
    fetchedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    page: 1,
    pageSize: Number(limit) || 20,
    hasMore: null,
    total: response.data?.total ?? response.data?.totalCount ?? null,
    effective,
    resolved: { ejobId: String(ejobId) },
    queryEcho: effective,
    queryEchoSource: 'request',
    applied: ['jobId', 'limit'],
    ignored,
    stopReason: items.length >= (Number(limit) || 20) ? 'limit' : 'end',
  };

  return attachMeta(items, meta);
}

/** 只构造请求、不联网：用于 --dry-run */
export function previewRecommend(options: RecommendOptions) {
  const jobId = String(options.jobId || '');
  const limit = Number(options.limit) || 20;
  const body = buildRecommendBody(jobId || '0', limit);
  const params = new URLSearchParams(body);
  return {
    dryRun: true,
    command: 'recommend',
    note: jobId ? '' : '未指定 --jobId 时，实际运行会先从 recommend init 解析当前职位',
    effective: { jobId, limit },
    request: {
      lpRecommendQueryInputVo: JSON.parse(params.get('lpRecommendQueryInputVo') || '{}'),
    },
  };
}

/** 推荐候选人命令定义 */
export const recommendCommand = {
  name: 'recommend',
  description: '查看推荐候选人',
  args: [
    { name: 'jobTitle', type: 'string', default: '', help: '职位名称（筛选条件）' },
    { name: 'jobId', type: 'string', default: '', help: '猎聘职位 ID（默认使用推荐页当前职位）' },
    { name: 'page', type: 'int', default: 1, help: '页码（1-based）' },
    { name: 'limit', type: 'int', default: 20, help: '返回条数（1-40）' },
    { name: 'dry-run', type: 'boolean', default: false, help: '只打印将要发送的请求，不联网' },
  ],
  columns: [
    ...RECOMMEND_COLUMNS,
    { header: '简历ID', key: 'resume_id', width: 23, noTruncate: true },
  ],
  func: recommend,
  dryRun: (options: RecommendOptions) => previewRecommend(options),
};
