'use client';

import { useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import 'katex/dist/katex.min.css';

const remarkPlugins = [remarkGfm, remarkMath];
const rehypePlugins = [rehypeKatex];

// 预览论文笔记：表格、公式、图片按 Obsidian 中的效果渲染；双链只做样式展示
export function MarkdownView({ content, taskId }: { content: string; taskId?: string }) {
  const markdown = useMemo(() => convertObsidianSyntax(content), [content]);

  return (
    <article className="markdown-preview">
      <ReactMarkdown
        rehypePlugins={rehypePlugins}
        remarkPlugins={remarkPlugins}
        components={{
          a({ href, children }) {
            if (href?.startsWith('#wikilink')) {
              return <span className="md-wikilink" title="Obsidian 双链，在 Obsidian 中可点击">{children}</span>;
            }
            const external = /^https?:\/\//.test(href ?? '');
            return <a href={href} rel={external ? 'noreferrer' : undefined} target={external ? '_blank' : undefined}>{children}</a>;
          },
          img({ src, alt }) {
            const resolved = resolveImageSrc(typeof src === 'string' ? src : undefined, taskId);
            if (!resolved) return <span className="md-image-missing">[图片：{alt || '未命名'}]</span>;
            // eslint-disable-next-line @next/next/no-img-element
            return <img alt={alt ?? ''} loading="lazy" src={resolved} />;
          },
          table({ children }) {
            return <div className="md-table-wrap"><table>{children}</table></div>;
          }
        }}
      >
        {markdown}
      </ReactMarkdown>
    </article>
  );
}

function resolveImageSrc(src: string | undefined, taskId: string | undefined): string | undefined {
  if (!src) return undefined;
  if (/^(https?:|data:)/.test(src)) return src;
  if (!taskId) return undefined;
  let path = src;
  try {
    path = decodeURIComponent(src);
  } catch {
    // 保留原始路径
  }
  return `/api/tasks/${taskId}/image?path=${encodeURIComponent(path)}`;
}

// 单行 $$…$$ → 块级公式；![[图.png]] → 标准图片；[[目标|别名]] → 带标记的链接，渲染时显示为双链样式
function convertObsidianSyntax(markdown: string): string {
  return markdown
    // 独占一行的 $$…$$ 按块级公式显示（与 Obsidian 一致）
    .replace(/^[ \t]*\$\$(?!\$)(.+?)\$\$[ \t]*$/gm, (_, formula: string) => `$$\n${formula.trim()}\n$$`)
    .replace(/!\[\[([^\]|]+?\.(?:png|jpe?g|gif|webp|bmp))(?:\|[^\]]*)?\]\]/gi, (_, target: string) => `![](${encodeURI(target.trim())})`)
    .replace(/(?<!!)\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g, (_, target: string, alias?: string) => `[${(alias ?? target).trim()}](#wikilink)`);
}
