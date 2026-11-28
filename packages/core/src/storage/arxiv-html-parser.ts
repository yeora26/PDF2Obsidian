import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

const HTML_FETCH_TIMEOUT_MS = 30_000;
const IMAGE_FETCH_TIMEOUT_MS = 20_000;

export interface ArxivHtmlParseResult {
  parsed: boolean;
  markdownPath?: string | undefined;
  imageCount?: number | undefined;
  sourceUrl?: string | undefined;
  reason?: string | undefined;
}

export interface ConvertedArxivHtml {
  markdown: string;
  images: Array<{
    originalSrc: string;
    localFileName: string;
  }>;
}

/**
 * 从用户输入字符串、URL 或已保存的 PDF 文件名中提取 arXiv ID。
 * 兼容：2301.12345 / 2301.12345v2 / arXiv:2301.12345 / arxiv.org/{abs,pdf,html}/... / <taskId>-2301.12345.pdf
 */
export function extractArxivIdFromText(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const prefixed = /^arxiv[:.\s]*(\d{4}\.\d{4,5}(?:v\d+)?)/i.exec(trimmed);
  if (prefixed?.[1]) return prefixed[1];

  if (/^\d{4}\.\d{4,5}(?:v\d+)?$/.test(trimmed)) return trimmed;

  const urlMatch = /arxiv\.org\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5}(?:v\d+)?)/i.exec(trimmed);
  if (urlMatch?.[1]) return urlMatch[1];

  // 从文件名提取（如 2301.12345.pdf 或 20260401-a1b2c3d4-2301.12345v2.pdf）
  const base = basename(trimmed);
  const fileMatch = /(?:^|[-_])(\d{4}\.\d{4,5}(?:v\d+)?)\.pdf$/i.exec(base);
  return fileMatch?.[1];
}

/**
 * 尝试拉取 arXiv 官方 HTML（LaTeXML）并直接转换为与 MinerU 同构的 Markdown + images 目录。
 * 若该论文没有 HTML 版本或抓取失败，返回 { parsed: false, reason } 以便回退 MinerU。
 */
export async function parseArxivHtmlToMarkdown(input: {
  arxivId: string;
  outputDir: string;
  fetchImpl?: typeof fetch | undefined;
}): Promise<ArxivHtmlParseResult> {
  const fetchFn = input.fetchImpl ?? fetch;
  const candidates = buildArxivHtmlUrls(input.arxivId);

  let html: string | undefined;
  let resolvedUrl: string | undefined;
  let lastReason = '未找到可用的 arXiv HTML 页面';

  for (const url of candidates) {
    try {
      const response = await fetchFn(url, {
        redirect: 'follow',
        headers: {
          'User-Agent': 'PDF2Obsidian/0.1 (arXiv HTML parser)',
          Accept: 'text/html,application/xhtml+xml'
        },
        signal: AbortSignal.timeout(HTML_FETCH_TIMEOUT_MS)
      });

      if (!response.ok) {
        lastReason = `HTTP ${response.status} (${url})`;
        continue;
      }

      const body = await response.text();
      if (!looksLikeArxivArticleHtml(body)) {
        lastReason = `页面不包含有效的 arXiv 论文正文结构 (${url})`;
        continue;
      }

      html = body;
      resolvedUrl = response.url || url;
      break;
    } catch (error) {
      lastReason = error instanceof Error ? error.message : String(error);
    }
  }

  if (!html || !resolvedUrl) {
    return { parsed: false, reason: lastReason };
  }

  const converted = convertArxivHtmlToMarkdown(html, resolvedUrl);
  if (converted.markdown.trim().length < 200) {
    return { parsed: false, reason: '转换后的 Markdown 正文过短，回退 MinerU 解析' };
  }

  // 输出结构与 MinerU 保持一致：<outputDir>/document/document.md 与 <outputDir>/document/images/
  const docDir = join(input.outputDir, 'document');
  const imagesDir = join(docDir, 'images');
  await mkdir(docDir, { recursive: true });

  let downloadedImages = 0;
  if (converted.images.length > 0) {
    await mkdir(imagesDir, { recursive: true });
    downloadedImages = await downloadArxivImages({
      images: converted.images,
      baseUrl: resolvedUrl,
      imagesDir,
      fetchFn
    });
  }

  const markdownPath = join(docDir, 'document.md');
  await writeFile(markdownPath, converted.markdown, 'utf8');

  return {
    parsed: true,
    markdownPath,
    imageCount: downloadedImages,
    sourceUrl: resolvedUrl
  };
}

/**
 * 纯函数：将 arXiv 官方 LaTeXML HTML 转换为干净的 Markdown（保留公式、标题、表格、插图、参考文献）。
 */
