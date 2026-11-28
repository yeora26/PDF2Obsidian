export interface BilingualChunkPair {
  original: string;
  translated: string;
  skipped?: boolean | undefined;
}

/**
 * 基于分块对应关系生成中英双语对照 Markdown（零额外 LLM 调用）。
 * 中文译文作为主阅读流，原文折叠在 Obsidian callout 中，按需展开核对。
 */
export function buildBilingualMarkdown(pairs: BilingualChunkPair[]): string {
  const sections: string[] = [];

  for (const pair of pairs) {
    const original = pair.original.trim();
    const translated = pair.translated.trim();
    if (!original && !translated) continue;

    if (pair.skipped || original === translated) {
      sections.push(translated || original);
      continue;
    }

    const quotedOriginal = original
      .split(/\r?\n/)
      .map((line) => (line.length > 0 ? `> ${line}` : '>'))
      .join('\n');

    sections.push(`${translated}\n\n> [!quote]- 原文\n${quotedOriginal}`);
  }

  return sections.join('\n\n');
}
