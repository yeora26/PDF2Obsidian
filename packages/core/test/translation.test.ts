import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildBilingualMarkdown,
  chunkMarkdown,
  computeTranslationCacheKey,
  inspectTranslationStructure,
  isReferencesHeadingPath,
  loadConfig,
  translateMarkdownInChunks,
  type TranslationConfig
} from '../dist/index.js';

test('chunkMarkdown 正确识别参考文献节并且不与正文跨边界合并', () => {
  const md = [
    '# Paper Title',
    '',
    '## 1. Introduction',
    'Intro text here.',
    '',
    '## 2. Method',
    'Method details.',
    '',
    '## References',
    '[1] Vaswani et al. Attention Is All You Need.'
  ].join('\n');

  const chunks = chunkMarkdown(md, 5000);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0]?.isReferences, false);
  assert.equal(chunks[1]?.isReferences, true);
  assert.match(chunks[1]?.content ?? '', /Vaswani/);
});

test('isReferencesHeadingPath 支持中英文及带编号标题', () => {
  assert.equal(isReferencesHeadingPath(['Title', 'References']), true);
  assert.equal(isReferencesHeadingPath(['Title', '7. References']), true);
  assert.equal(isReferencesHeadingPath(['标题', '参考文献']), true);
  assert.equal(isReferencesHeadingPath(['Title', 'Related Work']), false);
});

test('inspectTranslationStructure 检测图片、公式、代码块缺失与严重截断', () => {
  const original = [
    'Text with image ![fig1](images/fig1.png) and math:',
    '$$E = mc^2$$',
    '```python',
    'print(1)',
    '```'
  ].join('\n');

  const okTranslated = [
    '带图片的文本 ![fig1](images/fig1.png) 和公式：',
    '$$E = mc^2$$',
    '```python',
    'print(1)',
    '```'
  ].join('\n');
  assert.equal(inspectTranslationStructure(original, okTranslated).ok, true);

  const broken = inspectTranslationStructure(original, '只有一行文字，丢了图片和公式');
  assert.equal(broken.ok, false);
  assert.ok(broken.issues.length >= 3);
});

test('buildBilingualMarkdown 生成中文为主 + 折叠原文 callout，跳过块保留原文', () => {
  const output = buildBilingualMarkdown([
    { original: 'Hello world.\nSecond line.', translated: '你好世界。\n第二行。' },
    { original: '## References\n[1] Ref A', translated: '## References\n[1] Ref A', skipped: true }
  ]);

  assert.match(output, /你好世界。/);
  assert.match(output, /> \[!quote\]- 原文/);
  assert.match(output, /> Hello world\./);
  assert.match(output, /## References\n\[1\] Ref A$/);
});

test('translateMarkdownInChunks 支持并发翻译、跳过参考文献、术语表前置、进度回调与缓存命中', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'pdf2obsidian-trans-test-'));
  try {
    const config: TranslationConfig = {
      enabled: true,
      provider: 'openai-compatible',
      preset: 'custom',
      model: 'mock-model',
      baseUrl: 'https://example.com/v1',
      apiKey: 'mock-key',
      systemPrompt: 'Translate to Chinese.',
      chunkCharLimit: 120,
      concurrency: 2,
      skipReferences: true,
      glossaryFirst: true,
      bilingual: true,
      cacheDir,
      maxRetries: 1
    };

    let callCount = 0;
    const mockClient = {
      async generateText(input: { systemPrompt: string; userPrompt: string }) {
        callCount += 1;
        if (input.systemPrompt.includes('术语校对')) {
          return 'Transformer => Transformer\nAttention => 注意力机制';
        }
        // 验证术语表已被注入到分块提示词中
        assert.match(input.userPrompt, /Attention => 注意力机制/);
        return input.userPrompt.includes('Section A') ? '## 第一节\n这是中文内容 A。' : '## 第二节\n这是中文内容 B。';
      }
    };

    const markdown = [
      '## Section A',
      'Attention mechanism in Transformer is widely used for sequence modeling tasks across domains.',
      '',
      '## Section B',
      'Another paragraph about Transformer architectures and evaluation benchmarks in practice.',
      '',
      '## References',
      '[1] Vaswani et al., 2017.'
    ].join('\n');

    const progressEvents: number[] = [];
    const first = await translateMarkdownInChunks({
      markdown,
      title: 'Test Paper',
      config,
      client: mockClient,
      onProgress: (event) => {
        progressEvents.push(event.completed);
      }
    });

    assert.equal(first.chunks.length, 3);
    assert.equal(first.chunks[2]?.skipped, true);
    assert.equal(progressEvents.length, 3);
    assert.match(first.markdown, /\[1\] Vaswani et al\., 2017\./);
    assert.ok(first.bilingualMarkdown?.includes('> [!quote]- 原文'));
    assert.equal(callCount, 3); // 1 次术语表 + 2 个正文块，参考文献块被跳过

    // 二次运行应全部命中缓存（0 次新 LLM 调用）
    const callsBeforeSecond = callCount;
    const second = await translateMarkdownInChunks({
      markdown,
      title: 'Test Paper',
      config,
      client: mockClient
    });
    assert.equal(callCount, callsBeforeSecond);
    assert.equal(second.chunks.filter((c) => c.cacheHit).length, 2);
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test('computeTranslationCacheKey 在无术语表时稳定，有术语表时隔离', () => {
  const config: TranslationConfig = {
    provider: 'openai-compatible',
    model: 'm',
    baseUrl: 'https://example.com',
    systemPrompt: 'sys',
    chunkCharLimit: 1000,
    cacheDir: '.cache',
    maxRetries: 1
  };
  const chunk = { index: 0, headingPath: [], content: 'hello' };
  const k1 = computeTranslationCacheKey(config, chunk, '');
  const k2 = computeTranslationCacheKey(config, chunk, '');
  const k3 = computeTranslationCacheKey(config, chunk, 'hello => 你好');
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
});

test('loadConfig 能正确解析示例配置文件并填充翻译新字段默认值', async () => {
  const cfg = await loadConfig(join(process.cwd(), 'pdf2obsidian.config.example.yaml'));
  assert.equal(cfg.translation.concurrency, 3);
  assert.equal(cfg.translation.skipReferences, true);
  assert.equal(cfg.translation.glossaryFirst, true);
  assert.equal(cfg.translation.bilingual, false);
});
