/**
 * 猎聘人才搜索命令 - 招聘者端
 */

import type { RecruitPage } from '../browser/recruit-page.js';
import {
  WORKYEAR_CODES, DEGREE_CODES, INDUSTRY_CODES,
  resolveCity, resolveCode, resolveSalary, sleep, sleepRandom,
} from '../common/utils.js';
import { LIEPIN_LPT_API, lptFetch, navigateToLpt } from '../common/lpt-utils.js';
import { attachMeta, type EnvelopeMeta } from '../contract/envelope.js';

export interface SearchOptions {
  query: string;
  city?: string;
  experience?: string;
  salary?: string;
  degree?: string;
  industry?: string;
  'user-status'?: string;
  age?: string;
  company?: string;
  'company-scope'?: string;
  'hide-communicated'?: string;
  'hide-viewed'?: boolean | string;
  page?: number;
  limit?: number;
}

/** 实际发出去的筛选（用于 meta.effective） */
export interface SearchEffective {
  query: string;
  city: string;
  experience: string;
  salary: string;
  degree: string;
  industry: string;
  userStatus: string;
  age: string;
  company: string;
  companyScope: string;
  hideCommunicated: string;
  hideViewed: boolean;
  page: number;
  limit: number;
}

/** 求职状态码表（2026-07 实测，8 及以上服务端返回 0 召回；见 issue #10） */
export const USER_STATUS_CODES: Record<string, string> = {
  '1': '离职，正在找工作',
  '2': '在职，急寻新工作',
  '3': '在职，暂无跳槽打算',
  '4': '在校，暂时不找工作',
  '5': '在校，看看机会',
  '6': '在校，可即刻到岗',
  '7': '离校，正在找工作',
};

/** 校验并规范化求职状态：逗号多选，如 "1,2,7"；空串表示不限 */
export function resolveUserStatus(value: string): string {
  if (!value) return '';
  const codes = value.split(',').map(s => s.trim()).filter(Boolean);
  const invalid = codes.filter(c => !USER_STATUS_CODES[c]);
  if (codes.length === 0 || invalid.length > 0) {
    const table = Object.entries(USER_STATUS_CODES).map(([k, v]) => `${k}=${v}`).join('；');
    throw new Error(`--user-status 取值无效：“${value}”。支持逗号多选，码表：${table}`);
  }
  return codes.join(',');
}

/** 学历计划写法归一化为猎聘学历代码表的键；未知写法报错并列出可选项 */
export function normalizeLiepinDegree(raw?: string): string {
  const token = String(raw ?? '').trim();
  if (!token) return '';
  const compact = token
    .replace(/\s+/g, '')
    .replace(/[（(].*?[）)]$/g, '')
    .replace(/^统招/, '')
    .replace(/^全日制/, '');
  if (!compact || compact === '不限') return '';
  const alias: Record<string, string> = {
    '博士': '博士', '博士研究生': '博士',
    '硕士': '硕士', '硕士及以上': '硕士', '硕士以上': '硕士', '硕士研究生': '硕士',
    '本科': '本科', '本科及以上': '本科', '本科以上': '本科',
    '大专': '大专', '大专及以上': '大专', '大专以上': '大专',
    '中专': '中专', '中技': '中技', '中专/中技': '中专/中技',
    '高中': '高中', '初中': '初中及以下', '初中及以下': '初中及以下',
  };
  if (alias[compact]) return alias[compact];
  throw new Error(`--degree 取值无效：“${raw}”。可选：不限|博士|硕士|本科|大专|中专/中技|高中|初中及以下（也接受 本科及以上/硕士及以上/大专及以上）`);
}

/**
 * 经验计划写法归一化。
 * 猎聘只有固定档位；无法精确表达的开放/自定义区间返回空 code 并带 ignored 提示，由本地硬筛。
 */
