# PDF2Obsidian · System Architecture and Detailed Design

中文：[系统架构与详细设计](../zh/system-design.md)

This document describes PDF2Obsidian as it is now: its packages, how config is loaded, how one PDF becomes Obsidian notes, how tasks are persisted, the local web API, and where data lives. Step-by-step stage details are in [PDF Import Pipeline](topics/pdf-import-pipeline.md).

## 1. Introduction

### 1.1 Purpose

PDF2Obsidian is a local-first paper-processing tool. It parses a paper PDF into Markdown, enriches the paper's metadata, translates it into Simplified Chinese, generates a summary, glossary and Q&A, and writes an index note, translated note, original note and a Bases database into a local Obsidian Vault.

Two ways to use it:

- **Local web workbench** (`apps/desktop-web`): visual config, upload or import by link, preview of the original PDF and the outputs.
- **CLI** (`apps/cli`): single import, batch import, watching an inbox directory, listing and retrying tasks.

### 1.2 Design principles

1. **One pipeline.** Both CLI and web call `importPdf` in `packages/pipeline`; apps only handle input, task state and display.
2. **Local first.** Outputs go only to the local Vault. External services (MinerU official API, AI service, CrossRef / OpenAlex, EasyScholar) are each behind a config switch and can be combined into a fully local setup (local MinerU + Ollama + online metadata off).
3. **Cache what can be cached.** Translation, reading assets, online metadata and journal metrics are cached locally; CLI tasks are reused by content hash so quota is not spent twice.
4. **Resumable.** Each stage's state is persisted; a retry after failure skips completed stages.
5. **Config validated in one place.** Defaults and validation are defined once, in the zod schema used by `loadConfig`.

## 2. Architecture

### 2.1 Components

```mermaid
flowchart LR
  subgraph apps
    CLI[apps/cli<br/>commander]
    WEB[apps/desktop-web<br/>Next.js]
  end
  subgraph packages
    TASKS[tasks<br/>task store · batch · watch]
    PIPE[pipeline<br/>importPdf · resolvePdfSource]
    CORE[core<br/>config · MinerU · translation · metadata · Obsidian · quality]
    PROV[providers<br/>openai-compatible · ollama]
  end
  CLI --> TASKS --> PIPE
  CLI --> PIPE
  WEB --> PIPE
  PIPE --> CORE --> PROV
  CORE -.-> MINERU[(MinerU<br/>official API / local service / CLI)]
  PROV -.-> AI[(AI service<br/>DeepSeek · Cloudflare · OpenAI · OpenRouter · Ollama)]
  CORE -.-> META[(CrossRef · OpenAlex · EasyScholar)]
  CORE --> VAULT[(Obsidian Vault)]
```

### 2.2 Tech stack

| Layer | Choice |
| --- | --- |
| Language and runtime | TypeScript (ESM, strict), Node.js >= 20 |
| Package manager | pnpm 10 workspace (`apps/*`, `packages/*`) |
| Config | YAML (`yaml`) + zod 4 validation |
| PDF parsing | MinerU (official API `mineru.net`, HTTP service or local CLI); result archives unpacked with `fflate` |
| LLM calls | Own OpenAI-compatible and Ollama clients (`packages/providers`), no vendor SDK |
| CLI | `commander`, run with `tsx` in development |
| Local web | Next.js 15 App Router, React 19, plain CSS |

### 2.3 Packages and dependency direction

Dependencies go one way: `providers` ← `core` ← `pipeline` ← `tasks` ← apps. Each package compiles with `tsc` to `dist/`, and apps import the compiled output, so run `pnpm build:packages` after changing a package (the `dev:cli` and `dev:oss` scripts do this automatically).

