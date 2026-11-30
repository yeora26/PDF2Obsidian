'use client';

import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import type { BlockSelection, PdfBlock } from '../../lib/pdf-blocks';

export const LinkedOriginal = memo(function LinkedOriginal({ taskId, blocks, selection, onSelect }: {
  taskId: string;
  blocks: PdfBlock[];
  selection?: BlockSelection;
  onSelect: (id: string, source: BlockSelection['source']) => void;
}) {
  const viewport = useRef<HTMLElement>(null);
  const parsed = useMemo(() => {
    const linkedIds = new Set(blocks.filter((block) => block.bbox).map((block) => block.continuationOf ?? block.id));
    return blocks.filter((block) => !block.continuationOf).map((block) => ({
      ...block,
      content: parseMarkdownBlocks(block.markdown).map((item, index) => renderMarkdownBlock(item, index, renderOriginalInline)),
      linked: linkedIds.has(block.id)
    }));
  }, [blocks]);

  useLayoutEffect(() => {
    if (selection?.source !== 'pdf') return;
    const panel = viewport.current;
    const target = panel?.querySelector<HTMLElement>(`[data-block-id="${selection.id}"]`);
    if (!panel || !target) return;
    const bounds = panel.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    const offset = Math.max(12, (panel.clientHeight - rect.height) / 2);
    panel.scrollTo({ top: panel.scrollTop + rect.top - bounds.top - offset, behavior: 'instant' });
    const visibleBounds = target.getBoundingClientRect();
    if (visibleBounds.bottom <= 0 || visibleBounds.top >= window.innerHeight) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [selection]);

  return (
    <article className="markdown-preview linked-original" ref={viewport}>
      {parsed.map((block) => (
        <section
          className="linked-original-block"
          key={block.id}
          data-block-id={block.id}
          data-active={selection?.id === block.id}
          data-linked={block.linked}
          data-block-type={block.type}
          onClick={block.linked ? (event) => {
            if (!(event.target as HTMLElement).closest('button') && !window.getSelection()?.toString()) {
              onSelect(block.id, 'markdown');
            }
          } : undefined}
        >
          {block.linked ? (
            <button
              className="linked-original-locate"
              type="button"
              aria-label={`定位 PDF 第 ${block.page} 页区块`}
              aria-pressed={selection?.id === block.id}
              onClick={() => onSelect(block.id, 'markdown')}
            >
              定位 PDF
            </button>
          ) : null}
          {block.image ? (
            <img
              src={`/api/tasks/${taskId}/layout?image=${block.id}`}
              loading="lazy"
              decoding="async"
              alt="原文图表"
            />
          ) : null}
          {block.content}
        </section>
      ))}
    </article>
  );
});

type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'code'; text: string }
  | { type: 'quote'; text: string }
  | { type: 'table'; text: string };

function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      index += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? '').trim().startsWith('```')) {
        code.push(lines[index] ?? '');
        index += 1;
      }
      blocks.push({ type: 'code', text: code.join('\n') });
      index += 1;
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length as 1 | 2 | 3,
        text: heading[2] ?? ''
      });
      index += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quotes: string[] = [];
      while (index < lines.length && (lines[index] ?? '').trim().startsWith('>')) {
        quotes.push((lines[index] ?? '').trim().replace(/^>\s?/, ''));
        index += 1;
      }
      blocks.push({ type: 'quote', text: quotes.join('\n') });
      continue;
    }

    if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (index < lines.length) {
        const item = (lines[index] ?? '').trim();
        if (!/^[-*]\s+/.test(item) && !/^\d+\.\s+/.test(item)) break;
        items.push(item.replace(/^[-*]\s+/, '').replace(/^\d+\.\s+/, ''));
        index += 1;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    if (trimmed.startsWith('|')) {
      const table: string[] = [];
      while (index < lines.length && (lines[index] ?? '').trim().startsWith('|')) {
        table.push(lines[index] ?? '');
        index += 1;
      }
      blocks.push({ type: 'table', text: table.join('\n') });
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? '';
      const currentTrimmed = current.trim();
      if (!currentTrimmed) break;
      if (
        currentTrimmed.startsWith('```') ||
        currentTrimmed.startsWith('>') ||
        currentTrimmed.startsWith('|') ||
        /^#{1,3}\s+/.test(currentTrimmed) ||
        /^[-*]\s+/.test(currentTrimmed) ||
        /^\d+\.\s+/.test(currentTrimmed)
      ) {
        break;
      }
      paragraph.push(currentTrimmed);
      index += 1;
    }
    blocks.push({ type: 'paragraph', text: paragraph.join(' ') });
  }

  return blocks;
}

function renderOriginalInline(text: string): ReactNode {
  return text.split(/\$\^\{([\d, ]+)\}\$/g).map((part, index) =>
    index % 2 === 0 ? part : <sup key={index}>{part}</sup>
  );
}

function renderMarkdownBlock(
  block: MarkdownBlock,
  index: number,
  renderInline: (text: string) => ReactNode = (text) => text
) {
  if (block.type === 'heading') {
    const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3';
    return <Tag key={index}>{renderInline(block.text)}</Tag>;
  }

  if (block.type === 'list') {
    return <ul key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item)}</li>)}</ul>;
  }

  if (block.type === 'code') {
    return <pre className="md-code" key={index}>{block.text}</pre>;
  }

  if (block.type === 'quote') {
    return <blockquote key={index}>{renderInline(block.text)}</blockquote>;
  }

  if (block.type === 'table') {
    return <pre className="md-table" key={index}>{block.text}</pre>;
  }

  return <p key={index}>{renderInline(block.text)}</p>;
}
