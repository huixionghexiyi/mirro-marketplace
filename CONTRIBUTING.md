# Contributing to Mirro Marketplace

欢迎人类开发者与 AI Agent 向 Mirro Marketplace 贡献数据源采集器与数据分析规则！

> **如果你是 AI Agent**：请先完整阅读根目录的 [`AGENTS.md`](./AGENTS.md)，它是专门面向 Agent 优化的完整操作手册。

---

## 1. 贡献方式总览

1. **Fork 本仓库**并创建特性分支（如 `feat/source-github-issues` 或 `feat/task-standup-digest`）。
2. **从 `templates/` 复制起点骨架**到对应目录：
   - 一级数据源插件 → `sources/<id>/`
   - `agent_session` 二级子插件 → `subplugins/agent_session/<providerId>/`
   - 免代码声明式适配器 → `declarative/agent_session/<id>.json`
   - 数据分析规则包 → `tasks/<id>.md`
3. **注册到根目录 `mirro-marketplace.json`**（确保 ID、版本号、元数据与文件内一致）。
4. **刷新校验和并跑通本地检查**：
   ```bash
   npm run build-index
   npm run check
   ```
5. **发起 Pull Request**，填写 [`.github/PULL_REQUEST_TEMPLATE.md`](./.github/PULL_REQUEST_TEMPLATE.md)。

---

## 2. 审核与合入标准

| 检查维度 | 必过要求 |
|---|---|
| **自动化门禁** | GitHub Actions `Validate Mirro Marketplace` 全部通过（`build-index --check` + `validate.mjs` + `npm test`） |
| **零私有依赖** | 插件 `dependencies` / `peerDependencies` 中绝不含 `@mirro/dsh-core`、`@mirro/sdk` 或 `workspace:*` |
| **零安装期脚本** | 插件 `package.json` 不含 `preinstall` / `install` / `postinstall` / `prepare` |
| **安全与隐私** | 密钥仅存 `ctx.secrets`；不收集遥测数据；无硬编码凭据；分析规则零高危工具、不指示直改 `cards/*.md` |
| **幂等与容错** | 数据源提供稳定 `external_id` 与增量游标，妥善处理断网、超时、空配置与 `AbortSignal` 取消 |
| **可读文档** | 每个插件目录附带 `README.md`，写清用途、所需权限/凭据、数据去向与示例配置 |

---

## 3. 版本号约定

采用 Semantic Versioning (`MAJOR.MINOR.PATCH`)：
- 改动规则提示词措辞或修复采集小 Bug → 递增 `PATCH`（如 `0.1.0` → `0.1.1`）
- 新增配置项、新增支持渠道或优化分析维度 → 递增 `MINOR`（如 `0.1.0` → `0.2.0`）
- 变更 `sourceId`、`external_id` 格式或破坏性配置迁移 → 递增 `MAJOR`

修改插件 `package.json` 或规则 `.md` 的 `version` 时，请同步更新 `mirro-marketplace.json` 中对应条目的 `version` 并运行 `npm run build-index`。
