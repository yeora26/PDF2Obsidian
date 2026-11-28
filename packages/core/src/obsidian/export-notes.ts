import { basename, join } from 'node:path';
import type { AppConfig } from '../config/types.js';
import { copyFileTo, deleteFileIfExists, ensureDirectory, writeTextFile } from '../storage/file-system.js';

export interface ExportNotesInput {
  config: AppConfig;
  slug: string;
  pdfPath: string;
  originalNote: string | undefined;
  translatedNote: string;
  bilingualNote?: string | undefined;
  indexNote: string;
  documentRoot: string;
}

export interface ExportNotesResult {
  originalNotePath?: string | undefined;
  translatedNotePath: string;
  bilingualNotePath?: string | undefined;
  indexNotePath: string;
}

export async function exportNotes(input: ExportNotesInput): Promise<ExportNotesResult> {
  await ensureDirectory(input.documentRoot);

  // 每篇论文导出为 index/zh/original（以及可选 bilingual）笔记；关闭项清理旧文件。
  const originalNotePath = join(input.documentRoot, `${input.slug}.original.md`);
  const translatedNotePath = join(input.documentRoot, `${input.slug}.zh.md`);
  const bilingualNotePath = join(input.documentRoot, `${input.slug}.bilingual.md`);
  const indexNotePath = join(input.documentRoot, `${input.slug}.index.md`);

  if (input.originalNote) {
    await writeTextFile(originalNotePath, input.originalNote);
  } else {
    await deleteFileIfExists(originalNotePath);
  }

  await writeTextFile(translatedNotePath, input.translatedNote);
  if (input.bilingualNote) {
    await writeTextFile(bilingualNotePath, input.bilingualNote);
  } else {
    await deleteFileIfExists(bilingualNotePath);
  }
  await writeTextFile(indexNotePath, input.indexNote);
  // PDF 原件放在同一目录下，Obsidian 内部链接和用户手动归档都更直观。
  await copyFileTo(input.pdfPath, join(input.documentRoot, basename(input.pdfPath)));

  return {
    originalNotePath: input.originalNote ? originalNotePath : undefined,
    translatedNotePath,
    bilingualNotePath: input.bilingualNote ? bilingualNotePath : undefined,
    indexNotePath
  };
}