export function normalizeLiepinExperience(raw?: string): { value: string; code: string; ignored?: string } {
  const token = String(raw ?? '').trim();
  if (!token || token === '不限') return { value: '', code: '0,99' };
  const compact = token.replace(/\s+/g, '').replace(/[～~]/g, '-');
  const presets: Record<string, string> = {
    '应届': '应届', '应届生': '应届', '在校/应届': '应届', '在校应届': '应届',
    '实习': '实习', '实习生': '实习',
    '1年以内': '1年以内', '1年以下': '1年以内',
    '1-3年': '1-3年', '1-3': '1-3年',
    '3-5年': '3-5年', '3-5': '3-5年',
    '5-10年': '5-10年', '5-10': '5-10年',
    '10年以上': '10年以上', '10年及以上': '10年以上', '10年或以上': '10年以上', '10+': '10年以上',
  };
  if (presets[compact]) {
    const value = presets[compact];
    return { value, code: (WORKYEAR_CODES[value] || '').replace('$', ',') };
  }
  const recognizableRange = compact.match(/^(\d{1,2})年?(?:(?:[-至到]\d{1,2})年?|(?:及以上|或以上|以上|\+|以下|以内))$/);
  if (recognizableRange) {
    return {
      value: '',
      code: '0,99',
      ignored: `工作经验「${token}」无猎聘可精确匹配档位，未传给平台，请用本地硬筛（平台档位：应届|实习|1年以内|1-3年|3-5年|5-10年|10年以上）`,
    };
  }
  throw new Error(`--experience 取值无效：“${raw}”。可选：不限|应届|实习|1年以内|1-3年|3-5年|5-10年|10年以上（也接受 3年及以上、3-8年 等区间写法，自动跳过并本地硬筛）`);
}

/** 校验并规范化年龄条件：支持计划写法（20-35岁 / 40岁及以下 / 40岁以上）和平台区间 "低,高" */
export function resolveAgeRange(value: string): string {
  const token = String(value ?? '').trim();
  if (!token) return '';
  const compact = token.replace(/\s+/g, '').replace(/，/g, ',').replace(/[～~]/g, '-');
  if (compact === '不限') return '';

  let low: number;
  let high: number;
  const pair = compact.match(/^(\d{1,3}),(\d{1,3})$/);
  if (pair) {
    low = Number(pair[1]);
    high = Number(pair[2]);
  } else {
    const atMost = compact.match(/^(\d{1,3})岁?(?:及以下|以下|以内)$/);
    const atLeast = compact.match(/^(\d{1,3})岁?(?:及以上|或以上|以上|\+)$/);
    const range = compact.match(/^(\d{1,3})岁?[-至到](\d{1,3})岁?$/);
    if (atMost) {
      low = 16;
      high = Number(atMost[1]);
    } else if (atLeast) {
      low = Number(atLeast[1]);
      high = 99;
    } else if (range) {
      low = Number(range[1]);
      high = Number(range[2]);
    } else {
      throw new Error(`--age 格式无效：“${value}”。支持 "低,高"（如 25,35）、"20-35岁"、"40岁及以下"、"40岁以上"`);
    }
  }
  if (!Number.isInteger(low) || !Number.isInteger(high) || low > high) {
    throw new Error(`--age 区间无效：低值 ${low} 大于高值 ${high}`);
  }
  return `${low},${high}`;
}

/** 公司范围码表：与页面下拉一致（0 全部公司 / 1 目前公司 / 2 过往公司） */
export const COMPANY_SCOPE_CODES: Record<string, string> = {
  all: '0',
  current: '1',
  past: '2',
};

/** 校验并规范化公司范围；空串按“全部公司”处理 */
export function resolveCompanyScope(value: string): string {
  if (!value) return COMPANY_SCOPE_CODES.all;
  const code = COMPANY_SCOPE_CODES[value.trim().toLowerCase()];
  if (!code) {
    throw new Error(`--company-scope 取值无效：“${value}”。可选：all（全部公司）| current（目前公司）| past（过往公司）`);
  }
  return code;
}

/** 隐藏已沟通范围：me=隐藏我已沟通（平台 filterChat=1）/ team=隐藏我和同事已沟通（filterChat=2） */
export const HIDE_COMMUNICATED_CODES: Record<string, string> = {
  me: '1',
  team: '2',
};

export function resolveHideCommunicated(value: string): string {
  if (!value) return '';
  const key = value.trim().toLowerCase();
  const code = HIDE_COMMUNICATED_CODES[key];
  if (!code) {
    throw new Error(`--hide-communicated 取值无效：“${value}”。可选：me（隐藏我已沟通）| team（隐藏我和同事已沟通）`);
  }
  return code;
}

