export type AiServiceId = 'deepseek' | 'cloudflare' | 'openai' | 'openrouter' | 'custom' | 'ollama';

export interface AiServicePresetDefinition {
  id: AiServiceId;
  label: string;
  provider: 'openai-compatible' | 'ollama';
  modelPlaceholder: string;
  baseUrlPlaceholder: string;
  apiKeyLabel: string;
  apiKeyEnvPlaceholder: string;
}

/**
 * AI 服务商预设单一数据源（前后端共用）。
 */
export const aiServicePresets: Record<AiServiceId, AiServicePresetDefinition> = {
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    provider: 'openai-compatible',
    modelPlaceholder: 'deepseek-v4-flash',
    baseUrlPlaceholder: 'https://api.deepseek.com',
    apiKeyLabel: 'DeepSeek API Key',
    apiKeyEnvPlaceholder: 'DEEPSEEK_API_KEY'
  },
  cloudflare: {
    id: 'cloudflare',
    label: 'Cloudflare Workers AI',
    provider: 'openai-compatible',
    modelPlaceholder: '@cf/qwen/qwen3-30b-a3b-fp8',
    baseUrlPlaceholder: 'https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/ai/v1',
    apiKeyLabel: 'Cloudflare API Token',
    apiKeyEnvPlaceholder: 'CLOUDFLARE_API_TOKEN'
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    provider: 'openai-compatible',
    modelPlaceholder: '填写模型名称',
    baseUrlPlaceholder: 'https://api.openai.com/v1',
    apiKeyLabel: 'OpenAI API Key',
    apiKeyEnvPlaceholder: 'OPENAI_API_KEY'
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    provider: 'openai-compatible',
    modelPlaceholder: '填写模型名称',
    baseUrlPlaceholder: 'https://openrouter.ai/api/v1',
    apiKeyLabel: 'OpenRouter API Key',
    apiKeyEnvPlaceholder: 'OPENROUTER_API_KEY'
  },
  custom: {
    id: 'custom',
    label: '自定义 OpenAI 兼容服务',
    provider: 'openai-compatible',
    modelPlaceholder: '填写模型名称',
    baseUrlPlaceholder: 'https://example.com/v1',
    apiKeyLabel: 'API Key',
    apiKeyEnvPlaceholder: 'AI_API_KEY'
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama 本地模型',
    provider: 'ollama',
    modelPlaceholder: 'qwen2.5:14b',
    baseUrlPlaceholder: 'http://127.0.0.1:11434',
    apiKeyLabel: '',
    apiKeyEnvPlaceholder: ''
  }
};
