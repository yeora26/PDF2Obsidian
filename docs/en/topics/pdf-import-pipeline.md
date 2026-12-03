# PDF Import Pipeline: From PDF to Obsidian Notes

Status: current state. 中文：[PDF 导入流水线](../../zh/topics/pdf-import-pipeline.md)

This document follows the code in execution order: how one PDF goes from input to the Vault, and for each step its caches, what it writes to the Vault and its known risks. Code: `packages/core/src/pipeline/import-pdf.ts` (pipeline), `packages/core/src/pipeline/resolve-pdf-source.ts` (source resolution), `packages/core/src/**` (step implementations). Overview: [system design §4](../system-design.md#4-import-pipeline-packagescoresrcpipeline).

```mermaid
flowchart TD
  S[Source: path / arXiv / DOI / URL] --> R[resolvePdfSource downloads a local PDF]
  R --> U[upload: compute sourceHash]
  U --> M[mineru: parse to Markdown + images]
  M --> N[normalize: primary Markdown, slug, rebuild paper folder]
  N --> T{translate: Chinese or translation off?}
  T -- yes --> T0[skip, use original]
  T -- no --> T1[translate in chunks, check cache]
  T0 --> E
  T1 --> E[enrich: reference aliases · auto-links · metadata · reading assets]
  E --> X[obsidian_export: write three notes, copy PDF, reference stubs]
  X --> Q[quality_check: report.json]
  Q --> B[rewrite 数据库.base, write import-result.json]
```

---

## 1. Source resolution

`resolvePdfSource(input, outputDir, baseDir?)` decides the input type:

- Input starting with `http(s)://`, shaped like `arXiv:2401.12345` / `2401.12345`, or starting with `10.xxxx/` is remote and downloaded to `outputDir`; anything else is a local file.
- arXiv ids download from `arxiv.org`; DOIs are looked up on `api.crossref.org` for a PDF link, falling back to `doi.org`; URLs are downloaded directly. The Crossref lookup times out after 15 s, a download after 5 min.
- Local relative paths resolve against the caller's `baseDir` (the CLI passes the invocation dir). Callers must pass the raw input so the type is detected before any path resolution.
- The CLI downloads to `.pipeline/downloads/` next to the config file; the web downloads to `.pipeline/desktop-web/downloads/` and moves the file into the upload dir. The web accepts remote sources only (`isRemotePdfSource`) and rejects local paths.

## 2. upload

Check the path is a file and compute its SHA-256 as `sourceHash`. From it:

- `runId` = first 15 chars of the file-name slug + `-` + first 16 chars of the hash; the parse dir is `<mineru.outputDir>/<runId>/`.
- Task `taskId` and task reuse are also based on this hash (see [system design §5](../system-design.md#5-task-management-packagescoresrctasks)).

## 3. mineru

1. Call `parseDocument`: when `mineru.preferArxivHtml` is true and `arxivId` is present, try fetching and converting arXiv official HTML directly to Markdown + images first, falling back to MinerU if unavailable.
2. When falling back to MinerU, copy the PDF to `<parse dir>/document.pdf` (so special characters in the file name don't affect MinerU), call the official API, HTTP service or local command according to `mineru.mode` ([system design §4.2](../system-design.md#42-parsing-and-mineru-modes)), and delete the copy afterwards.
3. The official API returns a zip, which is downloaded and unpacked into the parse dir.

Cache: the parse dir itself. On resume, a completed `mineru` stage is not re-run; the existing output is read. Changing how `runId` is built makes every paper parse again.

## 4. normalize

1. `findPrimaryMarkdown` finds the primary Markdown in the parse dir (preferring a file named `document`).
2. The first heading is the original title (else the file name); `toSlug` derives the base slug. `resolveUniqueSlug` reads `sourceHash` from `<documentDir>/<base slug>/<base slug>.index.md`: if the folder or index note is missing or the hash matches, the base slug is used; if it belongs to another paper, `<base slug>-<first 8 hash chars>` is used.
3. Paper folder `documentRoot` = `<vault.path>/<vault.documentDir>/<slug>/`. `cleanManagedDocumentFiles` removes only managed artifacts (`images/`, `*.original.md`, `*.zh.md`, `*.bilingual.md`, `*.index.md`, reading assets, `report.json`) while **preserving user-authored notes** in that folder, then copies extracted `images/` to `<documentRoot>/<imageDirName>/`.
4. `rewriteMarkdownAssetLinks` rewrites image links to Vault paths.

On resume, cleanup and copying are skipped, but the primary Markdown is read and the slug recomputed (later steps need them).

## 5. translate

1. `detectMarkdownLanguage` strips frontmatter, code, links, URLs, digits and punctuation, then counts Han and Latin letters: ≥ 120 Han with a high enough ratio → `zh-CN`; ≥ 120 Latin with Han ratio < 8 % → `en`; otherwise `unknown`.
2. For `zh-CN` or `translation.enabled: false`, translation is skipped and the translated note uses the original.
3. Otherwise `translateMarkdownInChunks`:
   - `chunkMarkdown` first splits into semantic sections by heading (keeping the heading path and marking trailing `References` / `参考文献` sections), then splits long sections and merges small ones, each at most `chunkCharLimit`. When `skipReferences` is enabled, reference chunks are kept untranslated.
   - When `glossaryFirst` is enabled, a glossary is extracted from the title, abstract and headings before translation and injected into chunk prompts.
   - Cache key per chunk = sha256(provider, preset, baseUrl, model, systemPrompt, chunk content, optional `#glossary` section); cache file `<translation.cacheDir>/<key>.md`.
   - On a miss it sends the system prompt plus a user message concurrently up to `translation.concurrency`; outputs are checked by structure guard (formulas, images, code blocks, tables) and retried up to `maxRetries`.
   - Translated chunks are joined with blank lines; when `translation.bilingual` is enabled, a bilingual note (`<slug>.bilingual.md`) is also built.
4. On resume with `translate` completed, the existing `<slug>.zh.md` minus its frontmatter is used as the translation.

Cache: changing the model, service URL or prompt re-translates every chunk; so does changing the chunking rules or the user-message format (the latter is not in the cache key but changes the output — decide whether to clear the cache when changing it).

## 6. Enrichment steps between stages

These are not named stages and run on every run, including resumes:

| Step | Does | Key config |
| --- | --- | --- |
| Reference-alias discovery | Fuzzy-match reference titles in original + translation against existing Vault notes; the aliases found are used only by this import's auto-linking and are not written back to the matched notes; the count goes into the index note | `obsidian.autoLink` |
| Auto-link | Scan the Vault (`scanDirs`, minus `excludeDirs`) for titles and aliases and replace mentions in the translation with `[[target\|text]]`; skip frontmatter, code blocks, headings, existing links and images; the paper's own notes and reading assets are not targets; at most `maxLinksPerNote` per note | `minAliasLength`, `maxLinksPerNote` |
| Metadata | Text extraction → CrossRef / OpenAlex fill empty fields in turn (a failing source only adds a warning; low title similarity counts as a false hit and an empty result is cached) → local journal-metrics DB → EasyScholar → apply `overrides` by slug or PDF file name | `metadata.*` |
| Reading assets | Take half of `maxSourceChars` from the original and half from the translation (head and tail when longer), generate summary, glossary and Q&A with the reading-asset prompt; add frontmatter and a link back to the index note; write straight into the paper folder | `readingAssets.*` |

Reading-asset cache key = sha256(the four AI-service fields, `readingAssets.systemPrompt`, `sourceHash`, asset kind, asset prompt). Content problems such as a missing index-link placeholder are warnings; if an asset's model call still fails after retries, that asset is skipped (no file, no link in the index note), the reason goes into the quality report as a warning, and the import continues.

## 7. obsidian_export

1. Build three notes, each with frontmatter (paper metadata, `lang`, `sourceHash`, links to each other, `createdAt`, translation provider and model, `translationSkipped`):
   - `<slug>.original.md`: original Markdown (links rewritten).
   - `<slug>.zh.md`: auto-linked translation.
   - `<slug>.index.md`: title; links to original / translation / PDF / reading assets; language detection; metadata list; auto-link list; `type: index`.
2. Copy the original PDF into the paper folder.
3. `extractStructuredReferences` scans only the original's section headed References / Bibliography / 参考文献 etc. (up to the next heading; no such section means no stubs), finds numbered `Author: Title` references (`[1]`, `1.`, `1)`, …) and extracts title, authors, year, DOI, arXiv id and journal; `createReferenceStubs` creates stub notes under `<vault>/<documentDir>/` for entries with no same-title note in the Vault and skips the rest.

## 8. quality_check and wrap-up

1. `createQualityReport` compares heading and image counts between original and translation, checks that image files exist and frontmatter is valid, collects metadata and reading-asset warnings, and writes `<documentRoot>/<quality.reportFileName>`. Any warning gives `status: needs_review`; the status and warning count go into the result as `qualityStatus` / `qualityWarningCount` (read from the existing report when the stage is skipped on resume).
2. After all stages (regardless of resume), `exportObsidianDatabase` rewrites `<documentDir>/<database.fileName>`, filtering notes with `type == "index"` inside `documentDir` and listing name, title, authors, year, journal, citations, impact factor, JCR, CAS quartile, DOI, APA and BibTeX citations.
3. `import-result.json` (`sourceHash`, `slug`, `databaseNotePath`) is written to the parse dir and `ImportPdfResult` is returned.

## 9. Resume behaviour summary

| Stage | On resume |
| --- | --- |
| `upload` | Always runs (hash recomputed) |
| `mineru` | Skipped if completed; existing parse dir is read |
| `normalize` | If completed, deletion and image copy are skipped; slug is still recomputed |
| `translate` | If completed, translation is restored from the existing `*.zh.md` |
| Enrichment steps | Always run, relying on their caches |
| `obsidian_export` | Skipped if completed (no notes or stubs written) |
| `quality_check` | Skipped if completed |
| Bases and `import-result.json` | Always run |