export function convertArxivHtmlToMarkdown(html: string, baseUrl = 'https://arxiv.org/html/'): ConvertedArxivHtml {
  const images: ConvertedArxivHtml['images'] = [];
  const imageMap = new Map<string, string>();

  // 优先定位 <article class="ltx_document"> 主体，去除顶部导航和页脚噪音。
  const articleMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html);
  let body = articleMatch?.[1] ?? html;

  // 移除脚本、样式、导航、目录、页脚与隐藏元素
  body = body
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<nav\b[\s\S]*?<\/nav>/gi, '')
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  // 1. 提取块级公式（LaTeXML 通常用 table.ltx_equation / table.ltx_eqn_table 包裹 math）
  body = body.replace(
    /<table\b[^>]*class="[^"]*\b(?:ltx_equation|ltx_eqn_table|ltx_equationgroup)\b[^"]*"[^>]*>([\s\S]*?)<\/table>/gi,
    (_full, inner: string) => {
      const altTexts = extractMathAltTexts(inner);
      if (altTexts.length === 0) return '';
      return `\n\n$$\n${altTexts.join('\n')}\n$$\n\n`;
    }
  );

  // 2. 提取普通行内/独立 <math alttext="..."> 标签
  body = body.replace(/<math\b([^>]*)>([\s\S]*?)<\/math>/gi, (_full, attrs: string, inner: string) => {
    const alt = readAttr(attrs, 'alttext');
    const isDisplay = /display\s*=\s*["']block["']/i.test(attrs);
    const tex = (alt ? decodeHtmlEntities(alt) : stripTags(inner)).trim();
    if (!tex) return '';
    return isDisplay ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`;
  });

  // 3. 转换 <figure>（图片与图注）
  body = body.replace(/<figure\b[^>]*>([\s\S]*?)<\/figure>/gi, (_full, inner: string) => {
    // 表格类型的 figure 留给表格转换
    if (/<table\b/i.test(inner) && !/<img\b/i.test(inner)) {
      const captionMatch = /<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i.exec(inner);
      const caption = captionMatch?.[1] ? cleanInline(captionMatch[1]) : '';
      const tableOnly = inner.replace(/<figcaption\b[^>]*>[\s\S]*?<\/figcaption>/gi, '');
      const tableMd = convertHtmlTables(tableOnly);
      return `\n\n${caption ? `*${caption}*\n\n` : ''}${tableMd}\n\n`;
    }

    const captionMatch = /<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i.exec(inner);
    const caption = captionMatch?.[1] ? cleanInline(captionMatch[1]) : '';
    const imgMatches = Array.from(inner.matchAll(/<img\b([^>]*)>/gi));
    if (imgMatches.length === 0) {
      return caption ? `\n\n${caption}\n\n` : '';
    }

    const lines: string[] = [];
    for (const imgMatch of imgMatches) {
      const attrs = imgMatch[1] ?? '';
      const src = readAttr(attrs, 'src');
      if (!src) continue;
      const localName = registerImage(src, baseUrl, imageMap, images);
      const alt = readAttr(attrs, 'alt') || caption || 'figure';
      lines.push(`![${escapeAltText(cleanInline(alt))}](images/${localName})`);
    }
    if (caption) {
      lines.push('', `*${caption}*`);
    }
    return `\n\n${lines.join('\n')}\n\n`;
  });

  // 4. 转换独立的 <img>
  body = body.replace(/<img\b([^>]*)>/gi, (_full, attrs: string) => {
    const src = readAttr(attrs, 'src');
    if (!src) return '';
    const localName = registerImage(src, baseUrl, imageMap, images);
    const alt = readAttr(attrs, 'alt') || 'image';
    return `![${escapeAltText(cleanInline(alt))}](images/${localName})`;
  });

  // 5. 转换数据表格 <table>
  body = convertHtmlTables(body);

  // 6. 转换代码块 <pre>
  body = body.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_full, inner: string) => {
    const code = decodeHtmlEntities(stripTags(inner)).trimEnd();
    return `\n\n\`\`\`\n${code}\n\`\`\`\n\n`;
  });

  // 7. 转换参考文献列表项（保留清晰条目便于抽取引用桩笔记）
  body = body.replace(
    /<li\b[^>]*class="[^"]*\bltx_bibitem\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi,
    (_full, inner: string) => `\n- ${cleanInline(inner)}\n`
  );

  // 8. 转换标题 h1-h6
  body = body.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_full, level: string, inner: string) => {
    const hashes = '#'.repeat(Number(level));
    const text = cleanInline(inner);
    if (!text) return '';
    return `\n\n${hashes} ${text}\n\n`;
  });

  // 9. 转换摘要块标题（若无 h2 则补一个）
  body = body.replace(/<div\b[^>]*class="[^"]*\bltx_abstract\b[^"]*"[^>]*>([\s\S]*?)<\/div>/gi, (_full, inner: string) => {
    const content = inner.trim();
    if (/^#{1,6}\s+abstract/i.test(content) || /<h[1-6]\b/i.test(content)) {
      return `\n\n${content}\n\n`;
    }
    return `\n\n## Abstract\n\n${content}\n\n`;
  });

  // 10. 转换常规列表项、引用、段落与内联格式
  body = body
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_full, inner: string) => {
      const text = cleanInline(inner);
      return text ? `\n\n> ${text}\n\n` : '';
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_full, inner: string) => {
      const text = cleanInline(inner);
      return text ? `\n- ${text}` : '';
    })
    .replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_full, inner: string) => {
      const text = cleanInline(inner);
      return text ? `\n\n${text}\n\n` : '';
    })
    .replace(/<br\s*\/?>/gi, '\n');

  // 11. 清理剩余 HTML 标签并规范化空行
  const markdown = decodeHtmlEntities(stripTags(body))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { markdown, images };
}

