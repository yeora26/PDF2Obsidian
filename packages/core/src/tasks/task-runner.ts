import { resolve } from 'node:path';
import type { AppConfig } from '../config/types.js';
import { importPdf, type ImportPipelineStep } from '../pipeline/import-pdf.js';
import { createTaskStateStore, formatTaskLine, getCompletedSteps, isRunnableStatus, resetTaskForRetry, type TaskStateStore } from './state-store.js';
import type { PipelineTaskState, StepStatus } from './task-types.js';

export interface RunBatchInput {
  pdfPaths: string[];
  config: AppConfig;
  concurrency?: number | undefined;
}

export interface RunBatchResult {
  tasks: PipelineTaskState[];
}

export async function runPdfBatch(input: RunBatchInput): Promise<RunBatchResult> {
  const store = createTaskStateStore(input.config);
  const tasks: PipelineTaskState[] = [];

  for (const pdfPath of input.pdfPaths) {
    const task = await store.createOrReuseTask(resolve(pdfPath));
    tasks.push(task);
  }

  const uniqueRunnableTasks = dedupeTasks(tasks).filter((task) => task.status === 'queued');
  const concurrency = input.concurrency ?? input.config.tasks.concurrency;
  await runTaskPool({
    tasks: uniqueRunnableTasks,
    config: input.config,
    store,
    concurrency
  });

  return {
    tasks: await Promise.all(tasks.map(async (task) => (await store.readTask(task.taskId)) ?? task))
  };
}

export async function retryPipelineTask(input: {
  taskId: string;
  config: AppConfig;
}): Promise<PipelineTaskState> {
  const store = createTaskStateStore(input.config);
  const task = await store.readTask(input.taskId);
  if (!task) {
    throw new Error(`任务不存在：${input.taskId}`);
  }
  if (!isRunnableStatus(task.status)) {
    throw new Error(`任务状态为 ${task.status}，不能重试`);
  }

  const reset = await store.updateTask(task, resetTaskForRetry(task));
  await runTaskPool({ tasks: [reset], config: input.config, store, concurrency: 1 });
  return (await store.readTask(input.taskId)) ?? reset;
}

export async function listPipelineTasks(config: AppConfig): Promise<PipelineTaskState[]> {
  return createTaskStateStore(config).listTasks();
}

export async function getPipelineTask(input: {
  taskId: string;
  config: AppConfig;
}): Promise<PipelineTaskState | undefined> {
  return createTaskStateStore(input.config).readTask(input.taskId);
}

export { formatTaskLine };

async function runTaskPool(input: {
  tasks: PipelineTaskState[];
  config: AppConfig;
  store: TaskStateStore;
  concurrency: number;
}): Promise<void> {
  let cursor = 0;
  const workerCount = Math.min(Math.max(input.concurrency, 1), Math.max(input.tasks.length, 1));

  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (cursor < input.tasks.length) {
      const task = input.tasks[cursor];
      cursor += 1;
      if (task) await runSingleTask(task, input.config, input.store);
    }
  }));
}

async function runSingleTask(
  task: PipelineTaskState,
  config: AppConfig,
  store: TaskStateStore
): Promise<void> {
  let currentTask = await store.updateTask(task, {
    status: 'running',
    startedAt: new Date().toISOString(),
    error: undefined
  });
  let currentStep: ImportPipelineStep | undefined;

  try {
    const result = await importPdf({
      pdfPath: currentTask.sourcePath,
      config,
      arxivId: currentTask.arxivId,
      completedSteps: getCompletedSteps(currentTask),
      onStep: async (event) => {
        currentStep = event.step;
        currentTask = await store.updateStep(currentTask, event.step, event.status, {
          message: event.message,
          error: event.status === 'failed' ? event.message : undefined
        });
      }
    });
    currentTask = await markPendingStepsSkipped(store, currentTask);
    await store.markResult(currentTask, result, `处理完成：${result.slug}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (currentStep) {
      currentTask = await store.updateStep(currentTask, currentStep, 'failed', { error: message });
    }
    await store.updateTask(
      currentTask,
      { status: 'failed', error: message, finishedAt: new Date().toISOString() },
      `处理失败：${message}`
    );
  }
}

async function markPendingStepsSkipped(
  store: TaskStateStore,
  task: PipelineTaskState
): Promise<PipelineTaskState> {
  let current = task;
  for (const [step, state] of Object.entries(task.steps) as Array<[ImportPipelineStep, { status: StepStatus }]>) {
    if (state.status === 'pending') {
      current = await store.updateStep(current, step, 'skipped');
    }
  }
  return current;
}

function dedupeTasks(tasks: PipelineTaskState[]): PipelineTaskState[] {
  const seen = new Set<string>();
  return tasks.filter((task) => {
    if (seen.has(task.taskId)) return false;
    seen.add(task.taskId);
    return true;
  });
}
