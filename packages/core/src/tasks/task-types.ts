import { importPipelineSteps, type ImportPdfResult, type ImportPipelineStep } from '../pipeline/import-pdf.js';

export type StepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
export type PipelineTaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'skipped';

export interface PipelineStepState {
  status: StepStatus;
  message?: string | undefined;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  updatedAt?: string | undefined;
  error?: string | undefined;
}

export interface PipelineTaskState {
  taskId: string;
  fileName?: string | undefined;
  sourcePath: string;
  sourceHash: string;
  arxivId?: string | undefined;
  status: PipelineTaskStatus;
  progress?: number | undefined;
  createdAt: string;
  updatedAt: string;
  startedAt?: string | undefined;
  finishedAt?: string | undefined;
  slug?: string | undefined;
  result?: ImportPdfResult | undefined;
  error?: string | undefined;
  steps: Record<ImportPipelineStep, PipelineStepState>;
  logs?: string[] | undefined;
}

export const pipelineSteps: ImportPipelineStep[] = [...importPipelineSteps];

export function createInitialStepStates(): Record<ImportPipelineStep, PipelineStepState> {
  return Object.fromEntries(
    pipelineSteps.map((step) => [step, { status: 'pending' }])
  ) as Record<ImportPipelineStep, PipelineStepState>;
}
