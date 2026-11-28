import { OllamaClient } from './ollama-client.js';
import { OpenAICompatibleClient } from './openai-compatible-client.js';
import type { TextGenerationClient, TextGenerationClientConfig } from './types.js';

export function createTextGenerationClient(config: TextGenerationClientConfig): TextGenerationClient {
  if (config.provider === 'ollama') {
    return new OllamaClient(config);
  }
  return new OpenAICompatibleClient(config);
}
