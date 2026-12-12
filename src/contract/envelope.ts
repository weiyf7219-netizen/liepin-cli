/**
 * CLI 机器可读契约（v1）
 *
 * 约定：
 * - 默认输出保持不变；--envelope 时才输出本结构
 * - effective = 实际发出去的参数；queryEcho = 平台回显；两者分开
 * - 取不到的值用 null，不猜
 */

export const SCHEMA_VERSION = 1;

export type StopReason = 'end' | 'limit' | 'risk' | 'auth' | 'budget';

export interface EnvelopeMeta {
  fetchedAt: string;
  durationMs?: number;
  page?: number | null;
  pageSize?: number | null;
  hasMore?: boolean | null;
  total?: number | null;
  effective?: Record<string, unknown>;
  resolved?: Record<string, unknown>;
  queryEcho?: Record<string, unknown> | null;
  queryEchoSource?: 'platform' | 'request' | null;
  applied?: string[];
  ignored?: string[];
  stopReason?: StopReason | null;
  [key: string]: unknown;
}

export interface Envelope {
  schemaVersion: number;
  cliVersion: string;
  command: string;
  ok: true;
  data: unknown;
  meta: EnvelopeMeta;
}

export interface ErrorEnvelope {
  schemaVersion: number;
  cliVersion: string;
  command: string;
  ok: false;
  error: {
    code: string;
    message: string;
    hint: string;
    retryable: boolean;
  };
}

/** 可判别错误：用于把“参数不支持/预算用尽”映射到稳定退出码 */
export class ContractError extends Error {
  readonly code: string;
  readonly hint: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, hint = '', retryable = false) {
    super(message);
    this.name = 'ContractError';
    this.code = code;
    this.hint = hint;
    this.retryable = retryable;
  }
}

export function buildEnvelope(
  command: string,
  data: unknown,
  meta: EnvelopeMeta,
  cliVersion: string,
): Envelope {
  return {
    schemaVersion: SCHEMA_VERSION,
    cliVersion,
    command,
    ok: true,
    data,
    meta,
  };
}

export function buildErrorEnvelope(
  command: string,
  error: unknown,
  cliVersion: string,
): ErrorEnvelope {
  const err = error instanceof Error ? error : new Error(String(error));
  const contract = error instanceof ContractError ? error : null;
  return {
    schemaVersion: SCHEMA_VERSION,
    cliVersion,
    command,
    ok: false,
    error: {
      code: contract?.code ?? err.name ?? 'ERROR',
      message: err.message,
      hint: contract?.hint ?? '',
      retryable: contract?.retryable ?? false,
    },
  };
}

/** 稳定退出码：0 成功，1 一般错误，2 登录失效，3 风控，4 预算，5 能力/参数不支持 */
export function exitCodeForError(error: unknown): number {
  const name = error instanceof Error ? error.name : '';
  if (name === 'AuthExpiredError') return 2;
  if (name === 'RiskControlError') return 3;
  if (error instanceof ContractError) {
    if (error.code === 'BUDGET_EXCEEDED') return 4;
    if (error.code === 'UNSUPPORTED_FILTER' || error.code === 'FEATURE_UNAVAILABLE') return 5;
  }
  return 1;
}

/**
 * 把 meta 挂在数组上（不可枚举），保持既有返回类型不变。
 * 这样 `--json` 仍输出裸数组，现有调用方与测试不受影响。
 */
export function attachMeta<T extends unknown[]>(items: T, meta: EnvelopeMeta): T {
  Object.defineProperty(items, '__meta', {
    value: meta,
    enumerable: false,
    configurable: true,
  });
  return items;
}

export function readMeta(value: unknown): EnvelopeMeta | undefined {
  return (value as { __meta?: EnvelopeMeta } | null | undefined)?.__meta;
}
