import { rename, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  createTaskStateStore,
  extractArxivIdFromText,
  getCompletedSteps,
  importPdf,
  importPipelineSteps,
  isRemotePdfSource,
  resetTaskForRetry,
  resolvePdfSource,
  type ImportPdfResult,
  type ImportPipelineStep,
  type ImportPipelineStepCallback,
  type PipelineTaskState,
  type TaskStateStore
} from '@pdf2obsidian/core';
import { loadLocalAppConfig, validateLocalRuntimeConfig } from './config';
import { diagnoseError, formatDiagnosisForLog } from './error-diagnostics';
import { getDesktopPipelineDir, getUploadDir } from './paths';

export type LocalTaskStatus = 'queued' | 'running' | 'completed' | 'failed';
export type LocalStepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface LocalTaskStep {
  step: ImportPipelineStep;
  status: LocalStepStatus;
  message?: string;
  updatedAt?: string;
}

export interface LocalTask {
  id: string;
  fileName: string;
  pdfPath: string;
  status: LocalTaskStatus;
  progress: number;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  result?: ImportPdfResult;
  steps: LocalTaskStep[];
  logs: string[];
}

const pipelineSteps: ImportPipelineStep[] = [...importPipelineSteps];

interface LocalTaskScheduler {
  running: Set<string>;
  queue: string[];
  cleanedUpInterrupted: boolean;
}

// Next.js 可能为不同路由各加载一份本模块；调度状态挂在 globalThis 上，保证同一进程只有一份。
const schedulerKey = '__pdf2obsidianLocalTaskScheduler';
const scheduler: LocalTaskScheduler =
  ((globalThis as Record<string, unknown>)[schedulerKey] as LocalTaskScheduler | undefined) ?? {
    running: new Set<string>(),
    queue: [],
    cleanedUpInterrupted: false
  };
(globalThis as Record<string, unknown>)[schedulerKey] = scheduler;

async function getStore(): Promise<TaskStateStore> {
  try {
    const config = await loadLocalAppConfig();
    return createTaskStateStore(config);
  } catch {
    // 首次未配置时回退到默认任务目录，保证任务列表页可正常打开。
    return createTaskStateStore({ stateDir: join(await getDesktopPipelineDir(), 'tasks') });
  }
}

async function ensureInterruptedCleaned(store: TaskStateStore): Promise<void> {
  if (scheduler.cleanedUpInterrupted) return;
  scheduler.cleanedUpInterrupted = true;
  await store.markInterruptedTasksFailed(
    '本地 Web 重启前任务未完成，点击重试可从中断的阶段继续。',
    scheduler.running
  );
}

export async function listLocalTasks(): Promise<LocalTask[]> {
  const store = await getStore();
  await ensureInterruptedCleaned(store);
  const items = await store.listTasks();
  return items.map(toLocalTask);
}

export async function getLocalTask(id: string): Promise<LocalTask | undefined> {
  const store = await getStore();
  await ensureInterruptedCleaned(store);
  const item = await store.readTask(id);
  return item ? toLocalTask(item) : undefined;
}

export async function createLocalTask(file: File): Promise<LocalTask> {
  const store = await getStore();
  await ensureInterruptedCleaned(store);
  const safeName = sanitizeFileName(file.name || 'document.pdf');
  const uploadDir = await getUploadDir();
  const tempPrefix = `${formatTaskDate(new Date())}-${randomUUID().slice(0, 8)}`;
  const pdfPath = join(uploadDir, `${tempPrefix}-${safeName}`);
  await writeFile(pdfPath, Buffer.from(await file.arrayBuffer()));

  const arxivId = extractArxivIdFromText(safeName);
  const task = await store.createOrReuseTask(pdfPath, {
    fileName: safeName,
    arxivId,
    initialLog: `已加入本地队列：${safeName}`,
    reuseExisting: true
  });

  if (task.sourcePath !== pdfPath) {
    // 内容哈希命中已有任务，清理刚写入的重复上传副本。
    await unlink(pdfPath).catch(() => undefined);
  }

  if (task.status === 'queued') {
    enqueueTask(task.taskId);
  }
  return toLocalTask(task);
}

