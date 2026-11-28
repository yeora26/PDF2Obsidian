export interface JsonPostOptions {
  url: string;
  headers?: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  serviceLabel: string;
  model: string;
}

/**
 * 统一的 LLM JSON POST 请求封装，集中处理 AbortController 超时、网络错误格式化与非 JSON 响应保护。
 */
export async function postJsonWithTimeout<T>(options: JsonPostOptions): Promise<{ response: Response; payload: T }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);

  let response: Response;
  try {
    response = await fetch(options.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...options.headers
      },
      body: JSON.stringify(options.body),
      signal: controller.signal
    });
  } catch (error) {
    const reason = controller.signal.aborted
      ? `请求超时（${Math.round(options.timeoutMs / 60_000)} 分钟）`
      : formatNetworkError(error);
    throw new Error(`${options.serviceLabel}请求失败：${reason}（url=${options.url}，model=${options.model}）`);
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  if (!text) {
    return { response, payload: {} as T };
  }

  try {
    return { response, payload: JSON.parse(text) as T };
  } catch {
    throw new Error(`${options.serviceLabel}返回了非 JSON 响应：HTTP ${response.status} ${text.slice(0, 500)}`);
  }
}

export function formatNetworkError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause;
  if (typeof cause === 'object' && cause !== null) {
    const record = cause as Record<string, unknown>;
    const code = typeof record.code === 'string' ? `[${record.code}] ` : '';
    const msg = typeof record.message === 'string' ? record.message : error.message;
    return `${code}${msg}`;
  }
  return error.message;
}