function resolveEduLevels(value: string): string[] {
  const normalized = normalizeLiepinDegree(value);
  if (!normalized) return [];
  const code = DEGREE_CODES[normalized];
  if (!code) throw new Error(`--degree 取值无效：“${value}”。可选：不限|博士|硕士|本科|大专|中专/中技|高中|初中及以下`);
  return [code];
}

function resolveAnnualSalary(value: string): { low: string; high: string } {
  const salary = resolveSalary(value);
  if (!salary.low && !salary.high) return { low: '', high: '' };

  return {
    low: salary.low ? String(Number(salary.low) * 12) : '',
    high: salary.high ? String(Number(salary.high) * 12) : '',
  };
}

/** 构建招聘者端人才搜索请求体 */
export function buildSearchBody(params: {
  city?: string;
  key?: string;
  currentPage?: number;
  workYearCode?: string;
  eduLevel?: string;
  industry?: string;
  salaryLow?: string;
  salaryHigh?: string;
  userStatus?: string;
  age?: string;
  company?: string;
  compSearchFilter?: string;
  filterChat?: string;
  filterRead?: string;
  filterDownload?: string;
}) {
  const ckId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
  const cvSearchConditionInputVo = {
    suggestKey: '',
    searchRefer: '1',
    cvSearchForm: 0,
    searchKey: '',
    filterKey: '',
    degrade: '',
    csCreateTimeFlag: '',
    csCreateTime: '',
    csId: '',
    curPage: params.currentPage ?? 0,
    keys: params.key || '',
    showKeys: '',
    searchLevel: '',
    dqs: params.city || '',
    wantDqs: '',
    workyears: params.workYearCode || '0,99',
    eduLevels: params.eduLevel ? [params.eduLevel] : [],
    industrys: params.industry || '',
    jobtitles: '',
    wantIndustrys: '',
    wantJobTitles: '',
    activeStatus: '',
    userStatus: params.userStatus || '',
    yearSalarylow: '',
    yearSalaryhigh: '',
    wantYearSalaryLow: params.salaryLow || '',
    wantYearSalaryHigh: params.salaryHigh || '',
    sex: '',
    age: params.age || '',
    special: '',
    sortflag: '',
    abroadEdu: '',
    abroadExp: '',
    manageExp: '',
    language_skills: '',
    language_content: '',
    filterRead: params.filterRead || '',
    filterChat: params.filterChat || '',
    filterDownload: params.filterDownload || '',
    lastWork: '',
    titleKeys: '',
    titleSearchFilter: '0',
    companyKeys: params.company || '',
    compSearchFilter: params.compSearchFilter || '0',
    interactiveVersion: 'v2',
    jobId: '',
    pubJobTitle: '',
    schoolKindList: [],
    graduationYearList: [],
    eduLevelTzCode: '',
    resLanguage: '',
    pushId: '',
    jobStability: '',
    school: '',
    smartReadToken: '',
    taskId: '',
    searchBatchId: '',
    aimultikeyId: '',
    keysRelation: '',
  };

  const form = new URLSearchParams();
  form.set('cvSearchConditionInputVo', JSON.stringify(cvSearchConditionInputVo));
  form.set('logForm', JSON.stringify({
    skId: '',
    fkId: '',
    ckId,
    searchScene: 'button',
  }));
  return form.toString();
}

/** 映射候选人卡片 */
export function mapJobCard(item: any, rank: number) {
  const latestWork = item.workExpList?.[0] || {};
  const latestEdu = item.eduExpList?.[0] || {};
  return {
    rank,
    name: item.resName || '',
    title: item.wantJobTitle || latestWork.title || '',
    salary: item.wantSalary || '',
    // --city 过滤的是现居住地（dqs），显示也必须以现居为准，否则会像"过滤不生效"（issue #13）
    city: item.resDqName || item.wantDq || '',
    want_city: item.wantDq || '',
    experience: item.workYearsShow || '',
    degree: item.resEdulevelName || latestEdu.eduDegreeName || '',
    company: latestWork.compName || '',
    current_title: latestWork.title || '',
    school: latestEdu.schoolName || '',
    age: item.ageShow || '',
    active_status: item.activeStatus?.name || item.offLineOrRefreshTime || '',
    resume_id: String(item.resIdEncode || ''),
    user_id: String(item.usercId || ''),
    im_id: String(item.imId || ''),
    url: item.resumeUrl || '',
    communicated: Boolean(item.chat),
    viewed: Boolean(item.read),
  };
}

