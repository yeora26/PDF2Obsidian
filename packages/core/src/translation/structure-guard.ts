export interface StructureGuardResult {
  ok: boolean;
  issues: string[];
}

/**
 * 校验译文相对原文是否保留了关键 Markdown 结构（图片、独立公式、代码块、基本长度）。
 */
export function inspectTranslationStructure(original: string, translated: string): StructureGuardResult {
  const issues: string[] = [];

  const originalImages = extractImagePaths(original);
  const translatedImages = extractImagePaths(translated);
  if (originalImages.length !== translatedImages.length) {
    issues.push(`图片引用数量不一致（原文 ${originalImages.length}，译文 ${translatedImages.length}）`);
  } else {
    const missingImages = originalImages.filter((path) => !translatedImages.includes(path));
    if (missingImages.length > 0) {
      issues.push(`图片路径发生改变或丢失：${missingImages.slice(0, 3).join(', ')}`);
    }
  }

  const originalDisplayMath = countDisplayMathBlocks(original);
  const translatedDisplayMath = countDisplayMathBlocks(translated);
  if (originalDisplayMath > 0 && translatedDisplayMath < originalDisplayMath) {
    issues.push(`独立公式块数量减少（原文 ${originalDisplayMath}，译文 ${translatedDisplayMath}）`);
  }

  const originalCodeFences = countCodeFences(original);
  const translatedCodeFences = countCodeFences(translated);
  if (originalCodeFences !== translatedCodeFences) {
    issues.push(`代码块数量不一致（原文 ${originalCodeFences}，译文 ${translatedCodeFences}）`);
  }

  // 英文翻译为中文通常字符数在原文 25%-90% 之间，低于 10% 基本意味着模型发生严重截断或漏翻。
  const normalizedOriginalLen = original.replace(/\s+/g, '').length;
  const normalizedTranslatedLen = translated.replace(/\s+/g, '').length;
  if (normalizedOriginalLen >= 400 && normalizedTranslatedLen < Math.floor(normalizedOriginalLen * 0.1)) {
    issues.push(`译文明显过短，疑似截断或漏翻（原文 ${normalizedOriginalLen} 字，译文 ${normalizedTranslatedLen} 字）`);
  }

  return {
    ok: issues.length === 0,
    issues
  };
}

export function buildStructureRepairInstruction(issues: string[]): string {
  return [
    '上一次翻译存在以下结构问题，请重新完整翻译并严格修复：',
    ...issues.map((issue, idx) => `${idx + 1}. ${issue}`),
    '务必保留所有图片语法 ![]() 及原路径、所有 $$...$$ 公式块和所有代码块。'
  ].join('\n');
}

function extractImagePaths(markdown: string): string[] {
  return Array.from(markdown.matchAll(/!\[[^\]]*]\(([^)]+)\)/g))
    .map((match) => match[1]?.trim() ?? '')
    .filter(Boolean);
}

function countDisplayMathBlocks(markdown: string): number {
  const matches = markdown.match(/\$\$[\s\S]*?\$\$/g);
  return matches ? matches.length : 0;
}

function countCodeFences(markdown: string): number {
  const matches = markdown.match(/^```/gm);
  return matches ? Math.floor(matches.length / 2) : 0;
}
