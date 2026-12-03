# Desktop Web

> Agent-facing. Read before changing `apps/desktop-web/`. Design: [系统设计 §6](../zh/system-design.md#6-本地-web-工作台appsdesktop-web).

## Stack and layout

- Next.js 15 App Router, React 19, plain CSS (`app/globals.css`), no UI library apart from `@radix-ui/react-dialog` (onboarding and confirm dialogs), no client state library. The Markdown preview uses `react-markdown` + `remark-gfm` + `remark-math` + `rehype-katex` (`components/MarkdownView.tsx`).
- Styling uses the design tokens at the top of `globals.css` (`--bg`, `--surface`, `--text-*`, `--accent*`, `--warn*`, `--danger*`, `--success*`, `--radius-*`, `--shadow-*`, `--ring`), with dark values under `prefers-color-scheme: dark` and again under `:root[data-theme="dark"]` for the manual theme toggle (change both blocks together). Component rules reference tokens only; never hard-code a color, font size or radius.
- Pages: `/` → `LocalWorkspace` (task list, upload / link import, PDF preview with optional block-to-source linking, result tabs 原文 / 译文 / 双语对照 / 阅读材料 / 论文信息 / Bases), `/settings` → `SettingsWorkspace`. `OnboardingWizard` (steps 位置 / 解析 / AI / 输出) opens from `/` when config is missing or invalid.
- API routes (all `runtime = 'nodejs'`): `GET/POST /api/config`, `GET/POST /api/tasks`, `GET/POST/DELETE /api/tasks/[id]`, `GET /api/tasks/[id]/pdf`, `GET /api/tasks/[id]/layout`, `GET /api/tasks/[id]/artifact?kind=`, `GET /api/tasks/[id]/image?path=`. Contract: [系统设计 §7](../zh/system-design.md#7-接口契约).
- Dev server: `pnpm dev:oss` (port 3000 pinned in `package.json`). In the Claude preview use `.claude/launch.json` → `desktop-web`.

## Task queue

- `lib/local-tasks.ts` reuses `createTaskStateStore` from `@pdf2obsidian/core` (writing `<tasks.stateDir>/<taskId>/state.yaml`, shared with CLI; falls back to `<workspace>/.pipeline/desktop-web/tasks` when config is not yet saved). Only the in-process scheduler (`running` set + `queue`) lives on `globalThis` so all Next.js routes share one scheduler.
- Uploads and link imports reuse existing non-failed tasks by `sourceHash` (`reuseExisting: true`, removing duplicate uploaded copies), and `drainQueue()` caps concurrent execution at `config.tasks.concurrency`. Retry keeps `completed` / `skipped` steps and passes them as `completedSteps`.
- Single Node process: running tasks do not survive a restart. On the first read after start, `ensureInterruptedCleaned` marks left-over `queued` / `running` tasks not in `scheduler.running` as `failed` with a retry hint.
- Errors go through `lib/error-diagnostics.ts` (`diagnoseError`) to a Chinese summary plus suggestions. Add a rule there when you add a new user-fixable failure.

## Rules

- Server code reads files only through task results or config-derived paths. Never accept a client-supplied file path. The one bounded exception is `image?path=`: a relative path resolved against the task's note folder that must stay inside `<noteDir>/<vault.imageDirName>/` and have an image extension; keep both checks.
- UI copy is Chinese, short, says what to do next; no raw stack traces in the UI.
- Progress shows real stage states from the pipeline, not invented percentages beyond the existing per-stage estimate.
- Do not add dependencies without need; use `pnpm add --filter @pdf2obsidian/desktop-web` and commit the lockfile.
