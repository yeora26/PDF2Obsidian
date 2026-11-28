import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import YAML from 'yaml';
import type { AppConfig } from '../config/types.js';
import type { ImportPdfResult, ImportPipelineStep } from '../pipeline/import-pdf.js';
import { ensureDirectory, pathExists } from '../storage/file-system.js';
import { sha256File } from '../utils/hash.js';
import { toSlug } from '../utils/slug.js';
import { createInitialStepStates, pipelineSteps, type PipelineTaskState, type PipelineTaskStatus, type StepStatus } from './task-types.js';

export interface CreateTaskOptions {
  fileName?: string | undefined;
  arxivId?: string | undefined;
  initialLog?: string | undefined;
  /** 是否按内容哈希复用已有非失败任务（默认 true） */
  reuseExisting?: boolean | undefined;
}

export interface TaskStateStore {
  createOrReuseTask(pdfPath: string, options?: CreateTaskOptions): Promise<PipelineTaskState>;
  listTasks(): Promise<PipelineTaskState[]>;
  readTask(taskId: string): Promise<PipelineTaskState | undefined>;
  updateTask(task: PipelineTaskState, patch: Partial<PipelineTaskState>, log?: string): Promise<PipelineTaskState>;
  updateStep(
    task: PipelineTaskState,
    step: ImportPipelineStep,
    status: StepStatus,
    options?: { message?: string | undefined; error?: string | undefined; log?: string | undefined }
  ): Promise<PipelineTaskState>;
  markResult(task: PipelineTaskState, result: ImportPdfResult, log?: string): Promise<PipelineTaskState>;
  deleteTask(taskId: string): Promise<void>;
  markInterruptedTasksFailed(reason: string, activeTaskIds?: ReadonlySet<string>): Promise<number>;
}

export function createTaskStateStore(config: AppConfig | { stateDir: string }): TaskStateStore {
  const stateDir = 'tasks' in config ? config.tasks.stateDir : config.stateDir;

  return {
    async createOrReuseTask(pdfPath: string, options?: CreateTaskOptions): Promise<PipelineTaskState> {
      const sourceHash = await sha256File(pdfPath);
      const reuseExisting = options?.reuseExisting ?? true;
      if (reuseExisting) {
        const duplicate = (await this.listTasks()).find((task) => {
          return task.sourceHash === sourceHash && task.status !== 'failed';
        });
        if (duplicate) return duplicate;
      }

      const now = new Date().toISOString();
      const displayName = options?.fileName || basename(pdfPath);
      const fileSlug = toSlug(basename(displayName, '.pdf')) || 'pdf';
      const taskId = `${formatTaskDate(now)}-${fileSlug}-${sourceHash.slice(7, 19)}`;
      const task: PipelineTaskState = {
        taskId,
        fileName: displayName,
        sourcePath: pdfPath,
        sourceHash,
        arxivId: options?.arxivId,
        status: 'queued',
        progress: 0,
        createdAt: now,
        updatedAt: now,
        steps: createInitialStepStates(),
        logs: options?.initialLog ? [`${formatTime(now)} ${options.initialLog}`] : []
      };

      await writeTaskState(stateDir, task);
      return task;
    },

    async listTasks(): Promise<PipelineTaskState[]> {
      await ensureDirectory(stateDir);
      const entries = await readdir(stateDir, { withFileTypes: true });
      const tasks: PipelineTaskState[] = [];

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const task = await readTaskState(stateDir, entry.name);
        if (task) tasks.push(task);
      }

      return tasks.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    },

    async readTask(taskId: string): Promise<PipelineTaskState | undefined> {
      return readTaskState(stateDir, taskId);
    },

    async updateTask(
      task: PipelineTaskState,
      patch: Partial<PipelineTaskState>,
      log?: string
    ): Promise<PipelineTaskState> {
      const now = new Date().toISOString();
      const baseLogs = patch.logs ?? task.logs ?? [];
      const nextLogs = log ? [...baseLogs, `${formatTime(now)} ${log}`].slice(-240) : baseLogs;
      const next: PipelineTaskState = {
        ...task,
        ...patch,
        updatedAt: now,
        logs: nextLogs
      };
      await writeTaskState(stateDir, next);
      return next;
    },

    async updateStep(
      task: PipelineTaskState,
      step: ImportPipelineStep,
      status: StepStatus,
      options?: { message?: string | undefined; error?: string | undefined; log?: string | undefined }
    ): Promise<PipelineTaskState> {
      const now = new Date().toISOString();
      const previous = task.steps[step] ?? { status: 'pending' as const };
      const stepIndex = pipelineSteps.indexOf(step);
      const progressBase = stepIndex >= 0
        ? Math.round(((stepIndex + (status === 'completed' || status === 'skipped' ? 1 : 0.35)) / pipelineSteps.length) * 96)
        : (task.progress ?? 0);

      const nextStep = {
        ...previous,
        status,
        message: options?.message ?? (status === 'running' ? previous.message : undefined),
        startedAt: status === 'running' ? (previous.startedAt ?? now) : previous.startedAt,
        completedAt: status === 'completed' || status === 'failed' || status === 'skipped' ? now : previous.completedAt,
        updatedAt: now,
        error: options?.error
      };
      return this.updateTask(
        task,
        {
          progress: Math.max(task.progress ?? 0, Math.min(progressBase, 96)),
          steps: {
            ...task.steps,
            [step]: nextStep
          }
        },
        options?.log
      );
    },

    async markResult(task: PipelineTaskState, result: ImportPdfResult, log?: string): Promise<PipelineTaskState> {
      return this.updateTask(
        task,
        {
          status: 'completed',
          progress: 100,
          slug: result.slug,
          result,
          finishedAt: new Date().toISOString()
        },
        log
      );
    },

    async deleteTask(taskId: string): Promise<void> {
      await rm(join(stateDir, taskId), { recursive: true, force: true });
    },

    async markInterruptedTasksFailed(reason: string, activeTaskIds?: ReadonlySet<string>): Promise<number> {
      const tasks = await this.listTasks();
      const now = new Date().toISOString();
      let count = 0;

      for (const task of tasks) {
        if ((task.status === 'queued' || task.status === 'running') && !activeTaskIds?.has(task.taskId)) {
          count += 1;
          const nextSteps = { ...task.steps };
          for (const step of pipelineSteps) {
            if (nextSteps[step]?.status === 'running') {
              nextSteps[step] = { ...nextSteps[step], status: 'failed', updatedAt: now };
            }
          }
          await this.updateTask(
            task,
            {
              status: 'failed',
              error: reason,
              finishedAt: now,
              steps: nextSteps
            },
            reason
          );
        }
      }

      return count;
    }
  };
}

