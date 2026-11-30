'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import dynamic from 'next/dynamic';
import type { BlockSelection, PdfBlock } from '../lib/pdf-blocks';
import { OnboardingWizard, type OnboardingConfigResponse } from './OnboardingWizard';
import { ConfirmDialog } from './shared/ConfirmDialog';
import { AlertIcon, FileTextIcon, PanelLeftIcon, UploadIcon } from './shared/icons';
import { OutputPane, PaneHeader } from './workspace/OutputPane';
import { TaskRail } from './workspace/TaskRail';
import {
  clamp,
  formatStepStatus,
  getPdfPreviewSrc,
  getTaskSummary,
  isPdfFile,
  matchesTaskFilter,
  outputViews,
  stepLabels,
  type ArtifactKind,
  type ArtifactState,
  type LayoutState,
  type LocalTask,
  type OutputViewKind,
  type ReadingKind,
  type TaskFilter,
  type Toast,
  type ToastTone
} from './workspace/types';

const LinkedPdfViewer = dynamic(() => import('./LinkedPdfViewer'), {
  ssr: false,
  loading: () => <p className="pdf-layout-message" role="status">正在加载区块预览…</p>
});

type ConfigResponse = OnboardingConfigResponse;

const layoutStorageKey = 'pdf2obsidian.layout';
const defaultRailWidth = 320;
const railWidthRange = [248, 480] as const;
const minPaneWidth = 320;

