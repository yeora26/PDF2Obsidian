import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cleanManagedDocumentFiles, loadConfig, pathExists } from '../dist/index.js';

test('cleanManagedDocumentFiles 仅清理受管产物，完整保留用户自定义笔记', async () => {
  const docRoot = await mkdtemp(join(tmpdir(), 'pdf2obsidian-vault-safe-'));
  try {
    const config = await loadConfig(join(process.cwd(), 'pdf2obsidian.config.example.yaml'));
    const slug = 'sample-paper';
    await mkdir(join(docRoot, config.vault.imageDirName), { recursive: true });
    await writeFile(join(docRoot, config.vault.imageDirName, 'fig1.png'), 'img');
    await writeFile(join(docRoot, `${slug}.zh.md`), 'old translated');
    await writeFile(join(docRoot, `${slug}.bilingual.md`), 'old bilingual');
    await writeFile(join(docRoot, 'my-custom-notes.md'), 'user handwritten note');

    await cleanManagedDocumentFiles({ documentRoot: docRoot, slug, config });

    assert.equal(await pathExists(join(docRoot, `${slug}.zh.md`)), false);
    assert.equal(await pathExists(join(docRoot, `${slug}.bilingual.md`)), false);
    assert.equal(await pathExists(join(docRoot, config.vault.imageDirName)), false);
    // 用户自定义笔记必须完好保留
    assert.equal(await pathExists(join(docRoot, 'my-custom-notes.md')), true);
  } finally {
    await rm(docRoot, { recursive: true, force: true });
  }
});
