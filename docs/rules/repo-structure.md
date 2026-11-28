# Repository Structure

> Agent-facing. Read when creating a file, moving code, or deciding which package owns a change. Architecture background: [系统设计 §2–§3](../zh/system-design.md).

## Where code goes

pnpm workspace (`pnpm-workspace.yaml`: `apps/*`, `packages/*`), TypeScript ESM, Node >= 20. `@pdf2obsidian/core` builds with `tsc` to `dist/`; apps import the built `dist`, so run `pnpm build:packages` after changing `packages/core`.

| Path | Owns | Does not own |
| --- | --- | --- |
| `packages/core/src/config` | `AppConfig` types, zod schema & defaults (`load-config.ts`), AI presets (`ai-presets.ts`, exported via `@pdf2obsidian/core/presets`), runtime validation (`runtime-validation.ts`) | — |
| `packages/core/src/llm` | Unified text-generation clients (`openai-compatible`, `ollama`, `http-client`, `createTextGenerationClient`) | Prompts, caching |
| `packages/core/src/storage` | File helpers, unified `parseDocument` (`document-parser.ts`), arXiv HTML direct converter (`arxiv-html-parser.ts`), MinerU runner (`mineru-runner.ts`) | — |
| `packages/core/src/markdown`, `translation` | Heading-aware chunking (with `References` detection), glossary-first extraction, concurrent chunked translation with cache/retry/structure-guard, bilingual output | — |
| `packages/core/src/metadata` | Metadata extraction from Markdown, CrossRef / OpenAlex enrichment, EasyScholar journal metrics (SQLite cache), citation formats, overrides | — |
| `packages/core/src/reading` | 摘要 / 术语表 / 问答 generation with its own cache | — |
| `packages/core/src/obsidian` | Auto WikiLinks, reference alias discovery, structured references and stub notes, note export (original / zh / bilingual / index), Bases file | — |
| `packages/core/src/pipeline` | `importPdf` orchestrator, `resolvePdfSource` (local / arXiv / DOI / URL), `cleanManagedDocumentFiles`, `buildIndexNoteBody` | Task persistence |
| `packages/core/src/tasks` | Unified task store (`state.yaml` per task, shared by CLI & Web), batch pool, retry, inbox watch | Web HTTP routes |
| `packages/core/src/quality`, `utils` | `report.json`; slug, hash, language detection, frontmatter, link rewriting | — |
| `packages/core/test` | Node built-in unit tests (`pnpm test`) | — |
| `apps/cli` | `commander` entry (`src/cli/main.ts`): `import`, `batch`, `watch`, `tasks list/show/retry` | Business logic |
| `apps/desktop-web` | Next.js 15 App Router workbench: `app/` pages and `app/api/*` routes, `components/` (`workspace/TaskRail`, `workspace/OutputPane`, etc.), `lib/` (thin config & task adapters, error diagnostics, paths) | Pipeline stages |
| `docs/` | `zh/` (source), `en/` (mirror), `rules/` (agent-facing) | — |

Dependency direction: `packages/core` ← `apps/*`. Never import an app from `packages/core`.

## Runtime and generated paths (git-ignored, never commit)

`.pipeline/` (MinerU/arXiv output, caches, tasks, uploads, SQLite), `node_modules/`, `dist/`, `.next/`, `*.tsbuildinfo`, `*.sqlite`, `*.db`, `pdf2obsidian.config.yaml`, `.env*` (except `.env.example`), `output/`.

- `pnpm dev:cli` and `pnpm dev:oss` run inside `apps/cli` / `apps/desktop-web` (pnpm `--filter`), not the repo root. So never resolve a user path against `process.cwd()`: config paths resolve against the config file's dir (`loadConfig`), CLI arguments against `INIT_CWD`, web data against the workspace root (`lib/paths.ts`).
- Scratch files, sample PDFs and experiment output go in a temp dir outside the repo.
- Never hand-edit files in a user's Vault or in `.pipeline/` to "fix" a result; re-run the task.

## Naming

- Files `kebab-case.ts`; React components `PascalCase.tsx` in `apps/desktop-web/components/`.
- Core package is `@pdf2obsidian/core` (exports `.` and browser-safe `./presets`).
- Config keys are `camelCase` under an existing top-level section; secret keys are referenced by env-var name in a `*Env` key.