export function LocalWorkspace() {
  const [config, setConfig] = useState<ConfigResponse | undefined>();
  const [tasks, setTasks] = useState<LocalTask[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | undefined>();
  const [artifact, setArtifact] = useState<ArtifactState | undefined>();
  const artifactRequest = useRef<AbortController | undefined>(undefined);
  const [blockModeTaskId, setBlockModeTaskId] = useState<string>();
  const [pdfLayout, setPdfLayout] = useState<{ taskId: string; blocks?: PdfBlock[]; message?: string }>();
  const [blockSelection, setBlockSelection] = useState<BlockSelection>();
  const [activeView, setActiveView] = useState<OutputViewKind>('translated');
  const [readingKind, setReadingKind] = useState<ReadingKind>('summary');
  const [busy, setBusy] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const [layout, setLayout] = useState<LayoutState>({ railWidth: defaultRailWidth, railCollapsed: false });
  const [pendingDelete, setPendingDelete] = useState<LocalTask | undefined>();
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [urlBusy, setUrlBusy] = useState(false);
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('all');

  const selectedTask = useMemo(() => {
    return tasks.find((task) => task.id === selectedTaskId) ?? tasks[0];
  }, [selectedTaskId, tasks]);
  const taskId = selectedTask?.id;
  const selectedTaskHasOutput = Boolean(selectedTask?.result);
  const blockMode = Boolean(taskId && blockModeTaskId === taskId && selectedTaskHasOutput);
  const currentLayout = pdfLayout?.taskId === taskId ? pdfLayout : undefined;
  const linkedBlocks = blockMode ? currentLayout?.blocks : undefined;
  const currentArtifact = artifact?.taskId === taskId && artifact?.view === activeView ? artifact : undefined;
  const translationSkipped = selectedTask?.result?.configSummary?.translationSkipped === true;
  const hasBilingual = Boolean(selectedTask?.result?.bilingualNotePath);

  const visibleOutputViews = useMemo(() => {
    return outputViews.filter((view) => {
      if (view.kind === 'database' && !selectedTask?.result?.databaseNotePath) return false;
      if (view.kind === 'translated' && translationSkipped) return false;
      if (view.kind === 'bilingual' && !hasBilingual) return false;
      return true;
    });
  }, [hasBilingual, selectedTask?.result?.databaseNotePath, translationSkipped]);

  const pushToast = useCallback((text: string, tone: ToastTone = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current.slice(-2), { id, text, tone }]);
    window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
    }, tone === 'error' ? 6000 : 3200);
  }, []);

  useEffect(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem(layoutStorageKey) ?? 'null') as Partial<LayoutState> | null;
      if (!stored) return;
      setLayout({
        railWidth: clamp(Number(stored.railWidth) || defaultRailWidth, railWidthRange[0], railWidthRange[1]),
        outputWidth: typeof stored.outputWidth === 'number' ? stored.outputWidth : undefined,
        railCollapsed: stored.railCollapsed === true
      });
    } catch {
      // 布局记录损坏时使用默认布局
    }
  }, []);

  const updateLayout = useCallback((patch: Partial<LayoutState>) => {
    setLayout((current) => {
      const next = { ...current, ...patch };
      window.localStorage.setItem(layoutStorageKey, JSON.stringify(next));
      return next;
    });
  }, []);

  function startResize(event: ReactPointerEvent<HTMLDivElement>, target: 'rail' | 'output') {
    event.preventDefault();
    const handle = event.currentTarget;
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      // 指针已失效时不捕获，拖动仍可在手柄范围内进行
    }
    handle.dataset.dragging = 'true';
    const railWidth = layout.railCollapsed ? 0 : layout.railWidth;
    function onMove(moveEvent: PointerEvent) {
      if (target === 'rail') {
        updateLayout({ railWidth: clamp(moveEvent.clientX, railWidthRange[0], railWidthRange[1]) });
      } else {
        const max = Math.max(minPaneWidth, window.innerWidth - railWidth - minPaneWidth);
        updateLayout({ outputWidth: clamp(window.innerWidth - moveEvent.clientX, minPaneWidth, max) });
      }
    }
    function onUp() {
      delete handle.dataset.dragging;
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
    }
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }

  useEffect(() => {
    void refreshConfig();
    void refreshTasks();
  }, []);

  useEffect(() => {
    if (!config) return;
    if (config.valid && config.exists) return;

    const completed = window.localStorage.getItem('pdf2obsidian.onboarding.completed') === 'true';
    const dismissed = window.localStorage.getItem('pdf2obsidian.onboarding.dismissed') === 'true';
    if (!completed && !dismissed) {
      setOnboardingOpen(true);
    }
  }, [config]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void refreshTasks();
    }, 1800);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setBlockModeTaskId(undefined);
    setPdfLayout(undefined);
    setBlockSelection(undefined);
    if (selectedTaskHasOutput && selectedTask) {
      if (translationSkipped) {
        setActiveView('reading');
        setReadingKind('summary');
        void loadArtifact(selectedTask.id, 'summary', 'reading');
      } else {
        setActiveView('translated');
        setReadingKind('summary');
        void loadArtifact(selectedTask.id, 'translated', 'translated');
      }
    } else {
      artifactRequest.current?.abort();
      setArtifact(undefined);
    }
    return () => artifactRequest.current?.abort();
  }, [taskId, selectedTaskHasOutput, translationSkipped]);

  const useNativePdf = useCallback(() => {
    if (!taskId) return;
    setBlockModeTaskId(undefined);
    setBlockSelection(undefined);
    setPdfLayout({ taskId, message: '区块预览加载失败，已恢复普通 PDF 预览。' });
  }, [taskId]);

  useEffect(() => {
    if (!blockMode || !taskId) return;
    const controller = new AbortController();

    async function loadLayout() {
      try {
        const response = await fetch(`/api/tasks/${taskId}/layout`, { signal: controller.signal, cache: 'no-store' });
        const { blocks, message } = await response.json() as { blocks: PdfBlock[]; message?: string };
        if (controller.signal.aborted || !taskId) return;
        if (!response.ok || blocks.length === 0) {
          setBlockModeTaskId(undefined);
          setPdfLayout({ taskId, message: message ?? '此任务没有可用的区块坐标。' });
          return;
        }
        setPdfLayout({ taskId, blocks });
      } catch {
        if (!controller.signal.aborted) useNativePdf();
      }
    }

    void loadLayout();
    return () => controller.abort();
  }, [blockMode, taskId, useNativePdf]);

  async function refreshConfig() {
    const response = await fetch('/api/config', { cache: 'no-store' });
    setConfig(await response.json() as ConfigResponse);
  }

  async function refreshTasks() {
    const response = await fetch('/api/tasks', { cache: 'no-store' });
    const payload = await response.json() as { tasks: LocalTask[] };
    setTasks(payload.tasks);
    setSelectedTaskId((current) => {
      if (current && payload.tasks.some((task) => task.id === current)) return current;
      return payload.tasks[0]?.id;
    });
  }

  async function uploadPdfs(files: File[]) {
    const pdfs = files.filter(isPdfFile);
    if (pdfs.length === 0) {
      pushToast('只支持 PDF 文件', 'error');
      return;
    }
    if (!config?.valid) {
      pushToast('请先完成配置，再导入论文', 'error');
      return;
    }
    setBusy(true);
    let created = 0;
    try {
      for (const file of pdfs) {
        const formData = new FormData();
        formData.set('file', file);
        const response = await fetch('/api/tasks', { method: 'POST', body: formData });
        const payload = await response.json() as { task?: LocalTask; error?: string };
        if (!response.ok || !payload.task) {
          pushToast(`${file.name}：${payload.error ?? '上传失败'}`, 'error');
          continue;
        }
        created += 1;
        setSelectedTaskId(payload.task.id);
      }
      await refreshTasks();
      if (created > 0) {
        setTaskFilter('all');
        pushToast(created === 1 ? '任务已创建，开始处理' : `已创建 ${created} 个任务`, 'success');
      }
      if (pdfs.length < files.length) {
        pushToast(`已忽略 ${files.length - pdfs.length} 个非 PDF 文件`);
      }
    } finally {
      setBusy(false);
    }
  }

  async function importFromUrl() {
    const url = urlInput.trim();
    if (!url) return;
    setUrlBusy(true);
    try {
      const response = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url })
      });
      const payload = await response.json() as { task?: LocalTask; error?: string };
      if (!response.ok || !payload.task) {
        pushToast(payload.error ?? '导入失败', 'error');
        return;
      }
      setUrlInput('');
      setSelectedTaskId(payload.task.id);
      setTaskFilter('all');
      await refreshTasks();
      pushToast('任务已创建，开始处理', 'success');
    } finally {
      setUrlBusy(false);
    }
  }

  async function loadArtifact(taskId: string, kind: ArtifactKind, view: OutputViewKind) {
    artifactRequest.current?.abort();
    const controller = new AbortController();
    artifactRequest.current = controller;
    try {
      const response = await fetch(`/api/tasks/${taskId}/artifact?kind=${kind}`, {
        signal: controller.signal,
        cache: 'no-store'
      });
      const payload = await response.json() as Omit<ArtifactState, 'taskId' | 'kind' | 'view'>;
      if (!controller.signal.aborted) setArtifact({ ...payload, taskId, kind, view });
    } catch {
      if (!controller.signal.aborted) setArtifact({ taskId, kind, view, error: '读取产物失败，请重试。' });
    }
  }

  function toggleBlockMode() {
    if (!taskId) return;
    setPdfLayout(undefined);
    setBlockSelection(undefined);
    setBlockModeTaskId(blockMode ? undefined : taskId);
    if (!blockMode && activeView !== 'original') void selectOutputView('original');
  }

  const selectBlock = useCallback((id: string, source: BlockSelection['source']) => {
    setBlockSelection((current) => ({ id, source, sequence: (current?.sequence ?? 0) + 1 }));
    if (source === 'pdf' && activeView !== 'original' && taskId) {
      setActiveView('original');
      void loadArtifact(taskId, 'original', 'original');
    }
  }, [activeView, taskId]);

  async function selectOutputView(view: OutputViewKind) {
    if (!selectedTask) return;
    const outputView = visibleOutputViews.find((item) => item.kind === view);
    if (!outputView) return;
    setActiveView(view);
    const source = view === 'reading' ? readingKind : outputView.source;
    await loadArtifact(selectedTask.id, source, view);
  }

  async function selectReadingView(kind: ReadingKind) {
    if (!selectedTask) return;
    setReadingKind(kind);
    setActiveView('reading');
    await loadArtifact(selectedTask.id, kind, 'reading');
  }

  async function deleteTask(task: LocalTask) {
    setPendingDelete(undefined);
    const response = await fetch(`/api/tasks/${task.id}`, { method: 'DELETE' });
    const payload = await response.json() as { error?: string };
    if (!response.ok) {
      pushToast(payload.error ?? '删除失败', 'error');
      return;
    }
    setArtifact(undefined);
    await refreshTasks();
    pushToast('任务已删除', 'success');
  }

  async function retryTask(task: LocalTask) {
    const response = await fetch(`/api/tasks/${task.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'retry' })
    });
    const payload = await response.json() as { task?: LocalTask; error?: string };
    if (!response.ok || !payload.task) {
      pushToast(payload.error ?? '重试失败', 'error');
      return;
    }
    setSelectedTaskId(payload.task.id);
    await refreshTasks();
    pushToast('任务已重新开始', 'success');
  }

  useEffect(() => {
    let depth = 0;
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
    function onDragEnter(event: DragEvent) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth += 1;
      setDragActive(true);
    }
    function onDragOver(event: DragEvent) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    }
    function onDragLeave(event: DragEvent) {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragActive(false);
    }
    function onDrop(event: DragEvent) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragActive(false);
      void uploadPdfs(Array.from(event.dataTransfer?.files ?? []));
    }
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  });

  const filteredTasks = tasks.filter((task) => matchesTaskFilter(task, taskFilter));

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (onboardingOpen || pendingDelete || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const typing = target?.closest('input, textarea, select, [contenteditable="true"]');
      if (typing) {
        if (event.key === 'Escape') (target as HTMLElement).blur();
        return;
      }
      if (event.key === '/') {
        event.preventDefault();
        urlInputRef.current?.focus();
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (target?.closest('.linked-pdf-viewer, .linked-original') || filteredTasks.length === 0) return;
        event.preventDefault();
        const index = filteredTasks.findIndex((task) => task.id === selectedTask?.id);
        const next = event.key === 'ArrowDown'
          ? Math.min(filteredTasks.length - 1, index + 1)
          : Math.max(0, index < 0 ? 0 : index - 1);
        const nextTask = filteredTasks[next];
        if (!nextTask) return;
        setSelectedTaskId(nextTask.id);
        document.querySelector(`[data-task-id="${nextTask.id}"]`)?.scrollIntoView({ block: 'nearest' });
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const hasOutput = selectedTaskHasOutput;
  const obsidianPath = selectedTask?.result
    ? (currentArtifact && !currentArtifact.error && currentArtifact.path ? currentArtifact.path : selectedTask.result.indexNotePath)
    : undefined;
  const taskSummary = getTaskSummary(tasks);
  const configMissing = Boolean(config && !config.valid);
  const openOnboarding = () => {
    window.localStorage.removeItem('pdf2obsidian.onboarding.dismissed');
    setOnboardingOpen(true);
  };
  const activeStep = selectedTask?.steps.find((step) => step.status === 'running')
    ?? selectedTask?.steps.find((step) => step.status === 'failed')
    ?? selectedTask?.steps.find((step) => step.status === 'pending');
  const currentStatusText = selectedTask && activeStep && selectedTask.status !== 'completed'
    ? (activeStep.message || `${stepLabels[activeStep.step] ?? activeStep.step} ${formatStepStatus(activeStep.status)}`)
    : undefined;

  return (
    <main
      className="app-shell"
      data-rail={layout.railCollapsed ? 'collapsed' : 'open'}
      data-with-output={hasOutput ? 'true' : 'false'}
      style={{
        '--rail-w': layout.railCollapsed ? '0px' : `${layout.railWidth}px`,
        ...(layout.outputWidth ? { '--output-w': `${layout.outputWidth}px` } : {})
      } as CSSProperties}
    >
      <TaskRail
        busy={busy}
        configValid={Boolean(config?.valid)}
        filteredTasks={filteredTasks}
        selectedTaskId={selectedTask?.id}
        taskFilter={taskFilter}
        taskSummary={taskSummary}
        tasks={tasks}
        urlBusy={urlBusy}
        urlInput={urlInput}
        urlInputRef={urlInputRef}
        onCollapseRail={() => updateLayout({ railCollapsed: true })}
        onImportUrl={() => void importFromUrl()}
        onOpenOnboarding={openOnboarding}
        onRefreshTasks={() => void refreshTasks()}
        onRequestDelete={setPendingDelete}
        onRetryTask={(task) => void retryTask(task)}
        onSelectFilter={setTaskFilter}
        onSelectTask={setSelectedTaskId}
        onUploadFiles={uploadPdfs}
        onUrlInputChange={setUrlInput}
      />

      <section className="preview-pane" data-with-output={hasOutput ? 'true' : 'false'}>
        {layout.railCollapsed ? null : (
          <div
            aria-label="拖动调整任务栏宽度，双击恢复默认"
            aria-orientation="vertical"
            className="pane-resizer"
            role="separator"
            onDoubleClick={() => updateLayout({ railWidth: defaultRailWidth })}
            onPointerDown={(event) => startResize(event, 'rail')}
          />
        )}
        <PaneHeader
          leading={layout.railCollapsed ? (
            <button aria-label="展开任务栏" className="icon-button" title="展开任务栏" type="button" onClick={() => updateLayout({ railCollapsed: false })}>
              <PanelLeftIcon />
            </button>
          ) : undefined}
          title="原文件"
          subtitle={selectedTask?.fileName ?? '选择或上传 PDF'}
        >
          {hasOutput ? (
            <button className="button-secondary pdf-block-toggle" type="button" aria-pressed={blockMode} onClick={toggleBlockMode}>
              区块
            </button>
          ) : null}
        </PaneHeader>
        {currentLayout?.message || (blockMode && !linkedBlocks) ? (
          <p className="pdf-layout-message" role="status">{currentLayout?.message ?? '正在读取区块坐标…'}</p>
        ) : null}
        {configMissing && selectedTask ? (
          <div className="setup-banner">
            <AlertIcon />
            <span>配置未完成，暂时不能导入新论文。</span>
            <button type="button" onClick={openOnboarding}>打开向导</button>
          </div>
        ) : null}
        {selectedTask && linkedBlocks ? (
          <LinkedPdfViewer
            key={selectedTask.id}
            taskId={selectedTask.id}
            blocks={linkedBlocks}
            selection={blockSelection}
            onSelect={selectBlock}
            onLoadError={useNativePdf}
          />
        ) : selectedTask ? (
          <div className="pdf-viewer">
            <iframe className="pdf-frame" src={getPdfPreviewSrc(selectedTask.id)} title={selectedTask.fileName} />
          </div>
        ) : configMissing ? (
          <div className="empty-pane">
            <span className="empty-icon" data-tone="warn"><AlertIcon /></span>
            <strong>还差一步：完成本地配置</strong>
            <span>{config?.error ?? '设置 Obsidian Vault 位置和 PDF 解析服务后，就可以开始导入论文。'}</span>
            <div className="empty-actions">
              <button className="button-primary" type="button" onClick={openOnboarding}>打开向导</button>
              <a className="button-secondary" href="/settings">高级设置</a>
            </div>
          </div>
        ) : (
          <div className="empty-pane">
            <span className="empty-icon"><FileTextIcon /></span>
            <strong>从左侧导入第一篇论文</strong>
            <span>上传 PDF，或粘贴 arXiv ID、DOI、PDF 链接。原文会在这里预览，译文和阅读材料显示在右侧。</span>
            <ol className="empty-steps">
              <li><b>1</b>导入 PDF</li>
              <li><b>2</b>解析与翻译</li>
              <li><b>3</b>写入 Obsidian</li>
            </ol>
          </div>
        )}
      </section>

      {hasOutput ? (
        <OutputPane
          activeView={activeView}
          artifact={currentArtifact}
          blockSelection={blockSelection}
          currentStatusText={currentStatusText}
          linkedBlocks={linkedBlocks}
          obsidianPath={obsidianPath}
          readingKind={readingKind}
          selectedTask={selectedTask}
          visibleOutputViews={visibleOutputViews}
          onResetWidth={() => updateLayout({ outputWidth: undefined })}
          onSelectBlock={selectBlock}
          onSelectOutputView={(view) => void selectOutputView(view)}
          onSelectReadingView={(kind) => void selectReadingView(kind)}
          onStartResize={(event) => startResize(event, 'output')}
        />
      ) : null}

      {dragActive ? (
        <div className="drop-overlay" aria-hidden="true">
          <div>
            <span className="empty-icon"><UploadIcon /></span>
            <strong>{config?.valid ? '松开即可导入 PDF' : '请先完成配置'}</strong>
            <span>{config?.valid ? '支持一次拖入多个文件' : '配置完成后才能导入论文'}</span>
          </div>
        </div>
      ) : null}

      <div className="toast-stack" aria-live="polite" role="status">
        {toasts.map((toast) => (
          <div className="toast" data-tone={toast.tone} key={toast.id}>{toast.text}</div>
        ))}
      </div>

      <ConfirmDialog
        confirmLabel="删除任务"
        description={`将移除「${pendingDelete?.fileName ?? ''}」的本地任务记录和上传的 PDF。已经写入 Obsidian Vault 的笔记不会被删除。`}
        open={Boolean(pendingDelete)}
        title="删除这个任务？"
        onConfirm={() => { if (pendingDelete) void deleteTask(pendingDelete); }}
        onOpenChange={(open) => { if (!open) setPendingDelete(undefined); }}
      />

      <OnboardingWizard
        config={config}
        open={onboardingOpen}
        onOpenChange={setOnboardingOpen}
        onSaved={async () => {
          await refreshConfig();
          await refreshTasks();
        }}
      />
    </main>
  );
}
