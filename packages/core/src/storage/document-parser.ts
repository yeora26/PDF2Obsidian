import { join } from 'node:path';
import type { MineruConfig } from '../config/types.js';
import { extractArxivIdFromText, parseArxivHtmlToMarkdown } from './arxiv-html-parser.js';
import { copyFileTo, deleteFileIfExists } from './file-system.js';
import { runMineru } from './mineru-runner.js';

export type DocumentParserEngine = 'arxiv-html' | 'mineru';

export interface ParseDocumentInput {
  pdfPath: string;
  outputDir: string;
  mineruConfig: MineruConfig;
  arxivId?: string | undefined;
  onStatus?: ((message: string) => Promise<void> | void) | undefined;
}

export interface ParseDocumentResult {
  engine: DocumentParserEngine;
  arxivId?: string | undefined;
  fallbackReason?: string | undefined;
}

/**
 * 统一文档解析入口：
 * - 若输入为 arXiv 论文且启用了 preferArxivHtml（默认开启），优先尝试 arXiv 官方 HTML 直转（免 API/免模型）；
 * - 若该论文没有 HTML 版本或拉取失败，自动回退到 MinerU 解析；
 * - 其他非 arXiv PDF 直接走 MinerU。
 */
export async function parseDocument(input: ParseDocumentInput): Promise<ParseDocumentResult> {
  const preferArxivHtml = input.mineruConfig.preferArxivHtml ?? true;
  const arxivId = input.arxivId ?? extractArxivIdFromText(input.pdfPath);

  if (preferArxivHtml && arxivId) {
    await input.onStatus?.(`检测到 arXiv:${arxivId}，优先尝试 arXiv HTML 直转`);
    const htmlResult = await parseArxivHtmlToMarkdown({
      arxivId,
      outputDir: input.outputDir
    });

    if (htmlResult.parsed) {
      await input.onStatus?.(`arXiv HTML 直转完成（图片 ${htmlResult.imageCount ?? 0} 张，免调用 MinerU）`);
      return {
        engine: 'arxiv-html',
        arxivId
      };
    }

    const reason = htmlResult.reason ?? '未提供 HTML 版本';
    console.warn(`[Parser] arXiv:${arxivId} HTML 直转不可用（${reason}），自动回退到 MinerU 解析。`);
    await input.onStatus?.(`arXiv HTML 不可用（${reason}），回退 MinerU 解析`);

    await runMineruWithSafeCopy(input.pdfPath, input.outputDir, input.mineruConfig);
    return {
      engine: 'mineru',
      arxivId,
      fallbackReason: reason
    };
  }

  await runMineruWithSafeCopy(input.pdfPath, input.outputDir, input.mineruConfig);
  return {
    engine: 'mineru',
    arxivId
  };
}

async function runMineruWithSafeCopy(
  pdfPath: string,
  outputDir: string,
  mineruConfig: MineruConfig
): Promise<void> {
  const safePdfPath = join(outputDir, 'document.pdf');
  await copyFileTo(pdfPath, safePdfPath);

  try {
    await runMineru({
      pdfPath: safePdfPath,
      outputDir,
      command: mineruConfig.command,
      mode: mineruConfig.mode,
      backend: mineruConfig.backend,
      method: mineruConfig.method,
      apiUrl: mineruConfig.apiUrl,
      apiTokenEnv: mineruConfig.apiTokenEnv,
      modelVersion: mineruConfig.modelVersion,
      modelSource: mineruConfig.modelSource,
      formula: mineruConfig.formula,
      table: mineruConfig.table,
      imageAnalysis: mineruConfig.imageAnalysis
    });
  } finally {
    await deleteFileIfExists(safePdfPath);
  }
}
