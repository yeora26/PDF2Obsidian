# PDF2Obsidian Desktop Web

`apps/desktop-web` 是 PDF2Obsidian 的本地 Web 工作台，面向个人桌面使用。

## 当前能力

- 读取和保存根目录 `pdf2obsidian.config.yaml`（通过 `@pdf2obsidian/core` 内存校验）
- 使用示例配置作为首次启动草稿，支持首次启动向导与高级设置页
- 可视化配置 Vault、MinerU / arXiv HTML 解析、AI 服务和输出增强
- 支持多选上传 / 拖拽 PDF，或按 arXiv ID / DOI / PDF 链接导入
- 复用 `@pdf2obsidian/core` 统一任务存储（与 CLI 共享 `tasks.stateDir`）、内容哈希复用与并发队列控制
- 轮询展示任务状态和阶段进度，支持断点续跑重试与删除本地任务记录
- 预览原 PDF，并支持基于 MinerU 坐标的 PDF 区块与原文双向定位
- 预览原文、译文、双语对照（开启时）、阅读材料、论文信息和 Bases 内容（支持 KaTeX 公式、表格、图片渲染，以及一键在 Obsidian 中打开）

## 启动

```bash
pnpm dev:oss
```

如果需要指定配置文件：

```bash
PDF2OBSIDIAN_CONFIG=/path/to/pdf2obsidian.config.yaml pnpm dev:oss
```

默认访问：

```text
http://localhost:3000
```