/** 判定是否在搜索相关页面（/search 或 /ai-search） */
export function isSearchPageUrl(url: string): boolean {
  return /^https?:\/\/lpt\.liepin\.com\/(?:ai-)?search(?:[/?#]|$)/.test(String(url || ''));
}

/** 判定是否已切到「普通搜索」页（URL 必须是 /search，不能是 /ai-search 或 /search/ai） */
export function isNormalSearchPageUrl(url: string): boolean {
  try {
    const u = new URL(String(url || ''));
    return u.hostname === 'lpt.liepin.com' && u.pathname.replace(/\/+$/, '') === '/search';
  } catch {
    return false;
  }
}

type NormalSearchTabClick = { ok: boolean; reason?: string; tag?: string; className?: string; error?: string };

/** 点击猎聘搜索页的「普通搜索」页签；点击本身可能改变路由，失败由调用方按 URL 判定。 */
async function clickNormalSearchTab(page: RecruitPage): Promise<NormalSearchTabClick> {
  try {
    return await page.evaluate(() => {
      const norm = (v: unknown) => (v ?? '').toString().replace(/\s+/g, '').trim();
      const visible = (el: Element) => {
        if (!(el instanceof HTMLElement)) return false;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const nodes = Array.from(document.querySelectorAll('a,button,div,span,li,p,[role="tab"]'))
        .filter((el) => norm(el.textContent) === '普通搜索' && visible(el));
      if (nodes.length === 0) return { ok: false, reason: 'not_found' };
      const target = nodes.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return ra.width * ra.height - rb.width * rb.height;
      })[0]!;
      target.scrollIntoView({ block: 'center', inline: 'nearest' });
      (target as HTMLElement).click();
      return {
        ok: true,
        tag: target.tagName,
        className: String((target as HTMLElement).className ?? ''),
      };
    }) as NormalSearchTabClick;
  } catch (error) {
    // 点击可能立即触发 SPA 路由跳转，执行上下文/页面版本随之变化。
    // 不把这类异常当失败，交给调用方用 page.url() 判断是否已切到 /search。
    return { ok: false, reason: 'navigation', error: error instanceof Error ? error.message : String(error) };
  }
}

/** 确保处于猎聘「普通搜索」页；如果落在 /ai-search，点击「普通搜索」页签切回 /search。 */
export async function ensureNormalSearchPage(
  page: RecruitPage,
  options: { waitMs?: number; findMs?: number; settleMs?: number } = {},
): Promise<void> {
  const { waitMs = 10_000, findMs = 5_000, settleMs = 1200 } = options;
  if (isNormalSearchPageUrl(page.url())) return;
  if (!isSearchPageUrl(page.url())) {
    await navigateToLpt(page, '/search', 2);
  }
  if (isNormalSearchPageUrl(page.url())) return;

  let clicked: NormalSearchTabClick = { ok: false, reason: 'not_found' };
  const findDeadline = Date.now() + findMs;
  for (;;) {
    clicked = await clickNormalSearchTab(page);
    if (clicked.ok || clicked.reason !== 'not_found') break;
    if (Date.now() >= findDeadline) break;
    await sleep(300);
  }
  if (!clicked.ok && clicked.reason === 'not_found') {
    throw new Error('当前在猎聘 AI 搜索页，但未找到可见的「普通搜索」页签；未切换，停止搜索。');
  }

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    page.assertAvailable();
    if (isNormalSearchPageUrl(page.url())) {
      await sleep(settleMs);
      page.assertAvailable();
      return;
    }
    await sleep(200);
  }
  page.assertAvailable();
  throw new Error(`点击「普通搜索」后页面未切换到 /search（当前 ${page.url()}）；停止搜索。`);
}

