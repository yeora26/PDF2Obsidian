'use client';

import type { RefObject } from 'react';
import { LogoIcon, PanelLeftIcon, RefreshIcon, SettingsIcon, UploadIcon, WandIcon } from '../shared/icons';
import { ThemeToggle } from '../shared/ThemeToggle';
import {
  canDeleteTask,
  canRetryTask,
  formatStatus,
  formatStepStatus,
  getTaskHint,
  stepLabels,
  taskFilters,
  type LocalTask,
  type LocalTaskStep,
  type TaskFilter
} from './types';

export function TaskRail({
  configValid,
  busy,
  urlBusy,
  urlInput,
  urlInputRef,
  tasks,
  filteredTasks,
  selectedTaskId,
  taskFilter,
  taskSummary,
  onUrlInputChange,
  onImportUrl,
  onUploadFiles,
  onSelectFilter,
  onSelectTask,
  onRefreshTasks,
  onRetryTask,
  onRequestDelete,
  onOpenOnboarding,
  onCollapseRail
}: {
  configValid: boolean;
  busy: boolean;
  urlBusy: boolean;
  urlInput: string;
  urlInputRef: RefObject<HTMLInputElement | null>;
  tasks: LocalTask[];
  filteredTasks: LocalTask[];
  selectedTaskId?: string;
  taskFilter: TaskFilter;
  taskSummary: Record<TaskFilter, number>;
  onUrlInputChange: (value: string) => void;
  onImportUrl: () => void;
  onUploadFiles: (files: File[]) => Promise<void>;
  onSelectFilter: (filter: TaskFilter) => void;
  onSelectTask: (id: string) => void;
  onRefreshTasks: () => void;
  onRetryTask: (task: LocalTask) => void;
  onRequestDelete: (task: LocalTask) => void;
  onOpenOnboarding: () => void;
  onCollapseRail: () => void;
}) {
  return (
    <aside className="left-rail">
      <div className="rail-header">
        <div className="brand">
          <span className="brand-mark"><LogoIcon /></span>
          <div>
            <h1>PDF2Obsidian</h1>
            <p>论文处理工作台</p>
          </div>
        </div>
        <div className="rail-actions">
          <ThemeToggle />
          <button aria-label="打开首次启动向导" className="icon-button" title="首次启动向导" type="button" onClick={onOpenOnboarding}>
            <WandIcon />
          </button>
          <a aria-label="设置" className="icon-button" href="/settings" title="设置">
            <SettingsIcon />
          </a>
          <button aria-label="收起任务栏" className="icon-button" title="收起任务栏" type="button" onClick={onCollapseRail}>
            <PanelLeftIcon />
          </button>
        </div>
      </div>

      <div className="upload-zone">
        <label className="upload-card">
          <span className="upload-icon"><UploadIcon /></span>
          <div className="upload-text">
            <strong>{busy ? '上传中…' : configValid ? '上传或拖入 PDF' : '先完成设置'}</strong>
            <span>{configValid ? '可多选，也可拖到窗口任意位置' : '设置 Vault 与解析服务后即可上传'}</span>
          </div>
          <input
            accept="application/pdf,.pdf"
            disabled={busy || !configValid}
            multiple
            name="file"
            type="file"
            onChange={(event) => {
              const input = event.currentTarget;
              const files = Array.from(input.files ?? []);
              if (files.length === 0) return;
              void onUploadFiles(files).finally(() => {
                input.value = '';
              });
            }}
          />
        </label>

        <div className="url-divider">
          <span>或从链接导入</span>
          <kbd title="按 / 聚焦链接输入框">/</kbd>
        </div>

        <div className="url-import">
          <input
            className="url-input"
            ref={urlInputRef}
            disabled={urlBusy || !configValid}
            placeholder="arXiv ID、DOI 或 PDF 链接"
            type="text"
            value={urlInput}
            onChange={(event) => onUrlInputChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') onImportUrl();
            }}
          />
          <button
            className="url-submit"
            disabled={urlBusy || !configValid || !urlInput.trim()}
            type="button"
            onClick={onImportUrl}
          >
            {urlBusy ? '导入中' : '导入'}
          </button>
        </div>
      </div>

      <div className="rail-section-title">
        <span>任务</span>
        <button aria-label="刷新任务列表" className="icon-button small" title="刷新" type="button" onClick={onRefreshTasks}>
          <RefreshIcon />
        </button>
      </div>
      <div aria-label="按状态筛选任务" className="task-filter" role="tablist">
        {taskFilters.map((filter) => (
          <button
            aria-selected={taskFilter === filter.kind}
            data-active={taskFilter === filter.kind ? 'true' : 'false'}
            key={filter.kind}
            role="tab"
            type="button"
            onClick={() => onSelectFilter(filter.kind)}
          >
            {filter.label}
            <span>{taskSummary[filter.kind]}</span>
          </button>
        ))}
      </div>

      <div className="task-list">
        {tasks.length === 0 ? <p className="empty">还没有任务，导入一篇论文开始吧</p> : null}
        {tasks.length > 0 && filteredTasks.length === 0 ? <p className="empty">没有符合筛选条件的任务</p> : null}
        {filteredTasks.map((task) => (
          <div
            className="task-item"
            data-active={selectedTaskId === task.id ? 'true' : 'false'}
            data-status={task.status}
            data-task-id={task.id}
            key={task.id}
          >
            <button
              className="task-card"
              type="button"
              onClick={() => onSelectTask(task.id)}
            >
              <div className="task-title-row">
                <span title={task.fileName}>{task.fileName}</span>
                <strong className="task-status" data-status={task.status}>{formatStatus(task.status)}</strong>
              </div>
              {task.status !== 'completed' && task.steps.length > 0 ? <StepTrack steps={task.steps} /> : null}
              <p className="task-meta">{getTaskHint(task)}</p>
              {task.error ? <p className="task-error">{task.error}</p> : null}
            </button>
            {canRetryTask(task) || canDeleteTask(task) ? (
              <div className="task-actions">
                {canRetryTask(task) ? (
                  <button className="mini-action" type="button" onClick={() => onRetryTask(task)}>
                    重试
                  </button>
                ) : null}
                {canDeleteTask(task) ? (
                  <button className="mini-action danger" type="button" onClick={() => onRequestDelete(task)}>
                    删除
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </aside>
  );
}

function StepTrack({ steps }: { steps: LocalTaskStep[] }) {
  return (
    <div className="step-track" aria-label="处理阶段">
      {steps.map((step) => (
        <span
          data-status={step.status}
          key={step.step}
          title={`${stepLabels[step.step] ?? step.step}：${formatStepStatus(step.status)}${step.message ? `（${step.message}）` : ''}`}
        />
      ))}
    </div>
  );
}
