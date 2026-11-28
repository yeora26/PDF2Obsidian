import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { TranslationConfig } from '../config/types.js';
import { chunkMarkdown, type MarkdownChunk } from '../markdown/chunk-markdown.js';
import { ensureDirectory, pathExists, readTextFile, writeTextFile } from '../storage/file-system.js';
import { createTextGenerationClient } from '../llm/create-text-generation-client.js';
import type { TextGenerationClient } from '../llm/types.js';
import { buildBilingualMarkdown, type BilingualChunkPair } from './bilingual.js';
import { extractPaperGlossary } from './extract-glossary.js';
import { buildStructureRepairInstruction, inspectTranslationStructure } from './structure-guard.js';

export interface TranslationProgressEvent {
  completed: number;
  total: number;
  cacheHit: boolean;
  skipped: boolean;
  headingPath: string[];
}

export interface TranslateMarkdownResult {
  markdown: string;
  bilingualMarkdown?: string | undefined;
  glossary?: string | undefined;
  warnings: string[];
  chunks: Array<{
    index: number;
    headingPath: string[];
    cacheHit: boolean;
    skipped?: boolean | undefined;
    charCount: number;
  }>;
}

export async function translateMarkdownInChunks(input: {
  markdown: string;
  title: string;
  config: TranslationConfig;
  client?: TextGenerationClient | undefined;
  onProgress?: ((event: TranslationProgressEvent) => Promise<void> | void) | undefined;
}): Promise<TranslateMarkdownResult> {
  // 翻译按 Markdown 结构分块执行，避免单次请求超过模型上下文，同时尽量保留章节边界。
  const chunks = chunkMarkdown(input.markdown, input.config.chunkCharLimit);
  const client = input.client ?? createTextGenerationClient(input.config);
  const skipReferences = input.config.skipReferences ?? true;
  const glossaryFirst = input.config.glossaryFirst ?? true;
  const concurrency = Math.max(1, input.config.concurrency ?? 3);

  await ensureDirectory(input.config.cacheDir);

  const translatableCount = chunks.filter((chunk) => !(skipReferences && chunk.isReferences)).length;
  console.log(
    `[Translation] Prepared ${chunks.length} chunk(s) (${translatableCount} translatable), concurrency=${concurrency}, max ${input.config.chunkCharLimit} chars each.`
  );

  // 术语表前置：先用低成本抽取核心术语映射，注入各分块提示词以统一全文译名。
  const glossary = glossaryFirst && translatableCount > 0
    ? await extractPaperGlossary({
      markdown: input.markdown,
      title: input.title,
      config: input.config,
      client
    })
    : '';

  const translatedChunks = new Array<string>(chunks.length);
  const bilingualPairs = new Array<BilingualChunkPair>(chunks.length);
  const stats = new Array<TranslateMarkdownResult['chunks'][number]>(chunks.length);
  const warnings: string[] = [];

  let cursor = 0;
  let completedCount = 0;
  const workerCount = Math.min(concurrency, Math.max(chunks.length, 1));

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < chunks.length) {
        const currentIndex = cursor;
        cursor += 1;
        const chunk = chunks[currentIndex];
        if (!chunk) continue;

        if (skipReferences && chunk.isReferences) {
          const original = chunk.content.trim();
          translatedChunks[currentIndex] = original;
          bilingualPairs[currentIndex] = { original, translated: original, skipped: true };
          stats[currentIndex] = {
            index: chunk.index,
            headingPath: chunk.headingPath,
            cacheHit: false,
            skipped: true,
            charCount: chunk.content.length
          };
          completedCount += 1;
          await input.onProgress?.({
            completed: completedCount,
            total: chunks.length,
            cacheHit: false,
            skipped: true,
            headingPath: chunk.headingPath
          });
          continue;
        }

        const cachePath = join(input.config.cacheDir, `${cacheKey(input.config, chunk, glossary)}.md`);
        const cacheHit = await pathExists(cachePath);
        let translated: string;

        if (cacheHit) {
          translated = await readTextFile(cachePath);
        } else {
          const outcome = await translateWithGuardAndRetry({
            client,
            systemPrompt: input.config.systemPrompt,
            title: input.title,
            chunk,
            glossary,
            maxRetries: input.config.maxRetries
          });
          translated = outcome.translated;
          if (outcome.warnings.length > 0) {
            warnings.push(...outcome.warnings.map((w) => `Chunk ${chunk.index + 1}: ${w}`));
          }
          await writeTextFile(cachePath, translated);
        }

        const trimmed = translated.trim();
        translatedChunks[currentIndex] = trimmed;
        bilingualPairs[currentIndex] = {
          original: chunk.content.trim(),
          translated: trimmed
        };
        stats[currentIndex] = {
          index: chunk.index,
          headingPath: chunk.headingPath,
          cacheHit,
          skipped: false,
          charCount: chunk.content.length
        };

        completedCount += 1;
        await input.onProgress?.({
          completed: completedCount,
          total: chunks.length,
          cacheHit,
          skipped: false,
          headingPath: chunk.headingPath
        });
      }
    })
  );

  return {
    markdown: translatedChunks.join('\n\n'),
    bilingualMarkdown: input.config.bilingual ? buildBilingualMarkdown(bilingualPairs) : undefined,
    glossary: glossary || undefined,
    warnings,
    chunks: stats
  };
}

