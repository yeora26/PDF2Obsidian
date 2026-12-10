import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import test from 'node:test';
import {
  autoLinkMarkdown,
  cleanManagedDocumentFiles,
  createTaskStateStore,
  discoverReferenceAliases,
  extractStructuredReferences,
  getCompletedSteps,
  importPipelineSteps,
  isRemotePdfSource,
  loadConfig,
  normalizeRawConfigData,
  parseConfigObject,
  pathExists,
  resetTaskForRetry,
  validateRuntimeConfig,
  type AutoLinkConfig,
  type ImportPipelineStep,
  type StepStatus
} from '../dist/index.js';
import { forAll } from './helpers/property.ts';

const defaultAutoLinkConfig: AutoLinkConfig = {
  enabled: true,
  scanDirs: [],
  excludeDirs: ['.obsidian', '.trash'],
  minAliasLength: 4,
  maxLinksPerNote: 30
};

// ─────────────────────────────────────────────────────────────────────────────
// 1. [3ec61df] 引用别名发现：Vault 已有笔记必须字节级只读，且别名可交给自动双链使用
// ─────────────────────────────────────────────────────────────────────────────
test('属性 [3ec61df]: discoverReferenceAliases 绝不修改 Vault 已有笔记内容', async () => {
  await forAll(
    { runs: 15, seed: 101 },
    (rng) => {
      const noteCount = rng.int(1, 4);
      const notes = Array.from({ length: noteCount }, (_, idx) => {
        const keywordA = rng.asciiWord(5, 9);
        const keywordB = rng.asciiWord(5, 9);
        const year = rng.int(2015, 2025);
        const title = `${keywordA} ${keywordB} study ${idx}`;
        const raw = [
          '---',
          `# 保留用户 YAML 注释 ${idx}`,
          `title: "${title}"`,
          `year: ${year}`,
          'aliases:',
          `  - existing-alias-${idx}`,
          '---',
          '',
          `User note body ${rng.asciiWord(6, 12)}`
        ].join('\n');
        return { fileName: `note-${idx}-${keywordA}.md`, title, year, raw };
      });
      return { notes };
    },
    async ({ notes }) => {
      const vaultPath = await mkdtemp(join(tmpdir(), 'pdf2obsidian-prop-alias-'));
      try {
        for (const note of notes) {
          await writeFile(join(vaultPath, note.fileName), note.raw, 'utf8');
        }

        const refLines = notes.map(
          (note, idx) => `${idx + 1}. Alice Smith: ${note.title} extended (${note.year}). J. Test.`
        );
        const markdown = ['# Paper', '', '## References', ...refLines].join('\n');

        const result = await discoverReferenceAliases({
          markdown,
          vaultPath,
          config: defaultAutoLinkConfig,
          excludeTargets: []
        });

        // 核心不变量：Vault 中每个已有笔记的字节内容必须完全不变（含注释）
        for (const note of notes) {
          const after = await readFile(join(vaultPath, note.fileName), 'utf8');
          assert.equal(after, note.raw);
        }

        // 发现的别名传给 autoLinkMarkdown 后应可被正常链接
        if (result.aliases.length > 0) {
          const first = result.aliases[0]!;
          const linked = await autoLinkMarkdown({
            markdown: `We build on ${first.alias} in our experiments.`,
            vaultPath,
            config: defaultAutoLinkConfig,
            excludeTargets: [],
            extraCandidates: result.aliases
          });
          assert.ok(linked.markdown.includes(`[[${first.target}|${first.alias}]]`));
        }
      } finally {
        await rm(vaultPath, { recursive: true, force: true });
      }
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. [3ec61df] 参考文献提取：严格限定在参考文献章节内，绝不误抓正文或后续章节
// ─────────────────────────────────────────────────────────────────────────────
test('属性 [3ec61df]: extractStructuredReferences 无参考文献章节时恒返回空数组', async () => {
  const nonRefHeadings = ['Introduction', 'Method', 'Experiments', 'Discussion', 'Appendix', '引言', '实验结果'];
  const prefixes = ['[1]', '1.', '1)', '2.'];

  await forAll(
    { runs: 80, seed: 102 },
    (rng) => {
      const sections = rng.array(1, 4, () => {
        const heading = rng.pick(nonRefHeadings);
        const lines = rng.array(1, 3, () => {
          const prefix = rng.pick(prefixes);
          return `${prefix} ${rng.asciiWord(4, 8)}: ${rng.asciiWord(6, 12)} ${rng.asciiWord(6, 12)} (2024).`;
        });
        return `## ${heading}\n${lines.join('\n')}`;
      });
      return sections.join('\n\n');
    },
    (markdown) => {
      assert.deepEqual(extractStructuredReferences(markdown), []);
    }
  );
});

test('属性 [3ec61df]: extractStructuredReferences 只提取参考文献章节内条目且不越界到后续章节', async () => {
  const refHeadings = ['## References', '## 7. References', '## **参考文献**', '## Bibliography'];
  const numberStyles = [
    (n: number) => `[${n}]`,
    (n: number) => `${n}.`,
    (n: number) => `${n})`
  ];

  await forAll(
    { runs: 60, seed: 103 },
    (rng) => {
      const refHeading = rng.pick(refHeadings);
      const bodyFakeTitle = `BodyFake${rng.hex(6)} Should Not Extract`;
      const appendixFakeTitle = `AppendixFake${rng.hex(6)} Should Not Extract`;
      const refCount = rng.int(1, 5);
      const refTitles = Array.from({ length: refCount }, (_, i) => `RealPaperTitle${i}_${rng.hex(6)}`);
      const refLines = refTitles.map((title, i) => {
        const style = rng.pick(numberStyles);
        return `${style(i + 1)} Author${i} Name: ${title} (202${i % 5}). J. Testing.`;
      });
      return { refHeading, bodyFakeTitle, appendixFakeTitle, refTitles, refLines };
    },
    ({ refHeading, bodyFakeTitle, appendixFakeTitle, refTitles, refLines }) => {
      const markdown = [
        '# Main Paper',
        '## 1. Introduction',
        `1. Fake Author: ${bodyFakeTitle} (2023).`,
        '',
        refHeading,
        ...refLines,
        '',
        '## Appendix',
        `[99] Later Author: ${appendixFakeTitle} (2024).`
      ].join('\n');

      const refs = extractStructuredReferences(markdown);
      const titles = refs.map((r) => r.title);
      assert.equal(refs.length, refTitles.length);
      assert.ok(!titles.some((t) => t.includes(bodyFakeTitle)));
      assert.ok(!titles.some((t) => t.includes(appendixFakeTitle)));
      for (const expected of refTitles) {
        assert.ok(titles.some((t) => t.includes(expected)));
      }
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. [6d400c7] Web 链接导入安全边界：isRemotePdfSource 绝不将本地路径判为远程来源
// ─────────────────────────────────────────────────────────────────────────────
test('属性 [6d400c7]: isRemotePdfSource 对任意本地路径恒返回 false，对合法远程源恒返回 true', async () => {
  await forAll(
    { runs: 100, seed: 104 },
    (rng) => {
      const word = rng.asciiWord(4, 10);
      const sub = rng.asciiWord(3, 8);
      const localCandidates = [
        `/${word}/${sub}.pdf`,
        `./${word}/${sub}.pdf`,
        `../${word}/${sub}.pdf`,
        `C:\\Users\\${word}\\${sub}.pdf`,
        `\\\\server\\share\\${word}.pdf`,
        `${word}.pdf`,
        `/etc/passwd`,
        `file:///tmp/${word}.pdf`
      ];

      const yy = String(rng.int(15, 26)).padStart(2, '0');
      const mm = String(rng.int(1, 12)).padStart(2, '0');
      const seq = String(rng.int(1000, 99999)).padStart(5, '0');
      const ver = rng.bool() ? `v${rng.int(1, 5)}` : '';
      const remoteCandidates = [
        `https://example.com/${word}/${sub}.pdf`,
        `http://example.org/${word}.pdf`,
        `${yy}${mm}.${seq}${ver}`,
        `arXiv:${yy}${mm}.${seq}${ver}`,
        `10.${rng.int(1000, 99999)}/${word}.${sub}`
      ];

      return {
        local: rng.pick(localCandidates),
        remote: rng.pick(remoteCandidates)
      };
    },
    ({ local, remote }) => {
      assert.equal(isRemotePdfSource(local), false);
      assert.equal(isRemotePdfSource(remote), true);
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. [6d400c7 & 7cc4375] 配置归一化、后端保留、Vault 相对路径净化与相对路径基准解析
// ─────────────────────────────────────────────────────────────────────────────
test('属性 [6d400c7 & 7cc4375]: 配置归一化保留所有合法 MinerU 后端、净化 documentDir 且按配置目录解析相对路径', async () => {
  const validBackends = [
    'pipeline',
    'vlm-http-client',
    'hybrid-http-client',
    'vlm-auto-engine',
    'hybrid-auto-engine'
  ] as const;

  const exampleConfig = await loadConfig(join(process.cwd(), 'pdf2obsidian.config.example.yaml'));

  await forAll(
    { runs: 60, seed: 105 },
    (rng) => {
      const backend = rng.pick(validBackends);
      const dirPart = rng.asciiWord(4, 10);
      const dirtyDocDirs = [
        `/${dirPart}/`,
        `///${dirPart}//`,
        `C:\\${dirPart}\\`,
        `\\\\host\\share\\${dirPart}`,
        dirPart
      ];
      const configDir = resolve('/tmp', `cfg-${rng.asciiWord(4, 8)}`, rng.asciiWord(3, 6));
      const relCache = `.pipeline/cache-${rng.asciiWord(3, 6)}`;
      const bareCmd = rng.bool();
      const command = bareCmd ? 'mineru' : `./.venv-${rng.asciiWord(3, 5)}/bin/mineru`;
      const legacyDeepseek = rng.bool();

      return {
        backend,
        dirtyDocDir: rng.pick(dirtyDocDirs),
        configDir,
        relCache,
        bareCmd,
        command,
        legacyDeepseek
      };
    },
    ({ backend, dirtyDocDir, configDir, relCache, bareCmd, command, legacyDeepseek }) => {
      const raw = normalizeRawConfigData({
        vault: {
          path: './my-vault',
          documentDir: dirtyDocDir,
          imageDirName: 'images'
        },
        mineru: {
          mode: 'local',
          backend,
          command,
          outputDir: '.pipeline/mineru',
          apiUrl: '127.0.0.1:30000'
        },
        translation: {
          enabled: true,
          provider: legacyDeepseek ? 'deepseek' : 'openai-compatible',
          preset: 'deepseek',
          model: exampleConfig.translation.model,
          baseUrl: exampleConfig.translation.baseUrl,
          apiKeyEnv: 'DEEPSEEK_API_KEY',
          cacheDir: relCache,
          systemPrompt: exampleConfig.translation.systemPrompt
        },
        tasks: {
          stateDir: '.pipeline/tasks',
          inboxDir: '.pipeline/inbox'
        }
      });

      const parsed = parseConfigObject(raw, configDir);

      // [6d400c7] 合法后端绝不被静默改回 pipeline
      assert.equal(parsed.mineru.backend, backend);

      // legacy provider: deepseek 恒迁移为 openai-compatible + preset: deepseek
      if (legacyDeepseek) {
        assert.equal(parsed.translation.provider, 'openai-compatible');
        assert.equal(parsed.translation.preset, 'deepseek');
      }

      // vault.documentDir 净化后必须是安全的非空相对路径
      assert.ok(parsed.vault.documentDir.length > 0);
      assert.equal(isAbsolute(parsed.vault.documentDir), false);
      assert.ok(!parsed.vault.documentDir.startsWith('/'));
      assert.ok(!/^[a-zA-Z]:/.test(parsed.vault.documentDir));

      // [7cc4375] 相对路径必须锚定在 configDir 下，而非 process.cwd()
      assert.equal(parsed.vault.path, resolve(configDir, './my-vault'));
      assert.equal(parsed.translation.cacheDir, resolve(configDir, relCache));
      assert.equal(parsed.tasks.stateDir, resolve(configDir, '.pipeline/tasks'));
      if (bareCmd) {
        assert.equal(parsed.mineru.command, 'mineru');
      } else {
        assert.equal(parsed.mineru.command, resolve(configDir, command));
      }
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. [配置预检防呆] 环境变量名字段填入疑似密钥原文时必须被拦截
// ─────────────────────────────────────────────────────────────────────────────
test('属性 [config-preflight]: apiTokenEnv / apiKeyEnv 填入密钥原文时 validateRuntimeConfig 必须报错', async () => {
  const base = await loadConfig(join(process.cwd(), 'pdf2obsidian.config.example.yaml'));

  await forAll(
    { runs: 40, seed: 106 },
    (rng) => {
      const secretLike = rng.pick([
        `sk-${rng.hex(24)}`,
        `eyJ${rng.hex(16)}.${rng.hex(16)}.${rng.hex(16)}`,
        `token-${rng.asciiWord(6, 10)}`,
        `my key ${rng.hex(6)}`
      ]);
      const target = rng.pick(['mineru', 'translation'] as const);
      return { secretLike, target };
    },
    ({ secretLike, target }) => {
      const cfg = structuredClone(base);
      if (target === 'mineru') {
        cfg.mineru.mode = 'official';
        cfg.mineru.apiTokenEnv = secretLike;
        cfg.translation.enabled = false;
        cfg.readingAssets.enabled = false;
      } else {
        cfg.mineru.mode = 'cli';
        cfg.translation.enabled = true;
        cfg.translation.provider = 'openai-compatible';
        cfg.translation.apiKeyEnv = secretLike;
      }

      assert.throws(() => validateRuntimeConfig(cfg), /应填写环境变量名|不要填写/);
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. [7cc4375 & 6d400c7] 任务状态机：中断恢复、断点续跑与内容哈希复用不变量
// ─────────────────────────────────────────────────────────────────────────────
test('属性 [7cc4375]: TaskStateStore 中断恢复、断点续跑与哈希复用满足状态机不变量', async () => {
  const allSteps: readonly ImportPipelineStep[] = importPipelineSteps;

  await forAll(
    { runs: 20, seed: 107 },
    (rng) => {
      const taskSpecs = rng.array(2, 5, () => {
        const status = rng.pick(['queued', 'running', 'completed', 'failed'] as const);
        const active = status === 'running' ? rng.bool(0.4) : false;
        const completedCount = rng.int(0, allSteps.length - 1);
        return {
          content: `PDF-PAYLOAD-${rng.hex(16)}`,
          status,
          active,
          completedCount
        };
      });
      return { taskSpecs };
    },
    async ({ taskSpecs }) => {
      const root = await mkdtemp(join(tmpdir(), 'pdf2obsidian-prop-tasks-'));
      try {
        const store = createTaskStateStore({ stateDir: join(root, 'tasks') });
        const activeIds = new Set<string>();
        const expectedStates = new Map<string, {
          status: 'queued' | 'running' | 'completed' | 'failed';
          active: boolean;
          completedSteps: ImportPipelineStep[];
        }>();

        for (let i = 0; i < taskSpecs.length; i += 1) {
          const spec = taskSpecs[i]!;
          const pdfPath = join(root, `paper-${i}.pdf`);
          await writeFile(pdfPath, spec.content, 'utf8');

          let task = await store.createOrReuseTask(pdfPath, { fileName: `paper-${i}.pdf` });

          // 构造阶段状态
          const completedSteps: ImportPipelineStep[] = [];
          for (let s = 0; s < spec.completedCount; s += 1) {
            const step = allSteps[s]!;
            task = await store.updateStep(task, step, 'completed');
            completedSteps.push(step);
          }

          if (spec.status === 'running') {
            const runningStep = allSteps[Math.min(spec.completedCount, allSteps.length - 1)]!;
            task = await store.updateStep(task, runningStep, 'running');
            task = await store.updateTask(task, { status: 'running' });
            if (spec.active) activeIds.add(task.taskId);
          } else if (spec.status === 'completed') {
            task = await store.updateTask(task, { status: 'completed', progress: 100 });
          } else if (spec.status === 'failed') {
            task = await store.updateTask(task, { status: 'failed', error: 'simulated failure' });
          }

          expectedStates.set(task.taskId, {
            status: spec.status,
            active: spec.active,
            completedSteps
          });

          // 属性 A：同内容哈希复用（仅对非 failed 任务）
          const dupPath = join(root, `dup-${i}.pdf`);
          await writeFile(dupPath, spec.content, 'utf8');
          const reused = await store.createOrReuseTask(dupPath, { fileName: `dup-${i}.pdf`, reuseExisting: true });
          if (spec.status !== 'failed') {
            assert.equal(reused.taskId, task.taskId);
          } else {
            assert.notEqual(reused.taskId, task.taskId);
            // 清理额外创建的新任务以免干扰后续中断计数断言
            await store.deleteTask(reused.taskId);
          }
        }

        // 属性 B：markInterruptedTasksFailed 仅标记不在 activeIds 中的 queued/running 任务
        const markedCount = await store.markInterruptedTasksFailed('重启中断', activeIds);
        const expectedMarked = [...expectedStates.values()].filter(
          (item) => (item.status === 'queued' || item.status === 'running') && !item.active
        ).length;
        assert.equal(markedCount, expectedMarked);

        for (const [taskId, info] of expectedStates.entries()) {
          const current = await store.readTask(taskId);
          assert.ok(current);

          if ((info.status === 'queued' || info.status === 'running') && !info.active) {
            assert.equal(current.status, 'failed');
            // 原本 running 的阶段也应被标为 failed，不再残留在 running
            for (const step of allSteps) {
              assert.notEqual(current.steps[step].status, 'running');
            }
            // 属性 C：resetTaskForRetry 必须精确保留 completed/skipped 阶段并重置其余为 pending
            const patch = resetTaskForRetry(current, '重试');
            const retried = await store.updateTask(current, patch);
            assert.equal(retried.status, 'queued');
            const kept = getCompletedSteps(retried);
            for (const doneStep of info.completedSteps) {
              assert.ok(kept.has(doneStep));
            }
            for (const step of allSteps) {
              if (!kept.has(step)) {
                assert.equal(retried.steps[step].status, 'pending' as StepStatus);
              }
            }
          } else {
            // 活跃任务与已终态任务状态不得被篡改
            assert.equal(current.status, info.status);
          }
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. [826b91b] 安全清理属性：任意用户笔记与自定义子目录在清理后 100% 保留
// ─────────────────────────────────────────────────────────────────────────────
test('属性 [826b91b]: cleanManagedDocumentFiles 对任意用户笔记与子目录零误删', async () => {
  const config = await loadConfig(join(process.cwd(), 'pdf2obsidian.config.example.yaml'));

  await forAll(
    { runs: 25, seed: 108 },
    (rng) => {
      const slug = `paper-${rng.asciiWord(5, 9)}`;
      const userNotes = rng.array(1, 4, ( ) => `user-note-${rng.hex(6)}.md`);
      const userSubdir = `custom-dir-${rng.hex(5)}`;
      const userSubFile = `memo-${rng.hex(4)}.md`;
      return { slug, userNotes, userSubdir, userSubFile };
    },
    async ({ slug, userNotes, userSubdir, userSubFile }) => {
      const docRoot = await mkdtemp(join(tmpdir(), 'pdf2obsidian-prop-clean-'));
      try {
        // 写入受管产物
        await mkdir(join(docRoot, config.vault.imageDirName), { recursive: true });
        await writeFile(join(docRoot, config.vault.imageDirName, 'a.png'), 'png');
        await writeFile(join(docRoot, `${slug}.original.md`), 'orig');
        await writeFile(join(docRoot, `${slug}.zh.md`), 'zh');
        await writeFile(join(docRoot, `${slug}.bilingual.md`), 'bi');
        await writeFile(join(docRoot, `${slug}.index.md`), 'idx');
        await writeFile(join(docRoot, config.quality.reportFileName), '{}');

        // 写入用户手写笔记与自定义子目录
        for (const note of userNotes) {
          await writeFile(join(docRoot, note), `handwritten:${note}`);
        }
        await mkdir(join(docRoot, userSubdir), { recursive: true });
        await writeFile(join(docRoot, userSubdir, userSubFile), 'keep-me');

        await cleanManagedDocumentFiles({ documentRoot: docRoot, slug, config });

        // 受管产物均被清理
        assert.equal(await pathExists(join(docRoot, `${slug}.original.md`)), false);
        assert.equal(await pathExists(join(docRoot, `${slug}.zh.md`)), false);
        assert.equal(await pathExists(join(docRoot, `${slug}.bilingual.md`)), false);
        assert.equal(await pathExists(join(docRoot, `${slug}.index.md`)), false);
        assert.equal(await pathExists(join(docRoot, config.vault.imageDirName)), false);

        // 用户笔记与自定义子目录必须完好无损
        for (const note of userNotes) {
          assert.equal(await readFile(join(docRoot, note), 'utf8'), `handwritten:${note}`);
        }
        assert.equal(await readFile(join(docRoot, userSubdir, userSubFile), 'utf8'), 'keep-me');
      } finally {
        await rm(docRoot, { recursive: true, force: true });
      }
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. [auto-link 结构保护] frontmatter / 代码块 / 行内代码 / 标题 / 图片 / 已有双链绝不被破坏
// ─────────────────────────────────────────────────────────────────────────────
test('属性 [auto-link]: autoLinkMarkdown 永不修改受保护语法区域且不超过 maxLinksPerNote', async () => {
  await forAll(
    { runs: 40, seed: 109 },
    (rng) => {
      const term = `Concept${rng.hex(6)}`;
      const maxLinks = rng.int(1, 4);
      const bodyMentions = rng.int(2, 8);
      return { term, maxLinks, bodyMentions };
    },
    async ({ term, maxLinks, bodyMentions }) => {
      const vaultPath = await mkdtemp(join(tmpdir(), 'pdf2obsidian-prop-autolink-'));
      try {
        const frontmatter = `---\ntitle: "${term} Overview"\n---`;
        const heading = `## ${term} Architecture`;
        const fencedCode = `\`\`\`ts\nconst x = "${term}";\n\`\`\``;
        const inlineCode = `Use \`${term}\` carefully.`;
        const imageLine = `![${term} diagram](images/${term}.png)`;
        const existingLink = `Already linked [[OtherNote|${term}]].`;
        const bodyLines = Array.from({ length: bodyMentions }, (_, i) => `Paragraph ${i} discusses ${term} in detail.`);

        const markdown = [
          frontmatter,
          '',
          heading,
          '',
          fencedCode,
          '',
          inlineCode,
          '',
          imageLine,
          '',
          existingLink,
          '',
          ...bodyLines
        ].join('\n');

        const result = await autoLinkMarkdown({
          markdown,
          vaultPath,
          config: { ...defaultAutoLinkConfig, maxLinksPerNote: maxLinks },
          excludeTargets: [],
          extraCandidates: [{ alias: term, target: 'TargetNote' }]
        });

        // 受保护区域必须逐字符原样保留
        assert.ok(result.markdown.startsWith(frontmatter));
        assert.ok(result.markdown.includes(`\n${heading}\n`));
        assert.ok(result.markdown.includes(fencedCode));
        assert.ok(result.markdown.includes(inlineCode));
        assert.ok(result.markdown.includes(imageLine));
        assert.ok(result.markdown.includes(existingLink));

        // 链接数量受 maxLinksPerNote 严格约束
        assert.ok(result.links.length <= maxLinks);
      } finally {
        await rm(vaultPath, { recursive: true, force: true });
      }
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. [32d8b65] Web 侧边栏折叠回归：globals.css 必须为 collapsed 状态覆写网格列
// ─────────────────────────────────────────────────────────────────────────────
test('回归 [32d8b65]: desktop-web globals.css 在任务栏收起时显式移除零宽网格列', async () => {
  const css = await readFile(join(process.cwd(), 'apps/desktop-web/app/globals.css'), 'utf8');
  assert.match(css, /\.app-shell\[data-rail="collapsed"\]\s*\{[^}]*grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/);
  assert.match(
    css,
    /\.app-shell\[data-rail="collapsed"\]\[data-with-output="true"\]\s*\{[^}]*grid-template-columns\s*:/
  );
});