export function formatTaskLine(task: PipelineTaskState): string {
  const result = task.slug ? ` -> ${task.slug}` : '';
  const error = task.error ? ` (${task.error})` : '';
  const review = task.result?.qualityStatus === 'needs_review' ? ` [需复核：${task.result.qualityWarningCount ?? 0} 条警告]` : '';
  return `${task.taskId}  ${task.status.padEnd(9)}  ${task.fileName || basename(task.sourcePath)}${result}${review}${error}`;
}

export function resetTaskForRetry(task: PipelineTaskState, log?: string): PipelineTaskState {
  const now = new Date().toISOString();
  const nextSteps = { ...task.steps };
  for (const [step, state] of Object.entries(nextSteps) as Array<[ImportPipelineStep, { status: StepStatus }]>) {
    if (state.status === 'failed' || state.status === 'pending' || state.status === 'running') {
      nextSteps[step] = { status: 'pending' };
    }
  }

  return {
    ...task,
    status: 'queued',
    progress: 0,
    updatedAt: now,
    startedAt: undefined,
    finishedAt: undefined,
    error: undefined,
    result: undefined,
    steps: nextSteps,
    logs: log ? [...(task.logs ?? []), `${formatTime(now)} ${log}`].slice(-240) : task.logs
  };
}

export function getCompletedSteps(task: PipelineTaskState): Set<ImportPipelineStep> {
  const completed = new Set<ImportPipelineStep>();
  for (const [step, state] of Object.entries(task.steps) as Array<[ImportPipelineStep, { status: StepStatus }]>) {
    if (state.status === 'completed' || state.status === 'skipped') {
      completed.add(step);
    }
  }
  return completed;
}

function formatTaskDate(isoDate: string): string {
  return isoDate.replace(/[-:TZ.]/g, '').slice(0, 14);
}

function formatTime(isoDate: string): string {
  return new Date(isoDate).toLocaleTimeString('zh-CN', { hour12: false });
}

async function readTaskState(stateDir: string, taskId: string): Promise<PipelineTaskState | undefined> {
  const statePath = taskStatePath(stateDir, taskId);
  if (!(await pathExists(statePath))) return undefined;
  const parsed = YAML.parse(await readFile(statePath, 'utf8')) as PipelineTaskState | null;
  return parsed ?? undefined;
}

async function writeTaskState(stateDir: string, task: PipelineTaskState): Promise<void> {
  const taskDir = join(stateDir, task.taskId);
  await ensureDirectory(taskDir);
  await writeFile(taskStatePath(stateDir, task.taskId), YAML.stringify(task), 'utf8');
}

function taskStatePath(stateDir: string, taskId: string): string {
  return join(stateDir, taskId, 'state.yaml');
}

export function isRunnableStatus(status: PipelineTaskStatus): boolean {
  return status === 'queued' || status === 'failed';
}
