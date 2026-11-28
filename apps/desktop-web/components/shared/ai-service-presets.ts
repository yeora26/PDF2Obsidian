import { aiServicePresets, type AiServiceId } from '@pdf2obsidian/core/presets';
import type { ConfigData, SelectOption } from './config-utils';
import { getValue } from './config-utils';

export { aiServicePresets, type AiServiceId };

export const aiServiceOptions: SelectOption[] = Object.values(aiServicePresets).map(({ id, label }) => ({
  value: id,
  label
}));

export function getAiServiceId(data: ConfigData): AiServiceId {
  if (getValue<string>(data, 'translation.provider', 'openai-compatible') === 'ollama') return 'ollama';
  const preset = getValue<string>(data, 'translation.preset', 'custom');
  return preset in aiServicePresets && preset !== 'ollama' ? preset as AiServiceId : 'custom';
}

export function applyAiService(
  serviceId: string,
  onChange: (path: string, value: unknown) => void
): void {
  const preset = serviceId in aiServicePresets ? aiServicePresets[serviceId as AiServiceId] : aiServicePresets.custom;
  onChange('translation.provider', preset.provider);
  onChange('translation.preset', preset.id === 'ollama' ? undefined : preset.id);
  onChange('translation.model', preset.modelPlaceholder === '填写模型名称' ? '' : preset.modelPlaceholder);
  onChange('translation.baseUrl', preset.id === 'custom' ? '' : preset.baseUrlPlaceholder);
  onChange('translation.apiKey', undefined);
  onChange('translation.apiKeyEnv', preset.apiKeyEnvPlaceholder || undefined);
}