/**
 * 从 URL / arXiv ID / DOI 创建导入任务。
 * 先下载 PDF 到上传目录，然后复用与文件上传相同的统一任务队列。
 */
export async function createLocalTaskFromUrl(url: string): Promise<LocalTask> {
  if (!isRemotePdfSource(url)) {
    throw new Error('请输入 PDF 链接、arXiv ID 或 DOI；本地文件请直接拖入或上传。');
  }

  const store = await getStore();
  await ensureInterruptedCleaned(store);
  const uploadDir = await getUploadDir();
  const downloadDir = join(await getDesktopPipelineDir(), 'downloads');

  const resolved = await resolvePdfSource(url, downloadDir);
  const safeName = sanitizeFileName(basename(resolved.pdfPath));
  const tempPrefix = `${formatTaskDate(new Date())}-${randomUUID().slice(0, 8)}`;
  const pdfPath = join(uploadDir, `${tempPrefix}-${safeName}`);
  await rename(resolved.pdfPath, pdfPath);

  const task = await store.createOrReuseTask(pdfPath, {
    fileName: safeName,
    arxivId: resolved.arxivId,
    initialLog: `已从 ${resolved.sourceType} 源导入：${url}`,
    reuseExisting: true
  });

  if (task.sourcePath !== pdfPath) {
    await unlink(pdfPath).catch(() => undefined);
  }

  if (task.status === 'queued') {
    enqueueTask(task.taskId);
  }
  return toLocalTask(task);
}

export async function deleteLocalTask(id: string): Promise<void> {
  const store = await getStore();
  const task = await store.readTask(id);
  if (!task) {
    throw new Error('任务不存在');
  }
  if (scheduler.running.has(id) || task.status === 'running' || task.status === 'queued') {
    throw new Error('任务运行中，完成或失败后再删除。');
  }

  // 仅清理上传目录内的临时 PDF 副本，不删除 CLI 引用的用户本地原件。
  const uploadDir = await getUploadDir();
  if (task.sourcePath.startsWith(uploadDir)) {
    await unlink(task.sourcePath).catch(() => undefined);
  }
  await store.deleteTask(id);
}

export async function retryLocalTask(id: string): Promise<LocalTask> {
  const store = await getStore();
  const task = await store.readTask(id);
  if (!task) {
    throw new Error('任务不存在');
  }
  if (scheduler.running.has(id) || task.status === 'running' || task.status === 'queued') {
    throw new Error('任务正在运行，不需要重复开始。');
  }

  const reset = await store.updateTask(
    task,
    resetTaskForRetry(task, '已重新加入本地队列（断点续跑）')
  );
  enqueueTask(reset.taskId);
  return toLocalTask(reset);
}

function enqueueTask(taskId: string): void {
  if (scheduler.running.has(taskId) || scheduler.queue.includes(taskId)) return;
  scheduler.queue.push(taskId);
  void drainQueue();
}

async function drainQueue(): Promise<void> {
  let concurrency = 3;
  try {
    const config = await loadLocalAppConfig();
    concurrency = Math.max(1, config.tasks.concurrency);
  } catch {
    // 未配置时仍让任务进入 runTask 报出明确配置错误
  }

  while (scheduler.running.size < concurrency && scheduler.queue.length > 0) {
    const nextId = scheduler.queue.shift();
    if (!nextId || scheduler.running.has(nextId)) continue;
    scheduler.running.add(nextId);
    void runTask(nextId).finally(() => {
      scheduler.running.delete(nextId);
      void drainQueue();
    });
  }
}