/**
 * 计算单块翻译缓存键。
 * 无术语表时与历史缓存键格式保持 100% 兼容；注入术语表时混入术语内容，防止旧缓存混用。
 */
export function computeTranslationCacheKey(config: TranslationConfig, chunk: MarkdownChunk, glossary = ''): string {
  const hash = createHash('sha256')
    .update(config.provider)
    .update('\n')
    .update(config.preset ?? '')
    .update('\n')
    .update(config.baseUrl)
    .update('\n')
    .update(config.model)
    .update('\n')
    .update(config.systemPrompt)
    .update('\n')
    .update(chunk.content);

  if (glossary) {
    hash.update('\n#glossary\n').update(glossary);
  }

  return hash.digest('hex');
}

function cacheKey(config: TranslationConfig, chunk: MarkdownChunk, glossary: string): string {
  return computeTranslationCacheKey(config, chunk, glossary);
}

async function translateWithGuardAndRetry(input: {
  client: TextGenerationClient;
  systemPrompt: string;
  title: string;
  chunk: MarkdownChunk;
  glossary: string;
  maxRetries: number;
}): Promise<{ translated: string; warnings: string[] }> {
  const translated = await translateWithRetry({
    client: input.client,
    systemPrompt: input.systemPrompt,
    userPrompt: formatChunkPrompt(input.title, input.chunk, input.glossary),
    maxRetries: input.maxRetries
  });

  const guard = inspectTranslationStructure(input.chunk.content, translated);
  if (guard.ok) {
    return { translated, warnings: [] };
  }

  // 结构校验发现图片/公式/代码块缺失或严重截断时，追加明确纠错指令重试一次。
  try {
    const repaired = await translateWithRetry({
      client: input.client,
      systemPrompt: input.systemPrompt,
      userPrompt: formatChunkPrompt(
        input.title,
        input.chunk,
        input.glossary,
        buildStructureRepairInstruction(guard.issues)
      ),
      maxRetries: 1
    });
    const repairedGuard = inspectTranslationStructure(input.chunk.content, repaired);
    if (repairedGuard.ok || repairedGuard.issues.length < guard.issues.length) {
      return { translated: repaired, warnings: repairedGuard.issues };
    }
  } catch {
    // 纠错重试失败时回退首次译文并保留告警，不中断整篇论文。
  }

  return { translated, warnings: guard.issues };
}

async function translateWithRetry(input: {
  client: TextGenerationClient;
  systemPrompt: string;
  userPrompt: string;
  maxRetries: number;
}): Promise<string> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= input.maxRetries; attempt += 1) {
    try {
      return await input.client.generateText({
        systemPrompt: input.systemPrompt,
        userPrompt: input.userPrompt
      });
    } catch (error) {
      lastError = error;
      if (attempt === input.maxRetries) {
        break;
      }
      // 简单线性退避即可覆盖本地模型加载、远端短暂限流等临时失败。
      await wait(1000 * attempt);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function formatChunkPrompt(
  title: string,
  chunk: MarkdownChunk,
  glossary: string,
  repairInstruction?: string
): string {
  const headingPath = chunk.headingPath.length > 0 ? chunk.headingPath.join(' > ') : title;
  const parts = [
    `文档标题：${title}`,
    `当前章节：${headingPath}`,
    `当前分块：${chunk.index + 1}`
  ];

  if (glossary) {
    parts.push('', '全文统一术语表（请严格遵循以下译名）：', glossary);
  }

  if (repairInstruction) {
    parts.push('', repairInstruction);
  }

  parts.push(
    '',
    '请将下面 Markdown 翻译为简体中文，保留 Markdown 结构、标题层级、图片引用、表格、代码块、公式和引用标记。不要添加解释，不要遗漏原文信息。',
    '',
    chunk.content
  );

  return parts.join('\n');
}

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
