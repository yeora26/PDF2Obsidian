import { basename } from 'node:path';
import type { PaperMetadata } from '../config/types.js';
import type { ReadingAssetResult } from '../reading/generate-reading-assets.js';

export function buildIndexNoteBody(input: {
  slug: string;
  translatedTitle: string;
  pdfPath: string;
  detectedLanguage: string;
  translationSkipped: boolean;
  hasBilingualNote: boolean;
  readingAssets: ReadingAssetResult[];
  metadata: PaperMetadata;
  linkedReferences: Array<{ text: string; target: string }>;
  discoveredReferenceAliasCount: number;
}): string {
  return [
    `# ${input.translatedTitle}`,
    '',
    `- 原文：[[${input.slug}.original]]`,
    `- ${input.translationSkipped ? '中文原文' : '译文'}：[[${input.slug}.zh]]`,
    ...(input.hasBilingualNote ? [`- 双语对照：[[${input.slug}.bilingual]]`] : []),
    `- 来源 PDF：[${basename(input.pdfPath)}](./${basename(input.pdfPath)})`,
    `- 语言检测：${formatDetectedLanguage(input.detectedLanguage)}${input.translationSkipped ? '，已跳过翻译' : ''}`,
    ...formatReadingAssetLinks(input.readingAssets),
    '',
    '## 元信息',
    '',
    ...formatMetadataList(input.metadata),
    '',
    '## 自动关联',
    '',
    ...formatAutoLinkedReferences(input.linkedReferences, input.discoveredReferenceAliasCount)
  ].join('\n');
}

function formatMetadataList(metadata: PaperMetadata): string[] {
  const rows = [
    ['标题', metadata.title],
    ['元信息来源', metadata.metadataSources?.join(', ')],
    ['作者', metadata.authors.join(', ')],
    ['年份', metadata.year?.toString()],
    ['期刊/会议', metadata.journal ?? metadata.venue],
    ['出版社', metadata.publisher],
    ['卷', metadata.volume],
    ['期', metadata.issue],
    ['页码', metadata.pages],
    ['DOI', metadata.doi],
    ['arXiv', metadata.arxivId],
    ['URL', metadata.url],
    ['开放访问', metadata.openAccessUrl],
    ['引用数', metadata.citationCount?.toString()],
    ['OpenAlex', metadata.openAlexId],
    ['Semantic Scholar', metadata.semanticScholarId],
    ['研究领域', metadata.fieldsOfStudy?.join(', ')],
    ['关键词', metadata.keywords.join(', ')],
    ['影响因子', formatNullableMetadataValue(metadata.impactFactor)],
    ['五年影响因子', formatNullableMetadataValue(metadata.fiveYearImpactFactor)],
    ['JCI', formatNullableMetadataValue(metadata.jci)],
    ['JCR 分区', formatNullableMetadataValue(metadata.jcrQuartile)],
    ['中科院分区', formatNullableMetadataValue(metadata.casQuartile)],
    ['EasyScholar 查询', metadata.easyScholarQueryTried?.join(', ')],
    ['EasyScholar 命中', metadata.easyScholarQueryMatched]
  ];

  const lines = rows
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([label, value]) => `- ${label}：${value}`);

  return lines.length > 0 ? lines : ['- 暂未抽取到可用元信息'];
}

function formatNullableMetadataValue(value: number | string | undefined): string {
  return value === undefined || value === '' ? '未获取' : value.toString();
}

function formatDetectedLanguage(language: string): string {
  const labels: Record<string, string> = {
    'zh-CN': '中文',
    en: '英文',
    unknown: '未知'
  };
  return labels[language] ?? language;
}

function formatAutoLinkedReferences(
  links: Array<{ text: string; target: string }>,
  discoveredReferenceAliasCount: number
): string[] {
  if (links.length === 0) {
    return discoveredReferenceAliasCount > 0
      ? [`- 发现引用别名：${discoveredReferenceAliasCount} 条`, '- 暂无正文链接']
      : ['- 暂无'];
  }

  return [
    ...(discoveredReferenceAliasCount > 0 ? [`- 发现引用别名：${discoveredReferenceAliasCount} 条`] : []),
    ...links.map((link) => `- [[${link.target}|${link.text}]]`)
  ];
}

function formatReadingAssetLinks(allAssets: ReadingAssetResult[]): string[] {
  const assets = allAssets.filter((asset) => !asset.failed);
  if (assets.length === 0) return [];

  const labels: Record<ReadingAssetResult['kind'], string> = {
    summary: '摘要',
    terms: '术语表',
    qa: '问答'
  };

  return assets.map((asset) => {
    const noteName = basename(asset.path, '.md');
    return `- ${labels[asset.kind]}：[[${noteName}|${labels[asset.kind]}]]`;
  });
}