async function runTask(id: string): Promise<void> {
  const store = await getStore();
  let task = await store.readTask(id);
  if (!task) return;

  try {
    const config = await loadLocalAppConfig();
    const arxivId = task.arxivId ?? extractArxivIdFromText(task.fileName ?? task.sourcePath);
    const skipMineruCheck = Boolean(arxivId && (config.mineru.preferArxivHtml ?? true));
    validateLocalRuntimeConfig(config, { skipMineruCheck });

    task = await store.updateTask(
      task,
      {
        status: 'running',
        progress: Math.max(task.progress ?? 0, 4),
        startedAt: new Date().toISOString(),
        error: undefined
      },
      '开始执行 PDF 导入流水线'
    );

    const completedSteps = getCompletedSteps(task);
    const result = await importPdf({
      pdfPath: task.sourcePath,
      config,
      arxivId,
      completedSteps,
      onStep: (async (event) => {
        const logLine = `${formatStep(event.step)} ${formatStepStatus(event.status)}${event.message ? `：${event.message}` : ''}`;
        task = await store.updateStep(task!, event.step, event.status, {
          message: event.message,
          error: event.status === 'failed' ? event.message : undefined,
          log: logLine
        });
      }) satisfies ImportPipelineStepCallback
    });

    // 补齐未被触发的步骤为 skipped，方便 UI 展示完整进度。
    for (const step of pipelineSteps) {
      if (task.steps[step]?.status === 'pending') {
        task = await store.updateStep(task, step, 'skipped');
      }
    }

    await store.markResult(task, result, `处理完成：${result.slug}`);
  } catch (error) {
    const diagnosis = diagnoseError(error);
    const failedAt = new Date().toISOString();
    const latest = (await store.readTask(id)) ?? task;
    const nextSteps = { ...latest.steps };
    for (const step of pipelineSteps) {
      if (nextSteps[step]?.status === 'running') {
        nextSteps[step] = { ...nextSteps[step], status: 'failed', updatedAt: failedAt };
      }
    }

    await store.updateTask(
      latest,
      {
        status: 'failed',
        steps: nextSteps,
        finishedAt: failedAt,
        error: diagnosis.summary
      },
      [`处理失败：${diagnosis.summary}`, ...formatDiagnosisForLog(diagnosis)].join('\n')
    );
  }
}

function toLocalTask(task: PipelineTaskState): LocalTask {
  const status: LocalTaskStatus = task.status === 'skipped' ? 'completed' : task.status;
  return {
    id: task.taskId,
    fileName: task.fileName || basename(task.sourcePath),
    pdfPath: task.sourcePath,
    status,
    progress: task.progress ?? (status === 'completed' ? 100 : 0),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    startedAt: task.startedAt,
    finishedAt: task.finishedAt,
    error: task.error,
    result: task.result,
    steps: pipelineSteps.map((step) => {
      const s = task.steps[step];
      return {
        step,
        status: s?.status ?? 'pending',
        message: s?.message ?? s?.error,
        updatedAt: s?.updatedAt ?? s?.completedAt ?? s?.startedAt
      };
    }),
    logs: task.logs ?? []
  };
}

function sanitizeFileName(fileName: string): string {
  return fileName.replace(/[^\w\u4e00-\u9fa5.\- ]+/g, '_').replace(/\s+/g, ' ').slice(0, 140) || 'document.pdf';
}

function formatTaskDate(date: Date): string {
  return date.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
}

function formatStep(step: ImportPipelineStep): string {
  const labels: Record<ImportPipelineStep, string> = {
    upload: '上传',
    mineru: '解析',
    normalize: '规范化',
    translate: '翻译',
    obsidian_export: '导出',
    quality_check: '质检'
  };
  return labels[step];
}

function formatStepStatus(status: LocalStepStatus): string {
  const labels: Record<LocalStepStatus, string> = {
    pending: '等待',
    running: '开始',
    completed: '完成',
    failed: '失败',
    skipped: '跳过'
  };
  return labels[status];
}
