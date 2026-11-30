import { stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { AppConfig } from '../config/types.js';
import { enrichPaperMetadata } from '../metadata/enrich-paper-metadata.js';
import { applyPaperMetadataOverride, createPaperFrontmatter, extractPaperMetadata } from '../metadata/extract-paper-metadata.js';
import { autoLinkMarkdown } from '../obsidian/auto-link.js';
import { createReferenceStubs } from '../obsidian/create-reference-stubs.js';
import { discoverReferenceAliases } from '../obsidian/discover-reference-aliases.js';
import { exportObsidianDatabase } from '../obsidian/export-database.js';
import { exportNotes } from '../obsidian/export-notes.js';
import { extractStructuredReferences } from '../obsidian/extract-structured-references.js';
import { extractWikiLinksFromMarkdown } from '../obsidian/extract-wikilinks.js';
import { createQualityReport } from '../quality/report.js';
import { generateReadingAssets } from '../reading/generate-reading-assets.js';
import { parseDocument, type DocumentParserEngine } from '../storage/document-parser.js';
import { copyDirectory, ensureDirectory, pathExists, readTextFile, writeJsonFile } from '../storage/file-system.js';
import { findPrimaryMarkdown } from '../storage/mineru-runner.js';
import { translateMarkdownInChunks, type TranslateMarkdownResult } from '../translation/translate-markdown.js';
import { createFrontmatter } from '../utils/frontmatter.js';
import { sha256File } from '../utils/hash.js';
import { detectMarkdownLanguage } from '../utils/language.js';
import { rewriteMarkdownAssetLinks } from '../utils/markdown-links.js';
import { extractFirstHeading } from '../utils/markdown-title.js';
import { toSlug } from '../utils/slug.js';
import { buildIndexNoteBody } from './index-note.js';
import { cleanManagedDocumentFiles } from './safe-vault-cleanup.js';

export interface ImportPdfInput {
  pdfPath: string;
  config: AppConfig;
  /** 可选：显式传入 arXiv ID（未传时也会尝试从文件名自动识别） */
  arxivId?: string | undefined;
  onStep?: ImportPipelineStepCallback | undefined;
  /** 已完成阶段集合，用于断点续跑时跳过已成功的阶段 */
  completedSteps?: Set<ImportPipelineStep> | undefined;
}

export type ImportPipelineStep = 'upload' | 'mineru' | 'normalize' | 'translate' | 'obsidian_export' | 'quality_check';
export type ImportPipelineStepStatus = 'running' | 'completed' | 'failed' | 'skipped';
export type ImportPipelineStepCallback = (event: {
  step: ImportPipelineStep;
  status: ImportPipelineStepStatus;
  message?: string | undefined;
}) => Promise<void> | void;

export const importPipelineSteps = [
  'upload',
  'mineru',
  'normalize',
  'translate',
  'obsidian_export',
  'quality_check'
] as const satisfies readonly ImportPipelineStep[];

export interface ImportPdfResult {
  sourceHash: string;
  mineruOutputDir?: string;
  slug: string;
  originalNotePath: string;
  translatedNotePath: string;
  bilingualNotePath?: string | undefined;
  indexNotePath: string;
  databaseNotePath?: string | undefined;
  referenceStubCount?: number | undefined;
  /** 质量报告结论；needs_review 表示产物可用但有警告，需要人工检查 report.json */
  qualityStatus?: 'completed' | 'needs_review' | undefined;
  qualityWarningCount?: number | undefined;
  configSummary?: {
    parserEngine?: DocumentParserEngine | undefined;
    mineruMode: string;
    mineruBackend: string;
    translationEnabled: boolean;
    translationSkipped: boolean;
    translationProvider?: string;
    translationModel?: string;
    readingAssetsEnabled: boolean;
  } | undefined;
}

export function getMineruOutputDir(outputDir: string, pdfPath: string, sourceHash: string): string {
  const sourceSlug = toSlug(basename(pdfPath, '.pdf'));
  const hashSlug = sourceHash.replace(/[^a-zA-Z0-9]+/g, '-');
  return join(outputDir, `${sourceSlug.slice(0, 15)}-${hashSlug.slice(0, 16)}`);
}

export async function importPdf(input: ImportPdfInput): Promise<ImportPdfResult> {
  const resume = input.completedSteps ?? new Set<ImportPipelineStep>();

  // ── 1. upload ──────────────────────────────────────────────────
  await notifyStep(input, 'upload', 'running');
  const sourceStats = await stat(input.pdfPath);
  if (!sourceStats.isFile()) {
    throw new Error(`PDF path is not a file: ${input.pdfPath}`);
  }
  const sourceHash = await sha256File(input.pdfPath);
  await notifyStep(input, 'upload', 'completed');

  const baseName = basename(input.pdfPath, '.pdf');
  const sourceSlug = toSlug(baseName);
  const mineruOutputRoot = getMineruOutputDir(input.config.mineru.outputDir, input.pdfPath, sourceHash);
  await ensureDirectory(mineruOutputRoot);

  // ── 2. mineru / arxiv-html ─────────────────────────────────────
  let parserEngine: DocumentParserEngine = 'mineru';
  if (resume.has('mineru')) {
    await notifyStep(input, 'mineru', 'skipped', '断点续跑：已有解析产物');
  } else {
    await notifyStep(input, 'mineru', 'running');
    const parseResult = await parseDocument({
      pdfPath: input.pdfPath,
      outputDir: mineruOutputRoot,
      mineruConfig: input.config.mineru,
      arxivId: input.arxivId,
      onStatus: async (message) => {
        await notifyStep(input, 'mineru', 'running', message);
      }
    });
    parserEngine = parseResult.engine;
    await notifyStep(
      input,
      'mineru',
      'completed',
      parserEngine === 'arxiv-html' ? `已通过 arXiv HTML 直转（${parseResult.arxivId}）` : undefined
    );
  }

  // ── 3. normalize（仅清理受管文件，保护用户手写笔记）─────────────
  await notifyStep(input, 'normalize', 'running');
  const primaryMarkdownPath = await findPrimaryMarkdown(mineruOutputRoot, 'document');
  const originalMarkdown = await readTextFile(primaryMarkdownPath);
  const originalTitle = extractFirstHeading(originalMarkdown) ?? baseName;
  const slug = await resolveUniqueSlug({
    baseSlug: toSlug(originalTitle) || sourceSlug,
    documentDirRoot: join(input.config.vault.path, input.config.vault.documentDir),
    sourceHash
  });
  const documentRoot = join(input.config.vault.path, input.config.vault.documentDir, slug);

  if (resume.has('normalize')) {
    await notifyStep(input, 'normalize', 'skipped', '断点续跑：已有规范化产物');
  } else {
    await cleanManagedDocumentFiles({ documentRoot, slug, config: input.config });
    const mineruImagesRoot = join(dirname(primaryMarkdownPath), 'images');
    const documentImagesRoot = join(documentRoot, input.config.vault.imageDirName);
    await ensureDirectory(documentRoot);
    if (await pathExists(mineruImagesRoot)) {
      await copyDirectory(mineruImagesRoot, documentImagesRoot);
    }
    await notifyStep(input, 'normalize', 'completed');
  }

  const linkedOriginalMarkdown = rewriteMarkdownAssetLinks({
    markdown: originalMarkdown,
    noteDirRelativeToVaultRoot: join(input.config.vault.documentDir, slug),
    noteFileName: `${slug}.original.md`,
    assetRootFromVault: join(input.config.vault.documentDir, slug, input.config.vault.imageDirName)
  });

  // ── 4. translate ───────────────────────────────────────────────
  const languageDetection = detectMarkdownLanguage(linkedOriginalMarkdown);
  const translationSkipped = languageDetection.language === 'zh-CN' || input.config.translation.enabled === false;
  const translated = await runTranslationStage({
    input,
    resume,
    documentRoot,
    slug,
    linkedOriginalMarkdown,
    originalTitle,
    translationSkipped
  });

  // ── 5. enrich（并行执行元数据补全与引用别名发现，再生成双链与阅读材料）──
  const excludeTargets = [
    join(input.config.vault.documentDir, slug, `${slug}.original`),
    join(input.config.vault.documentDir, slug, `${slug}.zh`),
    join(input.config.vault.documentDir, slug, `${slug}.bilingual`),
    join(input.config.vault.documentDir, slug, `${slug}.index`)
  ];

  const detectedPaperMetadata = extractPaperMetadata({
    markdown: linkedOriginalMarkdown,
    title: originalTitle,
    slug,
    pdfPath: input.pdfPath,
    config: input.config.metadata
  });

  const [referenceAliasDiscovery, enriched] = await Promise.all([
    discoverReferenceAliases({
      markdown: [linkedOriginalMarkdown, translated.markdown].join('\n\n'),
      vaultPath: input.config.vault.path,
      config: input.config.obsidian.autoLink,
      excludeTargets
    }),
    enrichPaperMetadata({
      metadata: detectedPaperMetadata,
      config: input.config.metadata
    })
  ]);

  const autoLinked = await autoLinkMarkdown({
    markdown: translated.markdown,
    vaultPath: input.config.vault.path,
    config: input.config.obsidian.autoLink,
    excludeTargets,
    extraCandidates: referenceAliasDiscovery.aliases
  });
  const translatedBody = autoLinked.markdown;
  const translatedTitle = translationSkipped
    ? originalTitle
    : extractFirstHeading(translatedBody) ?? `${originalTitle} 中文翻译`;

  const paperMetadata = applyPaperMetadataOverride({
    metadata: enriched.metadata,
    slug,
    pdfPath: input.pdfPath,
    config: input.config.metadata
  });
  const paperMetadataForNotes = {
    ...paperMetadata,
    translatedTitle,
    metadataSources: enriched.sources
  };
  const paperFrontmatter = createPaperFrontmatter(paperMetadataForNotes);

  const createdAt = new Date().toISOString();
  const originalNote = createFrontmatter({
    title: originalTitle,
    ...paperFrontmatter,
    lang: languageDetection.language,
    sourceHash,
    sourcePdf: `./${basename(input.pdfPath)}`,
    translatedNote: translationSkipped ? undefined : `[[${slug}.zh]]`,
    indexNote: `[[${slug}.index]]`,
    createdAt,
    translationProvider: input.config.translation.provider,
    translationModel: input.config.translation.model,
    detectedSourceLanguage: languageDetection.language,
    translationSkipped
  }, linkedOriginalMarkdown);

  const translatedNote = createFrontmatter({
    title: translatedTitle,
    ...paperFrontmatter,
    lang: 'zh-CN',
    sourceHash,
    originalNote: `[[${slug}.original]]`,
    indexNote: `[[${slug}.index]]`,
    createdAt,
    translationProvider: input.config.translation.provider,
    translationModel: input.config.translation.model,
    detectedSourceLanguage: languageDetection.language,
    translationSkipped
  }, translatedBody);

  const bilingualNote = translated.bilingualMarkdown
    ? createFrontmatter({
      title: `${translatedTitle}（双语对照）`,
      ...paperFrontmatter,
      lang: 'zh-CN',
      type: 'bilingual',
      sourceHash,
      originalNote: `[[${slug}.original]]`,
      translatedNote: `[[${slug}.zh]]`,
      indexNote: `[[${slug}.index]]`,
      createdAt
    }, translated.bilingualMarkdown)
    : undefined;

  const actualLinkedReferences = extractWikiLinksFromMarkdown({
    markdown: [originalNote, translatedNote].join('\n\n'),
    excludeTargets
  });

  const readingAssets = await generateReadingAssets({
    slug,
    title: originalTitle,
    translatedTitle,
    originalMarkdown: linkedOriginalMarkdown,
    translatedMarkdown: translatedBody,
    documentRoot,
    translationConfig: input.config.translation,
    config: input.config.readingAssets,
    sourceHash,
    createdAt
  });

  const indexNote = createFrontmatter({
    title: translatedTitle,
    ...paperFrontmatter,
    type: 'index',
    sourceHash,
    createdAt
  }, buildIndexNoteBody({
    slug,
    translatedTitle,
    pdfPath: input.pdfPath,
    detectedLanguage: languageDetection.language,
    translationSkipped,
    hasBilingualNote: Boolean(bilingualNote),
    readingAssets,
    metadata: paperMetadataForNotes,
    linkedReferences: actualLinkedReferences,
    discoveredReferenceAliasCount: referenceAliasDiscovery.discoveredCount
  }));

  // ── 6. obsidian_export ─────────────────────────────────────────
  let exportedNotes: Awaited<ReturnType<typeof exportNotes>> | undefined;
  let referenceStubCount: number | undefined;
  if (resume.has('obsidian_export')) {
    await notifyStep(input, 'obsidian_export', 'skipped', '断点续跑：已有导出产物');
  } else {
    await notifyStep(input, 'obsidian_export', 'running');
    exportedNotes = await exportNotes({
      config: input.config,
      slug,
      pdfPath: input.pdfPath,
      originalNote,
      translatedNote,
      bilingualNote,
      indexNote,
      documentRoot
    });

    // 结构化参考文献：只从原文的参考文献章节提取，避免译文标题产生重复桩笔记。
    const structuredRefs = extractStructuredReferences(linkedOriginalMarkdown);
    const stubResult = await createReferenceStubs({
      references: structuredRefs,
      citingPaperSlug: slug,
      citingPaperTitle: translatedTitle,
      vaultPath: input.config.vault.path,
      documentDir: input.config.vault.documentDir,
      excludeTargets
    });
    referenceStubCount = stubResult.createdCount;

    await notifyStep(
      input,
      'obsidian_export',
      'completed',
      stubResult.createdCount > 0 ? `已创建 ${stubResult.createdCount} 个参考文献桩笔记` : undefined
    );
  }

  // ── 7. quality_check ───────────────────────────────────────────
  const reportPath = join(documentRoot, input.config.quality.reportFileName);
  let qualitySummary: { status: 'completed' | 'needs_review'; warningCount: number } | undefined;
  if (resume.has('quality_check')) {
    await notifyStep(input, 'quality_check', 'skipped', '断点续跑：已有质检报告');
    qualitySummary = await readQualitySummary(reportPath);
  } else {
    await notifyStep(input, 'quality_check', 'running');
    const report = await createQualityReport({
      originalNotePath: join(documentRoot, `${slug}.original.md`),
      translatedNotePath: join(documentRoot, `${slug}.zh.md`),
      originalNote,
      translatedNote,
      translatedChunks: translated.chunks,
      translationSkipped,
      detectedSourceLanguage: languageDetection.language,
      autoLinkedReferenceCount: actualLinkedReferences.length,
      discoveredReferenceAliasCount: referenceAliasDiscovery.discoveredCount,
      metadataFieldCount: Object.keys(paperFrontmatter).length,
      metadataSources: enriched.sources,
      metadataWarnings: enriched.warnings,
      metadataCacheHits: enriched.cacheHits,
      translationWarnings: translated.warnings,
      readingAssets,
      reportPath
    });
    qualitySummary = { status: report.status, warningCount: report.warnings.length };
    await notifyStep(
      input,
      'quality_check',
      'completed',
      report.status === 'needs_review'
        ? `需复核：${report.warnings.length} 条警告，见 ${input.config.quality.reportFileName}`
        : undefined
    );
  }

  const databaseNotePath = await exportObsidianDatabase(input.config);
  await writeJsonFile(join(mineruOutputRoot, 'import-result.json'), {
    sourceHash,
    slug,
    databaseNotePath
  });

  return {
    sourceHash,
    mineruOutputDir: mineruOutputRoot,
    slug,
    originalNotePath: exportedNotes?.originalNotePath ?? join(documentRoot, `${slug}.original.md`),
    translatedNotePath: join(documentRoot, `${slug}.zh.md`),
    bilingualNotePath: exportedNotes?.bilingualNotePath ?? (bilingualNote ? join(documentRoot, `${slug}.bilingual.md`) : undefined),
    indexNotePath: join(documentRoot, `${slug}.index.md`),
    databaseNotePath,
    referenceStubCount,
    qualityStatus: qualitySummary?.status,
    qualityWarningCount: qualitySummary?.warningCount,
    configSummary: {
      parserEngine,
      mineruMode: input.config.mineru.mode,
      mineruBackend: input.config.mineru.backend,
      translationEnabled: input.config.translation.enabled !== false,
      translationSkipped,
      translationProvider: input.config.translation.provider,
      translationModel: input.config.translation.model,
      readingAssetsEnabled: input.config.readingAssets.enabled
    }
  };
}

async function runTranslationStage(params: {
  input: ImportPdfInput;
  resume: Set<ImportPipelineStep>;
  documentRoot: string;
  slug: string;
  linkedOriginalMarkdown: string;
  originalTitle: string;
  translationSkipped: boolean;
}): Promise<TranslateMarkdownResult> {
  if (params.resume.has('translate')) {
    await notifyStep(params.input, 'translate', 'skipped', '断点续跑：已有翻译产物');
    const existingTranslatedPath = join(params.documentRoot, `${params.slug}.zh.md`);
    if (await pathExists(existingTranslatedPath)) {
      const existingContent = await readTextFile(existingTranslatedPath);
      const bodyMatch = /^---\n[\s\S]*?\n---\n?/.exec(existingContent);
      return { markdown: bodyMatch ? existingContent.slice(bodyMatch[0].length) : existingContent, warnings: [], chunks: [] };
    }
    return { markdown: params.linkedOriginalMarkdown, warnings: [], chunks: [] };
  }

  await notifyStep(params.input, 'translate', params.translationSkipped ? 'skipped' : 'running');
  if (params.translationSkipped) {
    return { markdown: params.linkedOriginalMarkdown, warnings: [], chunks: [] };
  }

  const translated = await translateMarkdownInChunks({
    markdown: params.linkedOriginalMarkdown,
    title: params.originalTitle,
    config: params.input.config.translation,
    onProgress: async (event) => {
      const tag = event.skipped ? '跳过参考文献' : event.cacheHit ? '缓存命中' : '翻译完成';
      await notifyStep(params.input, 'translate', 'running', `翻译进度 ${event.completed}/${event.total}（${tag}）`);
    }
  });
  await notifyStep(params.input, 'translate', 'completed');
  return translated;
}

async function resolveUniqueSlug(input: {
  baseSlug: string;
  documentDirRoot: string;
  sourceHash: string;
}): Promise<string> {
  const owner = await readIndexSourceHash(join(input.documentDirRoot, input.baseSlug, `${input.baseSlug}.index.md`));
  if (!owner || owner === input.sourceHash) {
    return input.baseSlug;
  }
  return `${input.baseSlug}-${input.sourceHash.replace(/^sha256:/, '').slice(0, 8)}`;
}

async function readIndexSourceHash(indexPath: string): Promise<string | undefined> {
  if (!(await pathExists(indexPath))) return undefined;
  const content = await readTextFile(indexPath);
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(content)?.[1] ?? '';
  return /^sourceHash:\s*["']?([^"'\s]+)/m.exec(frontmatter)?.[1];
}

async function readQualitySummary(reportPath: string): Promise<{ status: 'completed' | 'needs_review'; warningCount: number } | undefined> {
  if (!(await pathExists(reportPath))) return undefined;
  try {
    const report = JSON.parse(await readTextFile(reportPath)) as { status?: unknown; warnings?: unknown };
    if (report.status !== 'completed' && report.status !== 'needs_review') return undefined;
    return { status: report.status, warningCount: Array.isArray(report.warnings) ? report.warnings.length : 0 };
  } catch {
    return undefined;
  }
}

async function notifyStep(
  input: ImportPdfInput,
  step: ImportPipelineStep,
  status: ImportPipelineStepStatus,
  message?: string
): Promise<void> {
  await input.onStep?.({ step, status, message });
}
