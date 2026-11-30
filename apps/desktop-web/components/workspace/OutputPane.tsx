'use client';

import { useMemo } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import type { BlockSelection, PdfBlock } from '../../lib/pdf-blocks';
import { DatabaseView } from '../DatabaseView';
import { MarkdownView } from '../MarkdownView';
import { ExternalLinkIcon } from '../shared/icons';
import { LinkedOriginal } from './LinkedOriginal';
import {
  createMetadataRows,
  formatStatus,
  parseFrontmatter,
  readingViews,
  stripFrontmatter,
  type ArtifactKind,
  type ArtifactState,
  type LocalTask,
  type OutputViewKind,
  type ReadingKind
} from './types';

export function PaneHeader({
  title,
  subtitle,
  leading,
  children
}: {
  title: string;
  subtitle: string;
  leading?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="pane-header">
      {leading}
      <div className="pane-heading">
        <h2>{title}</h2>
        <p title={subtitle}>{subtitle}</p>
      </div>
      {children ? <div className="pane-actions">{children}</div> : null}
    </div>
  );
}

export function OutputPane({
  selectedTask,
  artifact,
  activeView,
  readingKind,
  visibleOutputViews,
  obsidianPath,
  currentStatusText,
  linkedBlocks,
  blockSelection,
  onSelectBlock,
  onResetWidth,
  onStartResize,
  onSelectOutputView,
  onSelectReadingView
}: {
  selectedTask?: LocalTask;
  artifact?: ArtifactState;
  activeView: OutputViewKind;
  readingKind: ReadingKind;
  visibleOutputViews: Array<{ kind: OutputViewKind; label: string; source: ArtifactKind }>;
  obsidianPath?: string;
  currentStatusText?: string;
  linkedBlocks?: PdfBlock[];
  blockSelection?: BlockSelection;
  onSelectBlock?: (id: string, source: BlockSelection['source']) => void;
  onResetWidth: () => void;
  onStartResize: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onSelectOutputView: (view: OutputViewKind) => void;
  onSelectReadingView: (kind: ReadingKind) => void;
}) {
  return (
    <section className="output-pane">
      <div
        aria-label="拖动调整结果栏宽度，双击恢复默认"
        aria-orientation="vertical"
        className="pane-resizer"
        role="separator"
        onDoubleClick={onResetWidth}
        onPointerDown={onStartResize}
      />
      <PaneHeader title="输出结果" subtitle={selectedTask?.result?.slug ?? 'Markdown'}>
        {selectedTask ? <CompactStatus task={selectedTask} text={currentStatusText} /> : null}
      </PaneHeader>
      <div className="artifact-tabs">
        <div className="segmented" role="tablist">
          {visibleOutputViews.map((item) => (
            <button
              aria-label={`查看${item.label}`}
              aria-selected={activeView === item.kind}
              className="tab-button"
              role="tab"
              data-active={activeView === item.kind ? 'true' : 'false'}
              key={item.kind}
              type="button"
              onClick={() => onSelectOutputView(item.kind)}
            >
              {item.label}
            </button>
          ))}
        </div>
        {obsidianPath ? (
          <a className="obsidian-link" href={`obsidian://open?path=${encodeURIComponent(obsidianPath)}`} title={obsidianPath}>
            <ExternalLinkIcon />
            在 Obsidian 中打开
          </a>
        ) : null}
      </div>
      {activeView === 'original' && linkedBlocks && selectedTask?.id && onSelectBlock ? (
        <LinkedOriginal
          key={selectedTask.id}
          taskId={selectedTask.id}
          blocks={linkedBlocks}
          selection={blockSelection}
          onSelect={onSelectBlock}
        />
      ) : (
        <>
          {artifact?.error ? <p className="error-text">{artifact.error}</p> : null}
          <OutputContent
            artifact={artifact}
            readingKind={readingKind}
            selectedTask={selectedTask}
            view={activeView}
            onReadingChange={onSelectReadingView}
          />
        </>
      )}
    </section>
  );
}

function CompactStatus({ task, text }: { task?: LocalTask; text?: string }) {
  if (!task) return null;
  return (
    <div className="compact-status" data-status={task.status}>
      <strong>{formatStatus(task.status)}</strong>
      {text ? <span>{text}</span> : null}
    </div>
  );
}

function OutputContent({
  artifact,
  readingKind,
  selectedTask,
  view,
  onReadingChange
}: {
  artifact?: ArtifactState;
  readingKind: ReadingKind;
  selectedTask?: LocalTask;
  view: OutputViewKind;
  onReadingChange: (kind: ReadingKind) => void;
}) {
  if (view === 'reading') {
    return (
      <div className="output-document">
        <div className="reading-switcher">
          {readingViews.map((item) => (
            <button
              className="reading-button"
              data-active={readingKind === item.kind ? 'true' : 'false'}
              key={item.kind}
              type="button"
              onClick={() => onReadingChange(item.kind)}
            >
              <strong>{item.label}</strong>
              <span>{item.desc}</span>
            </button>
          ))}
        </div>
        <MarkdownPreview
          content={artifact?.content}
          taskId={selectedTask?.id}
          emptyTitle="暂无阅读材料"
          emptyText="开启“生成阅读材料”后，任务会额外生成摘要、术语表和问答。"
        />
      </div>
    );
  }

  if (view === 'metadata') {
    return <MetadataView content={artifact?.content} />;
  }

  if (view === 'database') {
    return <DatabaseView content={artifact?.content} />;
  }

  return (
    <MarkdownPreview
      content={artifact?.content}
      taskId={selectedTask?.id}
      emptyTitle="暂无输出内容"
      emptyText="任务完成后会在这里显示生成内容。"
    />
  );
}

function MetadataView({ content }: { content?: string }) {
  const metadata = useMemo(() => parseFrontmatter(content ?? ''), [content]);
  const rows = createMetadataRows(metadata);

  if (rows.length === 0) {
    return (
      <div className="structured-empty">
        <strong>暂无论文信息</strong>
        <span>任务完成后会在这里展示标题、作者、期刊指标、DOI、来源和关键词。</span>
      </div>
    );
  }

  return (
    <div className="metadata-view">
      <div className="metadata-title">
        <span>论文信息</span>
        <strong>{metadata.translatedTitle ?? metadata.title ?? '未命名论文'}</strong>
      </div>
      <div className="metadata-grid">
        {rows.map((row) => (
          <div className="metadata-row" key={row.label}>
            <span>{row.label}</span>
            <strong>{row.value}</strong>
          </div>
        ))}
      </div>
    </div>
  );
}

function MarkdownPreview({
  content,
  taskId,
  emptyText = '任务完成后会在这里显示生成内容。',
  emptyTitle = '暂无输出内容'
}: {
  content?: string;
  taskId?: string;
  emptyText?: string;
  emptyTitle?: string;
}) {
  const displayContent = useMemo(() => stripFrontmatter(content ?? ''), [content]);

  if (!displayContent) {
    return (
      <div className="markdown-preview empty-output">
        <strong>{emptyTitle}</strong>
        <span>{emptyText}</span>
      </div>
    );
  }

  return <MarkdownView content={displayContent} taskId={taskId} />;
}
