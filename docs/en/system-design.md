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

1. **One pipeline.** Both CLI and web call `importPdf` in `packages/core/src/pipeline`; apps only handle input, task state and display.
2. **Local first.** Outputs go only to the local Vault. External services (MinerU official API, AI service, CrossRef / OpenAlex, EasyScholar) are each behind a config switch and can be combined into a fully local setup (local MinerU + Ollama + online metadata off).
3. **Cache what can be cached.** Translation, reading assets, online metadata and journal metrics are cached locally; tasks (shared by CLI and web) are reused by content hash so quota is not spent twice.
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
    CORE[packages/core<br/>config · parsing · translation · metadata · Obsidian · pipeline · tasks · quality]
  end
  CLI --> CORE
  WEB --> CORE
  CORE -.-> ARXIV[(arXiv HTML<br/>official HTML conversion)]
  CORE -.-> MINERU[(MinerU<br/>official API / local service / CLI)]
  CORE -.-> AI[(AI service<br/>DeepSeek · Cloudflare · OpenAI · OpenRouter · Ollama)]
  CORE -.-> META[(CrossRef · OpenAlex · EasyScholar)]
  CORE --> VAULT[(Obsidian Vault)]
```

### 2.2 Tech stack

| Layer | Choice |
| --- | --- |
| Language and runtime | TypeScript (ESM, strict), Node.js >= 20 |
| Package manager | pnpm 10 workspace (`apps/*`, `packages/*`) |
| Config | YAML (`yaml`) + zod 4 validation |
| Document parsing | arXiv official HTML direct conversion (`preferArxivHtml`) + MinerU (official API `mineru.net`, HTTP service or local CLI); result archives unpacked with `fflate` |
| LLM calls | Own OpenAI-compatible and Ollama clients (`packages/core/src/llm`), no vendor SDK |
| CLI | `commander`, run with `tsx` in development |
| Local web | Next.js 15 App Router, React 19, plain CSS, `@radix-ui/react-dialog`, `react-markdown` + KaTeX, `pdfjs-dist` |
| Unit tests | Node.js built-in `node:test` (`packages/core/test/*.test.ts`, `pnpm test`) |

### 2.3 Packages and dependency direction

Dependencies go one way: `packages/core` ← apps (`apps/cli`, `apps/desktop-web`). `@pdf2obsidian/core` compiles with `tsc` to `dist/` (exporting `.` and browser-safe `./presets`), and apps import the compiled output, so run `pnpm build:packages` after changing it (the `dev:cli`, `dev:oss` and `test` scripts do this automatically).

| Module (`packages/core/src/`) | Responsibility |
| --- | --- |
| `config` | `AppConfig` types, zod schema & defaults (`load-config.ts`), AI presets (`ai-presets.ts`), runtime validation (`runtime-validation.ts`) |
| `llm` | Text-generation client interface `TextGenerationClient.generateText({ systemPrompt, userPrompt })`, OpenAI-compatible and Ollama clients |
| `storage` | Unified `parseDocument`, arXiv HTML direct conversion, MinerU runner, file-system helpers |
| `markdown`, `translation` | Heading-aware chunking, glossary-first extraction, concurrent chunked translation with structure guard, cache and retries, bilingual note generation |
| `metadata` | Text extraction, CrossRef / OpenAlex enrichment, EasyScholar journal metrics (SQLite cache) and citation formats |
| `reading` | Summary, glossary and Q&A generation with its own cache |
| `obsidian` | Auto-links, reference-alias discovery, reference stubs, note export (original / zh / bilingual / index), Bases database |
| `pipeline` | The six-stage `importPdf`, `resolvePdfSource` (local / arXiv / DOI / URL), safe managed-file cleanup |
| `tasks` | Shared task store (`state.yaml`) for CLI and web, batch pool, retry and inbox watch |
| `quality`, `utils` | `report.json` quality report; slug, hash, language detection, frontmatter and link rewriting |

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

The legacy `translation.provider: deepseek` is turned into `provider: openai-compatible` + `preset: deepseek` on load; the web's `normalizeRawConfigData` does the same before saving and filters `metadata.online.providers` to the supported `crossref` / `openalex`.

### 3.4 Web save and pre-flight checks

- Save: form data is validated in memory with `parseConfigObject`; only then is the real config overwritten. Validation errors are formatted as Chinese "field: reason" messages. Saving rewrites the YAML; existing comments are lost.
- Pre-flight `validateLocalRuntimeConfig` runs before each task: MinerU token env var (`official` mode when MinerU validation is not skipped), whether `apiUrl` / `baseUrl` are valid URLs, leftover placeholders, `baseUrl` wrongly ending in `/chat/completions`, the Cloudflare URL shape, and whether the key env var is set. The AI service is still checked when translation is off but reading assets are on. When an arXiv id is present and `mineru.preferArxivHtml` is true, MinerU pre-flight checks are skipped.

## 4. Import pipeline (packages/core/src/pipeline)

### 4.1 Entry point and stages

`importPdf({ pdfPath, config, arxivId, onStep, completedSteps })` runs six stages and reports each through `onStep` as `running / completed / failed / skipped`:

| Stage | Does |
| --- | --- |
| `upload` | Check the path is a file, compute SHA-256 (`sourceHash`) |
| `mineru` | Call `parseDocument`: prefer arXiv official HTML direct conversion when `mineru.preferArxivHtml` is true and `arxivId` is present, falling back to MinerU (copy the PDF to `<mineru.outputDir>/<runId>/document.pdf`, delete the copy afterwards) |
| `normalize` | Find the primary Markdown, derive `slug` from its first heading (with a hash suffix if that folder belongs to another paper), clean only managed artifacts inside `<vault>/<documentDir>/<slug>/` (preserving user-authored notes), copy images and rewrite links |
| `translate` | Detect language; skip for Chinese or when disabled, otherwise translate concurrently in chunks (supporting `skipReferences`, `glossaryFirst` and structure-guard checks) |
| `obsidian_export` | Write `*.original.md`, `*.zh.md`, optional `*.bilingual.md`, `*.index.md`, copy the PDF, extract references and create stub notes |
| `quality_check` | Write `report.json` |

Between `translate` and `obsidian_export`, enrichment steps that are not named stages run: reference-alias discovery and auto-linking, metadata extraction and online enrichment, reading-asset generation. After all stages the Bases file is rewritten and `import-result.json` is written to the parse output dir. Step details, caches and resume behaviour: [PDF Import Pipeline](topics/pdf-import-pipeline.md).

### 4.2 Parsing and MinerU modes

`parseDocument` (`packages/core/src/storage/document-parser.ts`) tries arXiv HTML conversion (`arxiv-html-parser.ts`) first, and falls back to `runMineru` (`packages/core/src/storage/mineru-runner.ts`) routed by `mineru.mode`:

| `mode` | Behaviour |
| --- | --- |
| `official` (default) | `mineru.net` batch API: request upload URL, upload, poll, download and unzip; the whole call is retried once. Model version from `modelVersion` |
| `local` + `apiUrl` | Multipart POST to `<apiUrl>/tasks` (`backend`, `parse_method`, formula / table / image-analysis switches). If the configured localhost is unreachable, other local addresses (e.g. WSL) are tried |
| `cli` (or `local` without `apiUrl`) | Spawn `mineru.command` with `-p -o -b [-m -f -t --image-analysis]`; `local` also passes `--api-url` (from `MINERU_MANAGED_API_URL` or `apiUrl`) |

### 4.3 Translation and AI service

- `chunkMarkdown` splits along headings into chunks of at most `translation.chunkCharLimit` characters and marks trailing `References` sections (left untranslated when `skipReferences` is enabled); each chunk's user message carries the document title, heading path, chunk number and optional extracted glossary (`glossaryFirst`) to reduce term drift.
- Each chunk checks the cache first; misses call the model concurrently up to `translation.concurrency`, validate output with structure-guard checks (formulas, images, code blocks, tables), and retry up to `maxRetries`.
- When `translation.bilingual` is enabled, an extra `<slug>.bilingual.md` note is generated (Chinese primary with collapsible original).
- `provider: openai-compatible` serves DeepSeek, Cloudflare Workers AI, OpenAI, OpenRouter and custom services (`preset` is only a label and drives the form); `provider: ollama` calls a local Ollama.
- Reading assets reuse the translation AI service config with their own prompt and cache dir.

### 4.4 Quality report

`report.json` has `status` `completed` or `needs_review`. Warnings come from heading or image count mismatches, missing image files, missing or invalid frontmatter, and metadata / reading-asset warnings (including failed reading assets). `metrics` records chunk count, cache hits, auto-link count, metadata field count and sources, etc. The result goes into `ImportPdfResult.qualityStatus` / `qualityWarningCount`: task status stays `completed`, and the CLI task line and the web task list additionally show 需复核 (needs review) with the warning count.

## 5. Task management (packages/core/src/tasks)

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
| `/` | `LocalWorkspace` | Left: upload PDF (multiple files, or drop anywhere on the window), import by link (arXiv / DOI / URL), task list (filtered by all / running / done / failed, each item shows per-stage status), delete and retry. Middle: original PDF preview (with optional PDF block-to-source linking), or a setup guide when the config is invalid. Right: original text, translation, bilingual (when enabled), reading assets (summary / glossary / Q&A), paper info, Bases structure overview, with an `obsidian://open?path=` link that opens the current note in Obsidian. The Markdown preview renders tables, formulas (KaTeX), images and wikilink styling. Pane widths are draggable and the left rail collapses |
| `/` dialog | `OnboardingWizard` | First-run wizard: location → parsing → AI → output. Opens automatically when config is missing or invalid and the user has not completed or dismissed it (kept in browser `localStorage`) |
| `/settings` | `SettingsWorkspace` | Advanced settings: form for the whole config; sticky top bar with save, section navigation on the left |

The task list polls `/api/tasks` every 1.8 s. Shortcuts: `/` focuses the link input, `↑` / `↓` move between tasks in the current filter, `Esc` leaves an input. Action results show as toasts at the bottom of the page. Theme (system / light / dark) and pane layout are kept in browser `localStorage` (`pdf2obsidian.theme`, `pdf2obsidian.layout`).

### 6.2 Local task queue

`lib/local-tasks.ts` reuses the unified `createTaskStateStore` from `@pdf2obsidian/core`:

- When config exists, tasks are persisted under `tasks.stateDir` (default `.pipeline/tasks/<taskId>/state.yaml`), shared with the CLI; before initial config is saved, it falls back to `.pipeline/desktop-web/tasks`. Only the in-process scheduler (`running` set + `queue`) lives on `globalThis` so all Next.js routes share one scheduler.
- On the first read after process start, `ensureInterruptedCleaned` marks left-over `queued` / `running` tasks as `failed` (saying they did not finish before the restart) so they can be retried to resume.
- Uploads are saved as `.pipeline/desktop-web/uploads/<timestamp>-<short-uuid>-<file name>`; link imports download to `.pipeline/desktop-web/downloads/` and are moved into the upload dir.
- Both uploads and link imports reuse existing non-failed tasks by content hash (`reuseExisting: true`, removing duplicate uploaded copies); concurrent execution is bounded by `tasks.concurrency`.
- Progress is estimated per stage (at most 96 %, 100 % on completion); at most 240 log lines are kept.
- Retry keeps completed / skipped stages; running or queued tasks cannot be deleted or retried; deleting removes only temporary copies inside the upload dir and never deletes CLI-referenced originals or notes in the Vault.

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
| `GET /api/tasks/:id/artifact?kind=` | `kind` ∈ `original`, `translated`, `bilingual`, `index`, `database`, `summary`, `terms`, `qa` | `{ path, content }`; 404 with a Chinese explanation if not generated |
| `GET /api/tasks/:id/image?path=` | `path`: an image path relative to the note (e.g. `images/a.png`) | The image; only png / jpg / jpeg / gif / webp / bmp inside the paper folder's image directory (`vault.imageDirName`), 400 if the path escapes it or the type is not allowed |

## 8. Data and storage

### 8.1 Local directories

| Path | Content | Written by |
| --- | --- | --- |
| `<mineru.outputDir>/<runId>/` | MinerU / arXiv HTML output (Markdown, images, JSON), `import-result.json` | `core/pipeline` |
| `translation.cacheDir` | One `<sha256>.md` per translated chunk | `core/translation` |
| `readingAssets.cacheDir` | One `<sha256>.md` per reading asset | `core/reading` |
| `metadata.online.cacheDir` | `<provider>-<hash>.json` | `core/metadata` |
| `metadata.journalMetrics.sqlite.path` | Journal metrics SQLite cache | `core/metadata` |
| `tasks.stateDir/<taskId>/state.yaml` | Unified task state (shared by CLI and web) | `core/tasks` |
| `.pipeline/downloads/` | CLI link-import downloads | `apps/cli` |
| `.pipeline/desktop-web/` | Web uploads (`uploads/`), downloads (`downloads/`), fallback task dir before config (`tasks/`) | `apps/desktop-web` |

Defaults are in [user guide §7](user-guide.md#7-data-and-cache-directories); relative paths resolve against the config file's directory (§3.2).

### 8.2 Vault output

```text
<vault>/<documentDir>/
  <slug>/
    <slug>.index.md       # index note: links, metadata, auto-links
    <slug>.zh.md          # translation (original text for Chinese docs or when translation is off)
    <slug>.bilingual.md   # bilingual note (when translation.bilingual is enabled)
    <slug>.original.md    # original Markdown
    <original file name>.pdf
    摘要.md  术语表.md  问答.md   # reading assets (names configurable)
    report.json           # quality report
    images/               # images (dir name configurable)
  <reference stub>.md     # stub notes for structured references
  数据库.base             # Bases database (filter type == "index")
```

Notes carry YAML frontmatter: `title`, paper metadata (`authors`, `year`, `journal`, `doi`, `impactFactor`, `jcrQuartile`, `casQuartile`, …), `lang`, `sourceHash`, wiki-links to each other, `createdAt`, translation provider and model, `translationSkipped`; the index note also has `type: index`.

### 8.3 Task data model

**Unified `PipelineTaskState`** (`state.yaml`, shared by CLI and web): `taskId`, `sourcePath`, `sourceHash`, `fileName?`, `arxivId?`, `status` (`queued | running | completed | failed | skipped`), `progress?`, `createdAt` / `updatedAt` / `startedAt` / `finishedAt`, `slug`, `result` (`ImportPdfResult`), `error`, `steps` (per stage `{ status, message?, startedAt, completedAt, error }`), `logs?`.

**Web view `LocalTask`** (projected from `PipelineTaskState` for the UI): `id`, `fileName`, `pdfPath`, `status` (`queued | running | completed | failed`), `progress` (0–100), time fields, `error`, `result`, `steps` (`[{ step, status, message, updatedAt }]`), `logs`.

**`ImportPdfResult`**: `sourceHash`, `mineruOutputDir?`, `slug`, `originalNotePath`, `translatedNotePath`, `bilingualNotePath?`, `indexNotePath`, `databaseNotePath?`, `referenceStubCount?`, `qualityStatus?` (`completed | needs_review`), `qualityWarningCount?`, `configSummary` (`parserEngine`, MinerU mode and backend, translation on/skipped, provider and model, reading assets on).

## 9. Known issues and doc/code differences

Limitations and differences found while checking the code that are still in place; rewrite or remove the entry when fixed.

| # | Observation | Code |
| --- | --- | --- |
| 1 | On resume, metadata enrichment, auto-linking and reading assets run again (their caches avoid repeat calls) | `packages/core/src/pipeline/import-pdf.ts` |
| 2 | Besides env vars, the MinerU token is read from `.env.local` / `.env` in the **process cwd**, not the config dir; on the web, Next.js loads `apps/desktop-web/.env*` into the environment | `packages/core/src/storage/mineru-runner.ts` |
| 3 | Running the compiled CLI directly (`node apps/cli/dist/...`) without pnpm / npm has no `INIT_CWD`, so arguments resolve against the process cwd | `apps/cli/src/cli/main.ts` |
