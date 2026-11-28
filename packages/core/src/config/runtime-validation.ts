import type { AppConfig } from './types.js';

export type RawConfigData = Record<string, unknown>;

interface ValidationIssue {
  path?: Array<string | number>;
  message?: string;
  code?: string;
  values?: unknown[];
}

export interface RuntimeValidationOptions {
  /** arXiv 论文且开启 preferArxivHtml 时，允许在未配置 MinerU Token 时继续尝试 HTML 直转 */
  skipMineruCheck?: boolean | undefined;
}

/**
 * 运行时配置预检：在调用外部服务前尽早暴露无效 URL、占位符或缺失环境变量。
 */
export function validateRuntimeConfig(config: AppConfig, options?: RuntimeValidationOptions): void {
  const issues: string[] = [];
  if (!options?.skipMineruCheck) {
    validateMineruRuntimeConfig(config, issues);
  }
  validateTranslationRuntimeConfig(config, issues);

  if (issues.length > 0) {
    throw new Error(`配置预检失败：${issues.join('；')}`);
  }
}

/**
 * 将 zod 校验异常格式化为可读中文提示。
 */
export function formatConfigError(error: unknown): string {
  const issues = extractIssues(error);
  if (issues.length === 0) {
    return error instanceof Error ? error.message : String(error);
  }

  return issues.map(formatIssue).join('\n');
}

/**
 * 规范化原始配置对象（兼容历史配置字段，如 translation.provider: deepseek）。
 */
export function normalizeRawConfigData(data: RawConfigData): RawConfigData {
  const next = structuredClone(data);
  const translation = ensureRecord(next, 'translation');
  if (translation.provider === 'deepseek') {
    translation.provider = 'openai-compatible';
    translation.preset = translation.preset ?? 'deepseek';
  }
  const metadata = ensureRecord(next, 'metadata');
  const online = ensureRecord(metadata, 'online');
  const providers = Array.isArray(online.providers) ? online.providers : ['crossref', 'openalex'];
  const supportedProviders = providers.filter((provider) => provider === 'crossref' || provider === 'openalex');
  online.providers = supportedProviders.length > 0 ? supportedProviders : ['crossref', 'openalex'];
  return next;
}

function extractIssues(error: unknown): ValidationIssue[] {
  if (typeof error !== 'object' || error === null) return [];
  const candidate = error as { issues?: unknown };
  if (!Array.isArray(candidate.issues)) return [];
  return candidate.issues.filter((issue): issue is ValidationIssue => typeof issue === 'object' && issue !== null);
}

function formatIssue(issue: ValidationIssue): string {
  const path = issue.path?.length ? issue.path.join('.') : '配置';
  if (issue.code === 'invalid_value' && issue.values?.length) {
    return `${path} 的值不受支持。当前可用值：${issue.values.join('、')}。`;
  }
  return `${path}: ${issue.message ?? '配置不合法'}`;
}

function validateTranslationRuntimeConfig(config: AppConfig, issues: string[]): void {
  const translation = config.translation;
  const needsAi = translation.enabled !== false || config.readingAssets.enabled;
  if (!needsAi) return;

  if (translation.provider === 'ollama') {
    validateBaseUrl('translation.baseUrl', translation.baseUrl, issues);
    return;
  }

  validateBaseUrl('translation.baseUrl', translation.baseUrl, issues);
  validatePlaceholder('translation.baseUrl', translation.baseUrl, issues);
  validateOpenAiCompatibleEndpoint(translation.baseUrl, issues);
  validateApiKey('translation.apiKeyEnv', translation.apiKey, translation.apiKeyEnv, issues);
}

function validateMineruRuntimeConfig(config: AppConfig, issues: string[]): void {
  const mineru = config.mineru;
  if (mineru.mode === 'official') {
    validateApiKey('mineru.apiTokenEnv', undefined, mineru.apiTokenEnv ?? 'MINERU_OFFICIAL_API_TOKEN', issues);
  }
  if (mineru.mode === 'local' && mineru.apiUrl) {
    validateBaseUrl('mineru.apiUrl', mineru.apiUrl, issues);
    validatePlaceholder('mineru.apiUrl', mineru.apiUrl, issues);
  }
}

function validateBaseUrl(path: string, value: string, issues: string[]): void {
  try {
    new URL(value);
  } catch {
    issues.push(`${path} 不是有效 URL，请在设置页重新选择服务或填写完整地址`);
  }
}

function validatePlaceholder(path: string, value: string, issues: string[]): void {
  if (/[<>{}]|YOUR_|REPLACE_|example\.com/i.test(value)) {
    issues.push(`${path} 仍包含占位符，请替换为真实服务地址`);
  }
}

function validateOpenAiCompatibleEndpoint(baseUrl: string, issues: string[]): void {
  if (/\/chat\/completions\/?$/i.test(baseUrl)) {
    issues.push('translation.baseUrl 不要包含 /chat/completions，程序会自动拼接接口路径');
  }
  if (!/api\.cloudflare\.com/i.test(baseUrl)) return;
  if (!/\/accounts\/[^/]+\/ai\/v1\/?$/i.test(baseUrl)) {
    issues.push('Cloudflare Workers AI 地址应为 https://api.cloudflare.com/client/v4/accounts/你的_ACCOUNT_ID/ai/v1');
  }
}

function validateApiKey(path: string, apiKey: string | undefined, apiKeyEnv: string | undefined, issues: string[]): void {
  if (apiKey?.trim()) return;
  const envName = apiKeyEnv?.trim();
  if (!envName) {
    issues.push(`${path} 未配置，请在设置页选择或填写环境变量名`);
    return;
  }
  if (!/^[A-Z_][A-Z0-9_]*$/i.test(envName) || envName.length > 80) {
    issues.push(`${path} 应填写环境变量名，不要填写 Key 或 Token 原文`);
    return;
  }
  if (!process.env[envName]) {
    issues.push(`环境变量 ${envName} 未设置，请在终端设置后重新启动`);
  }
}

function ensureRecord(target: RawConfigData, key: string): RawConfigData {
  if (!isRecord(target[key])) {
    target[key] = {};
  }
  return target[key] as RawConfigData;
}

function isRecord(value: unknown): value is RawConfigData {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
