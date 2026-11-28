import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { TextGenerationClient } from '../llm/types.js';
import type { TranslationConfig } from '../config/types.js';
import { ensureDirectory, pathExists, readTextFile, writeTextFile } from '../storage/file-system.js';

const MAX_GLOSSARY_SOURCE_CHARS = 6000;

/**
 * 翻译前基于论文标题、摘要与各级小节标题提取核心术语表。
 * 结果独立缓存；失败时降级返回空字符串，不阻塞主翻译流程。
 */
export async function extractPaperGlossary(input: {
  markdown: string;
  title: string;
  config: TranslationConfig;
  client: TextGenerationClient;
}): Promise<string> {
  const digest = buildGlossaryDigest(input.title, input.markdown);
  if (!digest) {
    return '';
  }

  await ensureDirectory(input.config.cacheDir);
  const key = createHash('sha256')
    .update('glossary-v1\n')
    .update(input.config.provider)
    .update('\n')
    .update(input.config.preset ?? '')
    .update('\n')
    .update(input.config.baseUrl)
    .update('\n')
    .update(input.config.model)
    .update('\n')
    .update(digest)
    .digest('hex');

  const cachePath = join(input.config.cacheDir, `glossary-${key}.txt`);
  if (await pathExists(cachePath)) {
    return (await readTextFile(cachePath)).trim();
  }

  try {
    const raw = await input.client.generateText({
      systemPrompt: [
        '你是学术论文术语校对专家。',
        '请从给定的论文标题、摘要和章节标题中提取 10 到 25 个最核心的专业术语、模型名或方法缩写，给出统一中文译名。',
        '输出格式：每行一条，格式为 "English Term => 中文译名"（专有名词、数据集名、模型名建议保留英文，例如 "Transformer => Transformer"）。',
        '不要输出任何开场白、序号或额外解释。'
      ].join('\n'),
      userPrompt: digest
    });

    const normalized = raw
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-*\d.\s]+/, '').trim())
      .filter((line) => line.includes('=>') || line.includes('->'))
      .slice(0, 30)
      .join('\n');

    if (normalized) {
      await writeTextFile(cachePath, normalized);
    }
    return normalized;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[Translation] 术语表预提取失败，已降级为无术语表翻译：${message}`);
    return '';
  }
}

/**
 * 抽取标题、摘要前段与所有 Markdown 标题作为轻量输入，避免把全文喂给术语提取步骤。
 */
export function buildGlossaryDigest(title: string, markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const headings = lines
    .filter((line) => /^#{1,3}\s+/.test(line.trim()))
    .map((line) => line.trim())
    .slice(0, 60);

  // 取前 3500 字符作为摘要与引言上下文（足够覆盖标题、Abstract 和核心概念定义）。
  const opening = markdown.slice(0, 3500).trim();
  const combined = [
    `标题：${title}`,
    headings.length > 0 ? `章节目录：\n${headings.join('\n')}` : '',
    opening ? `开头与摘要摘录：\n${opening}` : ''
  ]
    .filter(Boolean)
    .join('\n\n');

  return combined.slice(0, MAX_GLOSSARY_SOURCE_CHARS);
}
