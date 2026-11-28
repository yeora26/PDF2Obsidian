import { join } from 'node:path';
import type { AppConfig } from '../config/types.js';
import { deleteDirectory, deleteFileIfExists, pathExists } from '../storage/file-system.js';

/**
 * 安全清理论文目录下的受管产物，绝不删除用户在目录内自行添加的手写笔记或附件。
 */
export async function cleanManagedDocumentFiles(input: {
  documentRoot: string;
  slug: string;
  config: AppConfig;
}): Promise<void> {
  if (!(await pathExists(input.documentRoot))) {
    return;
  }

  // 图片目录由解析器完全重建
  await deleteDirectory(join(input.documentRoot, input.config.vault.imageDirName));

  // 仅清理本工具生成的受管笔记与质检报告
  const managedFiles = [
    `${input.slug}.original.md`,
    `${input.slug}.zh.md`,
    `${input.slug}.bilingual.md`,
    `${input.slug}.index.md`,
    input.config.quality.reportFileName,
    input.config.readingAssets.summaryFileName,
    input.config.readingAssets.termsFileName,
    input.config.readingAssets.qaFileName
  ];

  for (const fileName of managedFiles) {
    await deleteFileIfExists(join(input.documentRoot, fileName));
  }
}
