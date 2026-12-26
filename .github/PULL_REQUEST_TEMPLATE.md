## 贡献类型（勾选一项）

- [ ] 🔌 一级数据源采集器（`sources/<id>/`）
- [ ] 🧩 二级数据源子插件（`subplugins/<hostSource>/<providerId>/`）
- [ ] 📄 免代码声明式适配器（`declarative/agent_session/<id>.json`）
- [ ] ✨ 数据分析规则包（`tasks/<id>.md`）
- [ ] 📚 文档 / 规范 / 模板改进

## 变更说明

- **条目 ID / 包名**：
- **解决什么场景 / 采集什么数据 / 产出什么结论**：
- **是否需要外部 CLI 或密钥**（若需要，确认已通过 `ctx.secrets` 隔离存储）：

## 必过自检清单（人类与 AI Agent 均需完成）

- [ ] 已完整阅读仓库根目录的 [`AGENTS.md`](../AGENTS.md) 与对应设计规范
- [ ] 已将新条目注册到 [`mirro-marketplace.json`](../mirro-marketplace.json)
- [ ] 已运行 `npm run build-index` 刷新文件 `sha256` 摘要
- [ ] 已运行 `npm run check`（`validate.mjs` + 插件单测）且 **0 错误通过**
- [ ] **安全红线确认**：
  - 数据源插件未将 `@mirro/dsh-core` / `@mirro/sdk` 放入 `dependencies` 或 `peerDependencies`
  - 数据源插件无安装期 `prepare` / `postinstall` 脚本、无硬编码密钥、无 `zsh -ilc`
  - 分析规则 `.md` 未声明任何高危工具（`bash` / `write_file` 等），且不指示 Agent 直改 `cards/*.md`
