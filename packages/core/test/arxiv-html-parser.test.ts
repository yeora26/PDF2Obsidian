import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  convertArxivHtmlToMarkdown,
  extractArxivIdFromText,
  parseArxivHtmlToMarkdown
} from '../dist/index.js';

test('extractArxivIdFromText 兼容 ID、URL 与带任务前缀的 PDF 文件名', () => {
  assert.equal(extractArxivIdFromText('2301.12345'), '2301.12345');
  assert.equal(extractArxivIdFromText('arXiv:2301.12345v2'), '2301.12345v2');
  assert.equal(extractArxivIdFromText('https://arxiv.org/abs/2405.00001'), '2405.00001');
  assert.equal(extractArxivIdFromText('https://arxiv.org/html/2405.00001v1'), '2405.00001v1');
  assert.equal(extractArxivIdFromText('/tmp/uploads/20261128-abcd1234-2405.00001.pdf'), '2405.00001');
  assert.equal(extractArxivIdFromText('/tmp/uploads/my-normal-paper.pdf'), undefined);
});

test('convertArxivHtmlToMarkdown 保留标题、摘要、行内与块级公式、表格、图片和参考文献', () => {
  const sampleHtml = `
    <html><body>
      <article class="ltx_document">
        <h1 class="ltx_title">Attention Is All You Need</h1>
        <div class="ltx_abstract">
          <p>We propose the <strong>Transformer</strong> using <math alttext="\\text{Attention}(Q,K,V)">Attention</math>.</p>
        </div>
        <h2>1 Introduction</h2>
        <p>The scaled dot-product is defined as:</p>
        <table class="ltx_equation"><tr><td><math alttext="\\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V">eq</math></td></tr></table>
        <figure>
          <img src="x1.png" alt="Architecture" />
          <figcaption>Figure 1: Model architecture.</figcaption>
        </figure>
        <table>
          <tr><th>Model</th><th>BLEU</th></tr>
          <tr><td>Transformer</td><td>28.4</td></tr>
        </table>
        <section class="ltx_bibliography">
          <h2>References</h2>
          <ul>
            <li class="ltx_bibitem">[1] Bahdanau et al., Neural Machine Translation, 2015.</li>
          </ul>
        </section>
      </article>
    </body></html>
  `;

  const converted = convertArxivHtmlToMarkdown(sampleHtml, 'https://arxiv.org/html/1706.03762/');
  assert.match(converted.markdown, /# Attention Is All You Need/);
  assert.match(converted.markdown, /## Abstract/);
  assert.match(converted.markdown, /\$\\text\{Attention\}\(Q,K,V\)\$/);
  assert.match(converted.markdown, /\$\$\n\\text\{softmax\}/);
  assert.match(converted.markdown, /!\[Architecture\]\(images\/arxiv-fig-1-/);
  assert.match(converted.markdown, /\| Model \| BLEU \|/);
  assert.match(converted.markdown, /\| Transformer \| 28\.4 \|/);
  assert.match(converted.markdown, /## References/);
  assert.match(converted.markdown, /Bahdanau et al\./);
  assert.equal(converted.images.length, 1);
});

test('parseArxivHtmlToMarkdown 在 HTML 存在时输出同构 document.md 与图片，404 时返回 parsed=false', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'pdf2obsidian-arxiv-test-'));
  try {
    const fakeHtml = `
      <html><body><article class="ltx_document">
        <h1>Test Arxiv Paper Title</h1>
        <p>${'This is a long enough paragraph for testing arXiv HTML direct conversion into clean markdown. '.repeat(4)}</p>
        <figure><img src="fig1.png" alt="Fig 1" /><figcaption>Caption 1</figcaption></figure>
      </article></body></html>
    `;

    const okResult = await parseArxivHtmlToMarkdown({
      arxivId: '2401.00001',
      outputDir: outDir,
      fetchImpl: (async (url: string | URL) => {
        const href = String(url);
        if (href.endsWith('.png')) {
          return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
        }
        return new Response(fakeHtml, { status: 200, headers: { 'Content-Type': 'text/html' } });
      }) as typeof fetch
    });

    assert.equal(okResult.parsed, true);
    assert.equal(okResult.imageCount, 1);
    assert.ok(okResult.markdownPath);
    const md = await readFile(okResult.markdownPath!, 'utf8');
    assert.match(md, /# Test Arxiv Paper Title/);

    const missResult = await parseArxivHtmlToMarkdown({
      arxivId: '1501.00001',
      outputDir: outDir,
      fetchImpl: (async () => new Response('Not Found', { status: 404 })) as typeof fetch
    });
    assert.equal(missResult.parsed, false);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
