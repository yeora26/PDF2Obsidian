import { formatNetworkError, postJsonWithTimeout } from './http-client.js';
import type { GenerateTextInput, TextGenerationClient, TextGenerationClientConfig } from './types.js';

interface OllamaChatResponse {
  message?: {
    role?: string;
    content?: string;
  };
  error?: string;
}

export class OllamaClient implements TextGenerationClient {
  private warmedUp = false;

  constructor(private readonly config: TextGenerationClientConfig) {}

  async warmUp(): Promise<void> {
    if (this.warmedUp) return;

    const url = `${this.resolveBaseUrl()}/api/chat`;
    console.log(`[Ollama] 预热模型 ${this.config.model}…`);

    const maxAttempts = 6;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const { response, payload } = await postJsonWithTimeout<OllamaChatResponse>({
          url,
          body: {
            model: this.config.model,
            messages: [{ role: 'user', content: 'hi' }],
            stream: false,
            think: false,
            options: { num_predict: 1 }
          },
          timeoutMs: 60_000,
          serviceLabel: 'Ollama',
          model: this.config.model
        });

        if (response.ok) {
          this.warmedUp = true;
          console.log(`[Ollama] 模型 ${this.config.model} 已加载`);
          return;
        }

        if (response.status === 404 && attempt < maxAttempts) {
          console.log(`[Ollama] 模型加载中 (${attempt}/${maxAttempts})，等待 10 秒…`);
          await wait(10_000);
          continue;
        }

        throw new Error(`Ollama 预热失败：HTTP ${response.status} ${payload.error ?? ''}`.trim());
      } catch (error) {
        if (attempt >= maxAttempts) throw error;
        console.log(`[Ollama] 预热重试 (${attempt}/${maxAttempts})：${formatNetworkError(error)}`);
        await wait(10_000);
      }
    }
  }

  async generateText(input: GenerateTextInput): Promise<string> {
    await this.warmUp();

    const url = `${this.resolveBaseUrl()}/api/chat`;
    const { response, payload } = await postJsonWithTimeout<OllamaChatResponse>({
      url,
      body: {
        model: this.config.model,
        messages: [
          { role: 'system', content: input.systemPrompt },
          { role: 'user', content: input.userPrompt }
        ],
        stream: false,
        think: false,
        options: {
          temperature: 0.3,
          num_ctx: 32768,
          num_predict: 16384
        }
      },
      timeoutMs: 10 * 60 * 1000,
      serviceLabel: 'Ollama',
      model: this.config.model
    });

    if (!response.ok) {
      throw new Error(`Ollama 请求失败：HTTP ${response.status} ${payload.error ?? ''}`.trim());
    }
    if (payload.error) {
      throw new Error(`Ollama 错误：${payload.error}`);
    }

    const content = payload.message?.content?.trim();
    if (!content) {
      throw new Error('Ollama 返回了空内容');
    }
    return content;
  }

  private resolveBaseUrl(): string {
    let baseUrl = this.config.baseUrl.replace(/\/+$/, '');
    if (/^https:\/\/(localhost|127\.0\.0\.1)/i.test(baseUrl)) {
      baseUrl = baseUrl.replace(/^https:/, 'http:');
    }
    return baseUrl;
  }
}

async function wait(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}
