import { postJsonWithTimeout } from './http-client.js';
import type { GenerateTextInput, TextGenerationClient, TextGenerationClientConfig } from './types.js';

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  error?: {
    message?: string;
  };
}

export class OpenAICompatibleClient implements TextGenerationClient {
  constructor(private readonly config: TextGenerationClientConfig) {}

  async generateText(input: GenerateTextInput): Promise<string> {
    const apiKey = this.resolveApiKey();
    if (!apiKey) {
      throw new Error('缺少 AI 服务 API Key，请配置 translation.apiKeyEnv 或 translation.apiKey。');
    }

    const url = `${this.config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const { response, payload } = await postJsonWithTimeout<ChatCompletionResponse>({
      url,
      headers: { Authorization: `Bearer ${apiKey}` },
      body: {
        model: this.config.model,
        messages: [
          { role: 'system', content: input.systemPrompt },
          { role: 'user', content: input.userPrompt }
        ],
        stream: false
      },
      timeoutMs: 10 * 60 * 1000,
      serviceLabel: 'OpenAI 兼容服务',
      model: this.config.model
    });

    if (!response.ok) {
      const detail = payload.error?.message ?? `HTTP ${response.status}`;
      throw new Error(`OpenAI 兼容服务请求失败：${detail}（url=${url}，model=${this.config.model}）`);
    }

    const content = payload.choices?.[0]?.message?.content?.trim();
    if (!content) {
      throw new Error(payload.error?.message ?? 'OpenAI 兼容服务返回了空内容');
    }
    return content;
  }

  private resolveApiKey(): string | undefined {
    if (this.config.apiKey) return this.config.apiKey;
    if (this.config.apiKeyEnv) return process.env[this.config.apiKeyEnv];
    return undefined;
  }
}