function buildArxivHtmlUrls(arxivId: string): string[] {
  const urls = [`https://arxiv.org/html/${arxivId}`];
  const withoutVersion = arxivId.replace(/v\d+$/i, '');
  if (withoutVersion !== arxivId) {
    urls.push(`https://arxiv.org/html/${withoutVersion}`);
  }
  return urls;
}

function looksLikeArxivArticleHtml(html: string): boolean {
  return /<article\b[^>]*ltx_document/i.test(html) || /class="[^"]*\bltx_page_main\b/i.test(html);
}

function registerImage(
  src: string,
  baseUrl: string,
  imageMap: Map<string, string>,
  images: ConvertedArxivHtml['images']
): string {
  const existing = imageMap.get(src);
  if (existing) return existing;

  const cleanSrc = src.split('?')[0] ?? src;
  const ext = extname(cleanSrc).toLowerCase() || '.png';
  const safeExt = /^\.(png|jpg|jpeg|gif|svg|webp)$/i.test(ext) ? ext : '.png';
  const hash = createHash('sha1').update(`${baseUrl}|${src}`).digest('hex').slice(0, 10);
  const localFileName = `arxiv-fig-${images.length + 1}-${hash}${safeExt}`;

  imageMap.set(src, localFileName);
  images.push({ originalSrc: src, localFileName });
  return localFileName;
}

async function downloadArxivImages(input: {
  images: ConvertedArxivHtml['images'];
  baseUrl: string;
  imagesDir: string;
  fetchFn: typeof fetch;
}): Promise<number> {
  let successCount = 0;
  let cursor = 0;
  const concurrency = Math.min(4, input.images.length);

  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < input.images.length) {
        const item = input.images[cursor];
        cursor += 1;
        if (!item) continue;

        try {
          const url = new URL(item.originalSrc, input.baseUrl).toString();
          const response = await input.fetchFn(url, {
            redirect: 'follow',
            signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS)
          });
          if (!response.ok) continue;
          const bytes = Buffer.from(await response.arrayBuffer());
          await writeFile(join(input.imagesDir, item.localFileName), bytes);
          successCount += 1;
        } catch {
          // 单张图片下载失败不阻塞整篇论文转换
        }
      }
    })
  );

  return successCount;
}

function convertHtmlTables(html: string): string {
  return html.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_full, inner: string) => {
    const rows = Array.from(inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi))
      .map((rowMatch) =>
        Array.from((rowMatch[1] ?? '').matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi))
          .map((cellMatch) => cleanInline(cellMatch[1] ?? '').replace(/\|/g, '\\|'))
      )
      .filter((cells) => cells.length > 0);

    if (rows.length === 0) return '';
    const columnCount = Math.max(...rows.map((r) => r.length));
    const padRow = (cells: string[]): string => {
      const padded = [...cells];
      while (padded.length < columnCount) padded.push('');
      return `| ${padded.join(' | ')} |`;
    };

    const header = padRow(rows[0] ?? []);
    const separator = `| ${Array.from({ length: columnCount }, () => '---').join(' | ')} |`;
    const bodyRows = rows.slice(1).map(padRow);
    return `\n\n${[header, separator, ...bodyRows].join('\n')}\n\n`;
  });
}

function extractMathAltTexts(html: string): string[] {
  const results: string[] = [];
  for (const match of html.matchAll(/<math\b([^>]*)>([\s\S]*?)<\/math>/gi)) {
    const alt = readAttr(match[1] ?? '', 'alttext');
    const tex = (alt ? decodeHtmlEntities(alt) : stripTags(match[2] ?? '')).trim();
    if (tex) results.push(tex);
  }
  return results;
}

function cleanInline(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**')
      .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, '*$1*')
      .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
      .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_full, attrs: string, inner: string) => {
        const href = readAttr(attrs, 'href');
        const label = stripTags(inner).trim();
        if (!label) return '';
        if (href && /^https?:\/\//i.test(href)) return `[${label}](${href})`;
        return label;
      })
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function readAttr(attrs: string, name: string): string | undefined {
  const doubleQuoted = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(attrs);
  if (doubleQuoted?.[1] !== undefined) return doubleQuoted[1];
  const singleQuoted = new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i').exec(attrs);
  return singleQuoted?.[1];
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, '');
}

function escapeAltText(text: string): string {
  return text.replace(/[\[\]\r\n]+/g, ' ').trim().slice(0, 120);
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)));
}
