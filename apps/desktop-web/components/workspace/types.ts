export type TaskStatus = 'queued' | 'running' | 'completed' | 'failed';
export type StepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
export type ArtifactKind = 'original' | 'translated' | 'bilingual' | 'index' | 'database' | 'summary' | 'terms' | 'qa';
export type OutputViewKind = 'original' | 'translated' | 'bilingual' | 'reading' | 'metadata' | 'database';
export type ReadingKind = 'summary' | 'terms' | 'qa';
export type TaskFilter = 'all' | 'active' | 'completed' | 'failed';
export type ToastTone = 'info' | 'success' | 'error';

export interface Toast {
  id: number;
  text: string;
  tone: ToastTone;
}

export interface LocalTaskStep {
  step: string;
  status: StepStatus;
  message?: string;
}

export interface LocalTask {
  id: string;
  fileName: string;
  pdfPath: string;
  status: TaskStatus;
  progress: number;
  createdAt?: string;
  updatedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  result?: {
    slug: string;
    mineruOutputDir?: string;
    qualityStatus?: 'completed' | 'needs_review';
    qualityWarningCount?: number;
    originalNotePath?: string;
    translatedNotePath: string;
    bilingualNotePath?: string;
    indexNotePath: string;
    databaseNotePath?: string;
    referenceStubCount?: number;
    configSummary?: {
      parserEngine?: 'arxiv-html' | 'mineru';
      mineruMode: string;
      mineruBackend: string;
      translationEnabled: boolean;
      translationSkipped?: boolean;
      translationProvider?: string;
      translationModel?: string;
      readingAssetsEnabled?: boolean;
    };
  };
  steps: LocalTaskStep[];
  logs: string[];
}

export interface ArtifactState {
  taskId: string;
  kind: ArtifactKind;
  view: OutputViewKind;
  path?: string;
  content?: string;
  error?: string;
}

export interface LayoutState {
  railWidth: number;
  outputWidth?: number;
  railCollapsed: boolean;
}

export const stepLabels: Record<string, string> = {
  upload: '读取论文',
  mineru: '提取内容',
  normalize: '整理结构',
  translate: '生成译文',
  obsidian_export: '写入笔记',
  quality_check: '质量检查'
};

export const outputViews: Array<{ kind: OutputViewKind; label: string; source: ArtifactKind }> = [
  { kind: 'original', label: '原文', source: 'original' },
  { kind: 'translated', label: '译文', source: 'translated' },
  { kind: 'bilingual', label: '双语对照', source: 'bilingual' },
  { kind: 'reading', label: '阅读材料', source: 'summary' },
  { kind: 'metadata', label: '论文信息', source: 'index' },
  { kind: 'database', label: 'Bases', source: 'database' }
];

export const taskFilters: Array<{ kind: TaskFilter; label: string }> = [
  { kind: 'all', label: '全部' },
  { kind: 'active', label: '处理中' },
  { kind: 'completed', label: '完成' },
  { kind: 'failed', label: '失败' }
];

export const readingViews: Array<{ kind: ReadingKind; label: string; desc: string }> = [
  { kind: 'summary', label: '摘要', desc: '核心观点' },
  { kind: 'terms', label: '术语表', desc: '关键概念' },
  { kind: 'qa', label: '问答', desc: '复习问题' }
];

export function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
}

export function parseFrontmatter(markdown: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown.trimStart());
  if (!match) return {};

  const metadata: Record<string, string> = {};
  let currentKey: string | undefined;
  const listValues: string[] = [];

  function commitList() {
    if (currentKey && listValues.length > 0) {
      metadata[currentKey] = listValues.join('、');
    }
    listValues.length = 0;
  }

  for (const rawLine of (match[1] ?? '').split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    const listItem = /^\s*-\s+(.+)$/.exec(line);
    if (listItem && currentKey) {
      listValues.push(cleanMetadataValue(listItem[1] ?? ''));
      continue;
    }

    const keyValue = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!keyValue) continue;

    commitList();
    currentKey = keyValue[1];
    const value = cleanMetadataValue(keyValue[2] ?? '');
    if (value) {
      metadata[currentKey] = value;
      currentKey = undefined;
    } else {
      metadata[keyValue[1] ?? ''] = '';
    }
  }
  commitList();

  return metadata;
}