| Package | Responsibility |
| --- | --- |
| `@pdf2obsidian/providers` | Text-generation client interface `TextGenerationClient.generateText({ systemPrompt, userPrompt })`, created per `provider` |
| `@pdf2obsidian/core` | Config; MinerU calls; Markdown chunking and translation; metadata extraction, online enrichment, journal metrics and citation formats; reading assets; auto-links, reference stubs, note export, Bases; quality report; utilities |
| `@pdf2obsidian/pipeline` | The six-stage `importPdf`; `resolvePdfSource` turns a local path / arXiv id / DOI / PDF URL into a local PDF |
| `@pdf2obsidian/tasks` | CLI task store, batch pool, retry, inbox watch, and the event wrapper `runCoreImportTask` |

## 3. Configuration

### 3.1 Sources and loading

- A single config file `pdf2obsidian.config.yaml` (not committed); template `pdf2obsidian.config.example.yaml`.
- CLI: `--config`, default `pdf2obsidian.config.yaml` in the directory where the command was run. Relative paths in CLI arguments (config, PDFs, inbox) resolve against that directory: `INIT_CWD` set by pnpm / npm first (`pnpm dev:cli` actually runs inside `apps/cli`), else the process cwd.
- Web: env var `PDF2OBSIDIAN_CONFIG` first, else `pdf2obsidian.config.yaml` in the workspace root (found by walking up to `pnpm-workspace.yaml`); when the file is missing the template is used as a form draft.
- Top-level sections: `vault`, `mineru`, `translation`, `tasks`, `readingAssets`, `quality`, `obsidian`, `metadata`. Common keys: [user guide §3](user-guide.md#3-configuration).

### 3.2 Validation and defaults

`loadConfig()` (`packages/core/src/config/load-config.ts`) parses YAML and runs the zod schema, which fills defaults, validates enums and types, and normalises a few values:

- `vault.documentDir` loses drive letters, UNC prefixes and leading/trailing slashes so it is a path inside the Vault; empty becomes `Thesis`.
- `mineru.apiUrl` without a scheme gets `https://`.
- Relative paths in config (`vault.path`, `mineru.outputDir`, every `cacheDir`, `tasks.stateDir` / `inboxDir`, `journalMetrics.sqlite.path`, and `mineru.command` when written as a path) are made absolute relative to the **config file's directory**; a bare command name (e.g. `mineru`) is left alone and looked up on `PATH`.
- With `translation.enabled` true and `provider` not `ollama`, `apiKeyEnv` or `apiKey` is required.

### 3.3 Migration

The legacy `translation.provider: deepseek` is turned into `provider: openai-compatible` + `preset: deepseek` on load; the web's `normalizeConfigData` does the same before saving and filters `metadata.online.providers` to the supported `crossref` / `openalex`.

### 3.4 Web save and pre-flight checks

- Save: form data is written to a temp file `.pipeline/desktop-web/config-<uuid>.yaml` and validated with `loadConfig`; only then is the real config overwritten. Validation errors are formatted as Chinese "field: reason" messages. Saving rewrites the YAML; existing comments are lost.
- Pre-flight `validateLocalRuntimeConfig` runs before each task: MinerU token env var (`official` mode), whether `apiUrl` / `baseUrl` are valid URLs, leftover placeholders, `baseUrl` wrongly ending in `/chat/completions`, the Cloudflare URL shape, and whether the key env var is set. The AI service is still checked when translation is off but reading assets are on.

## 4. Import pipeline (packages/pipeline)

### 4.1 Entry point and stages

`importPdf({ pdfPath, config, onStep, completedSteps })` runs six stages and reports each through `onStep` as `running / completed / failed / skipped`:

| Stage | Does |
| --- | --- |
| `upload` | Check the path is a file, compute SHA-256 (`sourceHash`) |
| `mineru` | Copy the PDF to `<mineru.outputDir>/<runId>/document.pdf`, call MinerU, delete the copy |
| `normalize` | Find the primary Markdown, derive `slug` from its first heading (with a hash suffix if that folder belongs to another paper), wipe and rebuild `<vault>/<documentDir>/<slug>/`, copy images |
| `translate` | Detect language; skip for Chinese or when disabled, otherwise translate in chunks |
| `obsidian_export` | Write `*.original.md`, `*.zh.md`, `*.index.md`, copy the PDF, extract references and create stub notes |
| `quality_check` | Write `report.json` |

Between `translate` and `obsidian_export`, enrichment steps that are not named stages run: reference-alias discovery and auto-linking, metadata extraction and online enrichment, reading-asset generation. After all stages the Bases file is rewritten and `import-result.json` is written to the MinerU output dir. Step details, caches and resume behaviour: [PDF Import Pipeline](topics/pdf-import-pipeline.md).

### 4.2 MinerU modes

`runMineru` (`packages/core/src/storage/mineru-runner.ts`) routes by `mineru.mode`:

| `mode` | Behaviour |
| --- | --- |
| `official` (default) | `mineru.net` batch API: request upload URL, upload, poll, download and unzip; the whole call is retried once. Model version from `modelVersion` |
| `local` + `apiUrl` | Multipart POST to `<apiUrl>/tasks` (`backend`, `parse_method`, formula / table / image-analysis switches). If the configured localhost is unreachable, other local addresses (e.g. WSL) are tried |
| `cli` (or `local` without `apiUrl`) | Spawn `mineru.command` with `-p -o -b [-m -f -t --image-analysis]`; `local` also passes `--api-url` (from `MINERU_MANAGED_API_URL` or `apiUrl`) |

### 4.3 Translation and AI service

- `chunkMarkdown` splits along headings into chunks of at most `translation.chunkCharLimit` characters; each chunk's user message carries the document title, heading path and chunk number to reduce term drift.
- Each chunk checks the cache first; misses call the model and retry up to `maxRetries` with linear back-off.
- `provider: openai-compatible` serves DeepSeek, Cloudflare Workers AI, OpenAI, OpenRouter and custom services (`preset` is only a label and drives the form); `provider: ollama` calls a local Ollama.
- Reading assets reuse the translation AI service config with their own prompt and cache dir.

### 4.4 Quality report

`report.json` has `status` `completed` or `needs_review`. Warnings come from heading or image count mismatches, missing image files, missing or invalid frontmatter, and metadata / reading-asset warnings (including failed reading assets). `metrics` records chunk count, cache hits, auto-link count, metadata field count and sources, etc. The result goes into `ImportPdfResult.qualityStatus` / `qualityWarningCount`: task status stays `completed`, and the CLI task line and the web task list additionally show 需复核 (needs review) with the warning count.

## 5. Task management (packages/tasks, CLI)

### 5.1 Task store

- One dir per task: `<tasks.stateDir>/<taskId>/state.yaml`, holding a `PipelineTaskState` (§8.3).
- `taskId` = `<yyyyMMddHHmmss>-<file-name slug>-<hash chars 7–18>`.
- `createOrReuseTask`: if a non-failed task with the same `sourceHash` exists, return it instead of processing again.

### 5.2 Batch and concurrency

`runPdfBatch` creates or reuses a task per PDF and runs only `queued` ones; `runTaskPool` is a shared-cursor pool sized by `--concurrency` or `tasks.concurrency`. A failure marks only that task `failed`.

### 5.3 Inbox watch

`watchPdfInbox` scans `tasks.inboxDir` (or the command argument) recursively every `watchPollIntervalMs` ms; submitted paths are remembered in memory, and a `running` flag prevents overlapping rounds. After a restart everything is scanned again, but finished PDFs are skipped by hash reuse.

### 5.4 Retry and resume

`retryPipelineTask` accepts only `queued` / `failed` tasks. `resetTaskForRetry` keeps `completed` / `skipped` stages and resets the rest to `pending`; `getCompletedSteps` passes the kept stages as `completedSteps` to `importPdf`, which skips them.

## 6. Local web workbench (apps/desktop-web)

### 6.1 Pages

| Path | Component | Content |
| --- | --- | --- |
| `/` | `LocalWorkspace` | Left: upload PDF (multiple files, or drop anywhere on the window), import by link (arXiv / DOI / URL), task list (filtered by all / running / done / failed, each item shows per-stage status), delete and retry. Middle: original PDF preview (with optional PDF block-to-source linking), or a setup guide when the config is invalid. Right: original text, translation, reading assets (summary / glossary / Q&A), paper info, Bases structure overview, with an `obsidian://open?path=` link that opens the current note in Obsidian. The Markdown preview renders tables, formulas (KaTeX), images and wikilink styling. Pane widths are draggable and the left rail collapses |
| `/` dialog | `OnboardingWizard` | First-run wizard: location → parsing → AI → output. Opens automatically when config is missing or invalid and the user has not completed or dismissed it (kept in browser `localStorage`) |
| `/settings` | `SettingsWorkspace` | Advanced settings: form for the whole config; sticky top bar with save, section navigation on the left |

The task list polls `/api/tasks` every 1.8 s. Shortcuts: `/` focuses the link input, `↑` / `↓` move between tasks in the current filter, `Esc` leaves an input. Action results show as toasts at the bottom of the page. Theme (system / light / dark) and pane layout are kept in browser `localStorage` (`pdf2obsidian.theme`, `pdf2obsidian.layout`).

### 6.2 Local task queue

`lib/local-tasks.ts` has its own task queue, separate from the CLI:

- Tasks live in an in-process `Map` (kept on `globalThis` so all Next.js routes share one), written to `.pipeline/desktop-web/tasks/tasks.json` (under the workspace root) on every change.
- On the first read of the task index after the process starts, `queued` / `running` tasks left over from the previous run are marked `failed` (saying they did not finish before the restart) and can be retried to resume.
- Uploads are saved as `.pipeline/desktop-web/uploads/<taskId>-<file name>`; link imports download to `.pipeline/desktop-web/downloads/` and are moved into the upload dir.
- A task starts as soon as it is created; there is no concurrency limit and no reuse by hash.
- Progress is estimated per stage (at most 96 %, 100 % on completion); at most 240 log lines are kept.
- Retry keeps completed / skipped stages; running or queued tasks cannot be deleted or retried; deleting removes the uploaded PDF but not the notes in the Vault.

### 6.3 Error diagnosis

`lib/error-diagnostics.ts` maps common errors (Cloudflare URL, OpenAI-compatible 404 / 401 / 403, MinerU token missing, MinerU service unreachable, AI key missing, …) to a Chinese summary and suggestions, stored in the task's `error` and log.

## 7. API contract

The web API is for the local page only. All routes run in the Node.js runtime and return JSON (except PDF and layout image responses).

| Method and path | Request | Response |
| --- | --- | --- |
| `GET /api/config` | — | `{ raw, data, path, exists, valid, error? }` |
| `POST /api/config` | `{ data }` (form object) or `{ raw }` (YAML text) | Same; HTTP 400 with `valid: false` on validation failure |
| `GET /api/tasks` | — | `{ tasks: LocalTask[] }`, newest first |
| `POST /api/tasks` | `multipart/form-data` with field `file` (`.pdf`), or JSON `{ url }` (arXiv id / DOI / PDF URL) | `201 { task }`; errors `400 { error }` |
| `GET /api/tasks/:id` | — | `{ task }`; 404 if missing |
| `POST /api/tasks/:id` | `{ action: "retry" }` | `{ task }`; 400 if not retryable |
| `DELETE /api/tasks/:id` | — | `{ ok: true }`; 400 while running |
| `GET /api/tasks/:id/pdf` | — | The original PDF, `Content-Type: application/pdf`, inline |
| `GET /api/tasks/:id/layout` | Optional `image=<block ID>` | `{ blocks, message? }` from the parse output, or the image associated with the block. Returns an empty array and message when coordinates are unavailable |
| `GET /api/tasks/:id/artifact?kind=` | `kind` ∈ `original`, `translated`, `index`, `database`, `summary`, `terms`, `qa` | `{ path, content }`; 404 with a Chinese explanation if not generated |
| `GET /api/tasks/:id/image?path=` | `path`: an image path relative to the note (e.g. `images/a.png`) | The image; only png / jpg / jpeg / gif / webp / bmp inside the paper folder's image directory (`vault.imageDirName`), 400 if the path escapes it or the type is not allowed |

## 8. Data and storage

### 8.1 Local directories

| Path | Content | Written by |
| --- | --- | --- |
| `<mineru.outputDir>/<runId>/` | MinerU output (Markdown, images, JSON), `import-result.json` | pipeline |
| `translation.cacheDir` | One `<sha256>.md` per translated chunk | core/translation |
| `readingAssets.cacheDir` | One `<sha256>.md` per reading asset | core/reading |
| `metadata.online.cacheDir` | `<provider>-<hash>.json` | core/metadata |
| `metadata.journalMetrics.sqlite.path` | Journal metrics SQLite cache | core/metadata |
| `tasks.stateDir/<taskId>/state.yaml` | CLI task state | tasks |
| `.pipeline/downloads/` | CLI link-import downloads | cli |
| `.pipeline/desktop-web/` | Web uploads, downloads, task index `tasks/tasks.json`, config temp files | desktop-web |

Defaults are in [user guide §7](user-guide.md#7-data-and-cache-directories); relative paths resolve against the config file's directory (§3.2).

### 8.2 Vault output

```text
<vault>/<documentDir>/
  <slug>/
    <slug>.index.md       # index note: links, metadata, auto-links
    <slug>.zh.md          # translation (original text for Chinese docs or when translation is off)
    <slug>.original.md    # original Markdown
    <original file name>.pdf
    摘要.md  术语表.md  问答.md   # reading assets (names configurable)
    report.json           # quality report
    images/               # images (dir name configurable)
  <reference stub>.md     # stub notes for structured references
  数据库.base             # Bases database (filter type == "index")
```

All three notes carry YAML frontmatter: `title`, paper metadata (`authors`, `year`, `journal`, `doi`, `impactFactor`, `jcrQuartile`, `casQuartile`, …), `lang`, `sourceHash`, wiki-links to each other, `createdAt`, translation provider and model, `translationSkipped`; the index note also has `type: index`.

### 8.3 Task data model

**CLI `PipelineTaskState`** (`state.yaml`): `taskId`, `sourcePath`, `sourceHash`, `status` (`queued | running | completed | failed | skipped`), `createdAt` / `updatedAt` / `startedAt` / `finishedAt`, `slug`, `result` (`ImportPdfResult`), `error`, `steps` (per stage `{ status, startedAt, completedAt, error }`).

**Web `LocalTask`** (element of the `tasks.json` array): `id`, `fileName`, `pdfPath`, `status` (`queued | running | completed | failed`), `progress` (0–100), time fields, `error`, `result`, `steps` (`[{ step, status, message, updatedAt }]`), `logs`.

**`ImportPdfResult`**: `sourceHash`, `slug`, `originalNotePath`, `translatedNotePath`, `indexNotePath`, `databaseNotePath?`, `qualityStatus?` (`completed | needs_review`), `qualityWarningCount?`, `configSummary` (MinerU mode and backend, translation on/skipped, provider and model, reading assets on).

## 9. Known issues and doc/code differences

Limitations and differences found while checking the code that are still in place; rewrite or remove the entry when fixed.

| # | Observation | Code |
| --- | --- | --- |
| 1 | The CLI and the web each keep their own task records and don't see each other; web tasks are not reused by content hash and have no concurrency limit | `packages/tasks`, `apps/desktop-web/lib/local-tasks.ts` |
| 2 | Re-importing the same paper wipes its paper folder first; files the user added there are deleted | `import-pdf.ts` (normalize) |
| 3 | On resume, metadata enrichment, auto-linking and reading assets run again (their caches avoid repeat calls) | `import-pdf.ts` |
| 4 | Besides env vars, the MinerU token is read from `.env.local` / `.env` in the **process cwd**, not the config dir; on the web, Next.js loads `apps/desktop-web/.env*` into the environment | `mineru-runner.ts` |
| 5 | Running the compiled CLI directly (`node apps/cli/dist/...`) without pnpm / npm has no `INIT_CWD`, so arguments resolve against the process cwd | `apps/cli/src/cli/main.ts` |