function toNumber(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 把命令参数解析成“请求所需代码 + 可回显的有效值”，搜索与 dry-run 共用 */
export function resolveSearchParams(options: SearchOptions) {
  const {
    query,
    city = '全国',
    experience = '',
    salary = '',
    degree = '',
    industry = '',
    company = '',
    page: pageNumRaw = 1,
    limit: limitRaw = 20,
  } = options;

  const pageNum = Number(pageNumRaw) || 1;
  const limit = Number(limitRaw) || 20;

  const cityCode = city === '全国' ? '' : resolveCity(city);
  const expNorm = normalizeLiepinExperience(experience);
  const workYearCode = expNorm.code;
  const degreeNorm = normalizeLiepinDegree(degree);
  const eduLevel = resolveEduLevels(degreeNorm)[0] || '';
  const industryCode = resolveCode(industry, INDUSTRY_CODES);
  const salaryRange = resolveAnnualSalary(salary);
  const ignored: string[] = [];
  if (expNorm.ignored) ignored.push(expNorm.ignored);
  if (salary.trim() && !salaryRange.low && !salaryRange.high) {
    ignored.push(`薪资「${salary}」无猎聘固定档位，未传给平台，请用本地硬筛`);
  }
  const userStatus = resolveUserStatus(options['user-status'] || '');
  const ageRange = resolveAgeRange(options.age || '');
  const companyKeys = company.trim();
  const compSearchFilter = companyKeys
    ? resolveCompanyScope(options['company-scope'] || '')
    : COMPANY_SCOPE_CODES.all;
  const hideCommunicatedRaw = String(options['hide-communicated'] ?? '').trim().toLowerCase();
  const filterChat = resolveHideCommunicated(hideCommunicatedRaw);
  const hideViewedRaw = options['hide-viewed'];
  const hideViewed = hideViewedRaw === true || hideViewedRaw === 'true' || hideViewedRaw === '1';
  const filterRead = hideViewed ? '1' : '';
  const hideCommunicated = filterChat === '1' ? 'me' : filterChat === '2' ? 'team' : '';

  const effective: SearchEffective = {
    query,
    city,
    experience: expNorm.value,
    salary,
    degree: degreeNorm,
    industry,
    userStatus,
    age: ageRange,
    company: companyKeys,
    companyScope: compSearchFilter,
    hideCommunicated,
    hideViewed,
    page: pageNum,
    limit,
  };

  return {
    cityCode,
    workYearCode,
    eduLevel,
    industryCode,
    salaryRange,
    userStatus,
    ageRange,
    companyKeys,
    compSearchFilter,
    pageNum,
    limit,
    effective,
    ignored,
    resolved: {
      cityCode,
      workYearCode,
      eduLevel,
      industryCode,
      salaryLow: salaryRange.low,
      salaryHigh: salaryRange.high,
      userStatus,
      age: ageRange,
      companyKeys,
      compSearchFilter,
      filterChat,
      filterRead,
    } as Record<string, unknown>,
  };
}

/** 从响应里取平台回显的条件（conditionForm），取不到返回 null */
function extractConditionForm(data: any): Record<string, unknown> | null {
  const raw = data?.data?.conditionForm
    ?? data?.data?.cvSearchResultForm?.conditionForm
    ?? data?.conditionForm;
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return typeof raw === 'object' ? raw : null;
}

const ECHO_KEYS = [
  'keys', 'curPage', 'dqs', 'age', 'eduLevels', 'workyears',
  'userStatus', 'industrys', 'companyKeys', 'compSearchFilter',
  'filterChat', 'filterRead',
];

function pickEcho(source: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ECHO_KEYS) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

function appliedFilters(effective: SearchEffective, resolved: Record<string, unknown>): string[] {
  const applied: string[] = [];
  if (effective.query) applied.push('query');
  if (resolved.cityCode) applied.push('city');
  if (effective.experience && resolved.workYearCode !== '0,99') applied.push('experience');
  if (resolved.salaryLow || resolved.salaryHigh) applied.push('salary');
  if (resolved.eduLevel) applied.push('degree');
  if (resolved.industryCode) applied.push('industry');
  if (effective.userStatus) applied.push('userStatus');
  if (effective.age) applied.push('age');
  if (effective.company) {
    applied.push('company');
    applied.push('companyScope');
  }
  if (resolved.filterChat) applied.push('hideCommunicated');
  if (resolved.filterRead) applied.push('hideViewed');
  return applied;
}

/** 只构造请求、不联网：用于 --dry-run */
export function previewSearch(options: SearchOptions) {
  const p = resolveSearchParams(options);
  const body = buildSearchBody({
    city: p.cityCode,
    key: options.query,
    currentPage: p.pageNum - 1,
    workYearCode: p.workYearCode,
    eduLevel: p.eduLevel,
    industry: p.industryCode,
    salaryLow: p.salaryRange.low,
    salaryHigh: p.salaryRange.high,
    userStatus: p.userStatus,
    age: p.ageRange,
    company: p.companyKeys,
    compSearchFilter: p.compSearchFilter,
    filterChat: String(p.resolved.filterChat || ''),
    filterRead: String(p.resolved.filterRead || ''),
  });
  const params = new URLSearchParams(body);
  return {
    dryRun: true,
    command: 'search',
    effective: p.effective,
    resolved: p.resolved,
    ignored: p.ignored,
    request: {
      cvSearchConditionInputVo: JSON.parse(params.get('cvSearchConditionInputVo') || '{}'),
      logForm: JSON.parse(params.get('logForm') || '{}'),
    },
  };
}

export async function search(page: RecruitPage, options: SearchOptions): Promise<any[]> {
  const startedAt = Date.now();
  const p = resolveSearchParams(options);
  for (const msg of p.ignored) console.error(`提示：${msg}`);

  // 确保在猎聘招聘者「普通搜索」页。2026-12 起 /search 会 302 到 /ai-search，
  // 必须在 AI 搜索页点击「普通搜索」页签切回 /search，不能把 /ai-search 当成已就绪。
  if (!isSearchPageUrl(page.url())) {
    console.error('正在跳转到招聘者端搜索人才...');
  }
  await ensureNormalSearchPage(page);

  const apiUrl = `${LIEPIN_LPT_API}/api/com.liepin.searchfront4r.b.search`;
  const allJobs: any[] = [];
  const seenIds = new Set<string>();
  let currentPage = p.pageNum;
  let total: number | null = null;
  let echo: Record<string, unknown> | null = null;
  let ended = false;
  let pageCapHit = false;

  while (allJobs.length < p.limit) {
    const body = buildSearchBody({
      city: p.cityCode,
      key: options.query,
      currentPage: (currentPage - 1),
      workYearCode: p.workYearCode,
      eduLevel: p.eduLevel,
      industry: p.industryCode,
      salaryLow: p.salaryRange.low,
      salaryHigh: p.salaryRange.high,
      userStatus: p.userStatus,
      age: p.ageRange,
      company: p.companyKeys,
      compSearchFilter: p.compSearchFilter,
      filterChat: String(p.resolved.filterChat || ''),
      filterRead: String(p.resolved.filterRead || ''),
    });

    const data = await lptFetch(page, apiUrl, { body });

    // 检查响应
    if (data.flag !== 1) {
      const msg = data.msg || data.message || JSON.stringify(data).slice(0, 200);
      throw new Error(`搜索失败: ${msg}`);
    }

    const resultForm = data.data?.cvSearchResultForm;
    total = toNumber(resultForm?.totalCount ?? resultForm?.total ?? data.data?.totalCount) ?? total;
    if (!echo) echo = extractConditionForm(data);

    const jobList = resultForm?.cvSearchListFormList || [];
    if (jobList.length === 0) {
      ended = true;
      break;
    }

    for (const item of jobList) {
      const jobId = String(item.resIdEncode || '');
      if (jobId && !seenIds.has(jobId)) {
        seenIds.add(jobId);
        allJobs.push(mapJobCard(item, allJobs.length + 1));
        if (allJobs.length >= p.limit) break;
      }
    }

    currentPage++;

    // 防止无限循环
    if (currentPage > p.pageNum + 10) {
      pageCapHit = true;
      break;
    }

    // 翻页间隔，避免密集请求触发风控
    if (allJobs.length < p.limit) await sleepRandom(800, 2000);
  }

  const effectiveRecord = p.effective as unknown as Record<string, unknown>;
  const hasMore = total !== null ? allJobs.length < total : (ended ? false : null);
  const stopReason: EnvelopeMeta['stopReason'] = allJobs.length >= p.limit
    ? 'limit'
    : ended
      ? 'end'
      : pageCapHit
        ? 'limit'
        : null;

  const meta: EnvelopeMeta = {
    fetchedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    page: p.pageNum,
    pageSize: p.limit,
    hasMore,
    total,
    effective: effectiveRecord,
    resolved: p.resolved,
    queryEcho: echo ? pickEcho(echo) : effectiveRecord,
    queryEchoSource: echo ? 'platform' : 'request',
    applied: appliedFilters(p.effective, p.resolved),
    ignored: p.ignored,
    stopReason,
  };

  return attachMeta(allJobs, meta);
}

/** 搜索结果列定义 */
export const SEARCH_COLUMNS = [
  { header: '#', key: 'rank', width: 4 },
  { header: '候选人', key: 'name', width: 10 },
  { header: '期望职位', key: 'title', width: 24 },
  { header: '薪资', key: 'salary', width: 15 },
  { header: '现居城市', key: 'city', width: 10 },
  { header: '经验', key: 'experience', width: 10 },
  { header: '学历', key: 'degree', width: 10 },
  { header: '当前公司', key: 'company', width: 18 },
  { header: '当前职位', key: 'current_title', width: 18 },
  { header: '简历ID', key: 'resume_id', width: 23, noTruncate: true },
];

/** 搜索命令定义 */
export const searchCommand = {
  name: 'search',
  description: '搜索人才（招聘者端）',
  args: [
    { name: 'query', type: 'string', required: true, positional: true, help: '搜索关键词（岗位名 / 技能 / 公司）' },
    { name: 'city', type: 'string', default: '全国', help: '城市名或代码（如 "北京" / "杭州" / "410"），按候选人现居住地过滤；期望城市见输出的 want_city' },
    { name: 'experience', type: 'string', default: '', help: '工作经验：应届/1年以内/1-3年/3-5年/5-10年/10年以上；也接受计划写法（如 3年及以上，无法精确匹配时跳过并本地筛）' },
    { name: 'salary', type: 'string', default: '', help: '月薪范围：3K以下/3-5K/5-10K/10-15K/15-20K/20-30K/30-50K/50K以上；未命中平台档位不传并本地筛' },
    { name: 'degree', type: 'string', default: '', help: '学历：大专/本科/硕士/博士；也接受计划写法（本科及以上→本科、硕士及以上→硕士、大专及以上→大专）' },
    { name: 'industry', type: 'string', default: '', help: '行业（如 "互联网" / "金融"）' },
    { name: 'company', type: 'string', default: '', help: '公司名关键词（如 "华为"），与关键词按 AND 组合；不传则不限公司' },
    { name: 'company-scope', type: 'string', default: '', help: '公司范围：all 全部公司（默认）/ current 目前公司 / past 过往公司' },
    { name: 'hide-communicated', type: 'string', default: '', help: '隐藏已沟通：me 隐藏我已沟通 / team 隐藏我和同事已沟通（平台 filterChat）' },
    { name: 'hide-viewed', type: 'boolean', default: false, help: '隐藏已查看（平台查看情况筛选 filterRead）' },
    { name: 'user-status', type: 'string', default: '', help: '求职状态，逗号多选：1离职找工作/2在职急寻/3在职暂不跳/4在校不找/5在校看机会/6在校可到岗/7离校找工作（如 "1,2,7"）' },
    { name: 'age', type: 'string', default: '', help: '年龄区间 "低,高"（如 "25,35"）' },
    { name: 'page', type: 'int', default: 1, help: '页码（1-based）' },
    { name: 'limit', type: 'int', default: 20, help: '返回条数（1-40）' },
    { name: 'dry-run', type: 'boolean', default: false, help: '只打印将要发送的请求，不联网' },
  ],
  columns: SEARCH_COLUMNS,
  func: search,
  dryRun: (options: SearchOptions) => previewSearch(options),
};