function cleanMetadataValue(value: string): string {
  return value.trim().replace(/^["']|["']$/g, '');
}

export interface MetadataRow {
  label: string;
  value: string;
}

export function createMetadataRows(metadata: Record<string, string>): MetadataRow[] {
  const candidates: Array<[string, string]> = [
    ['title', '标题'],
    ['paperTitle', '原文标题'],
    ['translatedTitle', '中文标题'],
    ['authors', '作者'],
    ['year', '年份'],
    ['journal', '期刊/会议'],
    ['publisher', '出版社'],
    ['impactFactor', '影响因子'],
    ['jcrQuartile', 'JCR 分区'],
    ['casQuartile', '中科院分区'],
    ['doi', 'DOI'],
    ['arxivId', 'arXiv'],
    ['metadataSources', '元数据来源'],
    ['keywords', '关键词'],
    ['fieldsOfStudy', '研究领域']
  ];

  return candidates
    .map(([key, label]) => ({ label, value: metadata[key] }))
    .filter((row): row is MetadataRow => Boolean(row.value));
}

export function getPdfPreviewSrc(taskId: string): string {
  const params = new URLSearchParams({
    toolbar: '0',
    navpanes: '0',
    scrollbar: '0',
    view: 'FitH',
    zoom: 'page-width'
  });
  return `/api/tasks/${taskId}/pdf#${params.toString()}`;
}

export function getTaskSummary(tasks: LocalTask[]): Record<TaskFilter, number> {
  return {
    all: tasks.length,
    active: tasks.filter((task) => task.status === 'queued' || task.status === 'running').length,
    completed: tasks.filter((task) => task.status === 'completed').length,
    failed: tasks.filter((task) => task.status === 'failed').length
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

export function matchesTaskFilter(task: LocalTask, filter: TaskFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'active') return task.status === 'queued' || task.status === 'running';
  return task.status === filter;
}

export function canRetryTask(task: LocalTask): boolean {
  return task.status === 'failed';
}

export function canDeleteTask(task: LocalTask): boolean {
  return task.status !== 'queued' && task.status !== 'running';
}

export function getTaskHint(task: LocalTask): string {
  const time = task.updatedAt ? ` · ${formatRelativeTime(task.updatedAt)}` : '';
  if (task.status === 'failed') {
    const failedStep = task.steps.find((step) => step.status === 'failed');
    return `${failedStep ? `失败于${stepLabels[failedStep.step] ?? failedStep.step}` : '处理失败'}${time}`;
  }
  if (task.status === 'completed') {
    const engineTag = task.result?.configSummary?.parserEngine === 'arxiv-html' ? 'arXiv HTML · ' : '';
    return task.result?.qualityStatus === 'needs_review'
      ? `${engineTag}处理完成，需复核：${task.result.qualityWarningCount ?? 0} 条警告`
      : `${engineTag}处理完成`;
  }
  const activeStep = task.steps.find((step) => step.status === 'running')
    ?? task.steps.find((step) => step.status === 'pending');
  if (activeStep?.status === 'running' && activeStep.message) {
    return `${activeStep.message} · ${formatPercent(task.progress)}`;
  }
  const stepText = activeStep ? stepLabels[activeStep.step] ?? activeStep.step : formatStatus(task.status);
  return `${stepText} · ${formatPercent(task.progress)}${time}`;
}

export function formatPercent(value: number): string {
  return `${Math.max(0, Math.min(100, Math.round(value)))}%`;
}

export function formatRelativeTime(value: string): string {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return '';
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return '刚刚';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return new Date(timestamp).toLocaleDateString('zh-CN');
}

export function formatStatus(status: TaskStatus): string {
  const labels: Record<TaskStatus, string> = {
    queued: '排队',
    running: '运行中',
    completed: '完成',
    failed: '失败'
  };
  return labels[status];
}

export function formatStepStatus(status: StepStatus): string {
  const labels: Record<StepStatus, string> = {
    pending: '等待',
    running: '运行中',
    completed: '完成',
    failed: '失败',
    skipped: '跳过'
  };
  return labels[status];
}
