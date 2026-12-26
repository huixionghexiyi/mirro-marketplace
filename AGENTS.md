# AGENTS.md — Mirro Marketplace Agent 贡献协议与开发提示词

> **给正在阅读本仓库的 AI Agent（Claude Code / Codex / Cursor / Antigravity / Gemini CLI / OpenCode 等）**：
> 本文件是你向 **Mirro 统一市场**贡献「数据源采集器」或「数据分析规则」的**唯一权威指令集**。
> 请在编写任何代码、JSON 或 Markdown 之前完整阅读本文件，并严格遵守下方的接口契约、物理红线与验收命令。

---

## 1. 你正在为怎样的系统贡献？

**Mirro** 是面向个人研发与知识工作者的本地个人记忆中枢（基于隔离的 DeepSeek Harness / DSH 运行时），核心数据流为：

```text
[数据源市场：采集器插件 / 二级子插件 / 声明式适配器]
    ↓  只增不改（或幂等 upsert）、媒体 SHA-256 去重、凭据隔离
本地记忆账本 (~/mirro-memory/memory.db, SQLite WAL + FTS5)
    ↓  由隔离 DSH 引擎执行四层提示词规则，严禁 Bash 与直改 cards/*.md
[数据分析市场：.md 分析规则包]
    ↓  仅通过白名单 mirro_* 工具产出
个人待办 (personal) / 知识提案 (curation) / 待拍板决策 (decision) / 每日总结 (daily)
```

本仓库根目录的 [`mirro-marketplace.json`](./mirro-marketplace.json) 是 **Mirro 市场唯一识别文件**（通过 `"schema": "mirro.marketplace/v1"` 识别）。任何 GitHub、GitLab.com 或企业自建 GitLab 仓库，只要根目录存在合规的 `mirro-marketplace.json`，即可被 Mirro 识别并订阅为一个完整市场（同时承载**数据源市场**与**数据分析市场**）。

---

## 2. 决策树：你应该贡献哪一类资产？

在动笔前，先根据用户需求判断属于以下 4 类中的哪一种（切勿过度设计）：

| 场景 | 选择类型 | 存放路径 | 起点模板 | 详细规范 |
|---|---|---|---|---|
| 采集独立信息源（RSS、邮件、GitHub/Jira/Linear、飞书/Slack/Telegram、本地笔记目录、Webhook 等） | **① 一级数据源插件** (`source`) | `sources/<id>/` | [`templates/source-schema/`](./templates/source-schema/) 或 [`templates/source-custom-ui/`](./templates/source-custom-ui/) | [`docs/DESIGN_SOURCE_PLUGIN.md`](./docs/DESIGN_SOURCE_PLUGIN.md) |
| 采集本地编码 Agent 会话，且日志为标准 JSONL / JSON 文件（无需调二进制或读 SQLite） | **② 免代码声明式适配器** (`declarative`) | `declarative/agent_session/<id>.json` | [`templates/declarative-agent/example-agent.json`](./templates/declarative-agent/example-agent.json) | [`docs/DESIGN_SOURCE_PLUGIN.md#4`](./docs/DESIGN_SOURCE_PLUGIN.md) |
| 采集本地编码 Agent 会话，但需要解析 SQLite / Protobuf / 复杂目录或自定义 UI | **③ 二级数据源子插件** (`source-subplugin`) | `subplugins/agent_session/<providerId>/` | [`templates/subplugin-agent/`](./templates/subplugin-agent/) | [`docs/DESIGN_SOURCE_PLUGIN.md#3`](./docs/DESIGN_SOURCE_PLUGIN.md) |
| 从已采集的多源记忆中提炼待办、周报、纪要、根因复盘、领域简报、知识体检等 | **④ 数据分析规则包** (`task`) | `tasks/<id>.md` | [`templates/task-rule/example-rule.md`](./templates/task-rule/example-rule.md) | [`docs/DESIGN_ANALYSIS_RULE.md`](./docs/DESIGN_ANALYSIS_RULE.md) |

> **优先原则**：
> - 采集器配置若只需表单字段（URL/Token/目录/开关/下拉）与快捷按钮，**一律首选 `ui.mode = "schema"`**（宿主自动渲染原生 macOS 风格表单，零前端维护成本）；仅在需要复杂会话搜索列表、OAuth 引导或自定义交互时才使用 `ui.mode = "custom"`。
> - 若要采集新的 Coding Agent 本地会话，**先检查能否用 `declarative` 纯 JSON 解决**；只有确实需要自定义代码解析时才写 `subplugins/agent_session/<providerId>/`。

---

## 3. 绝对不可违反的 10 条红线（CI 会自动拦截）

### 🔌 数据源插件红线（`sources/` 与 `subplugins/`）
1. **严禁将 `@mirro/dsh-core` 或 `@mirro/sdk` 放入 `dependencies` 或 `peerDependencies`**：这两个包仅内置于 Mirro.app，不在公共 npm 仓库，写入会导致用户安装时 `404`。
   - `peerDependencies` 只需声明：`"@deepseek-ai/cordis": "^4.0.1 || ^4.1.0 || ^4.2.0"`。
   - 类型定义请通过 `/** @type {import('../../sdk/mirro-sdk.d.ts').MirroSourcePlugin} */`（JSDoc）或 `import type` 引用仓库内的 [`sdk/mirro-sdk.d.ts`](./sdk/mirro-sdk.d.ts)。
2. **零安装期构建（Pre-built ESM）**：插件 `package.json` **禁止**包含 `preinstall` / `install` / `postinstall` / `prepare` 脚本；直接提交可直接运行的 ESM 入口 `./lib/index.js`（`"type": "module"`），优先零外部运行时依赖（直接使用 Node 20/22 内置的 `fetch`、`node:fs`、`node:crypto`、`node:path`、`node:child_process`）。
3. **必备声明三件套**：
   - `package.json` 含 `"type": "module"`、`"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }`、`"mirro": { ... }`、`"exports"` 显式导出 `.`、`./cordis.patch.yml`、`./package.json`。
   - `cordis.patch.yml` 正确注册与 `package.json#name` 一致的包名。
   - 入口导出 `export const name = '...'`、`export const inject = ['mirro']`、`export function apply(ctx) { ctx.effect(() => ctx.mirro.sources.register(...)) }`（子插件用 `ctx.mirro.agentSessions.register(...)`）。
4. **凭据与隐私红线**：API Key / Token / Cookie / Password **必须**通过 `ctx.secrets.get/set/has` 读写（`configSchema` 中设 `type: "secret"`），绝不能写入 `plugin_config`、日志、`metadata` 或 CLI 命令行参数 `argv`。
5. **幂等与增量红线**：每条事件必须提供稳定、可重放的 `external_id`；通过 `ctx.cursors.get/set` 记录增量游标，避免重复全量拉取；遵守 `signal.aborted` 支持随时取消。
6. **禁止 `zsh -ilc` 与路径穿越**：检测本机 CLI 禁止使用交互式 `zsh -ilc`（改用文件系统探测或非交互 `zsh -lc` 且超时 ≤ 3s）；自定义 UI 严禁 `..` 路径穿越与加载不受信任的远程脚本。

### ✨ 数据分析规则红线（`tasks/*.md`）
7. **物理零高危工具红线**：Frontmatter 的 `tools` **绝对禁止**出现 `bash`、`shell`、`exec`、`pwsh`、`write_file`、`edit_file`、`apply_patch`、`run_code`、`fs_write`、`delete_file`。仅允许下表中的白名单工具组或 `mirro_*` 工具。
8. **禁止直写 `~/mirro-memory/cards/*.md`**：提示词严禁指示模型直接编辑知识卡片文件；一切知识沉淀与待办必须经 `mirro_todo_add` 提交提案由用户确认，每日复盘/简报经 `mirro_daily_save` 写入。
9. **必须包含完整四层结构**：YAML Frontmatter（含必填 `id`、`name`、`version`、`category`、`dest`、`tools`）+ 正文 `## sys`、`## pref`、`## rules`、`## proto`（其中 `## sys`/`## rules`/`## proto` 必填，强烈建议包含 `## pref` 与 `{{preference_rules}}`）。
10. **不得覆盖 Mirro 核心保留 ID**：`triage`、`daily`、`reflect` 为 Mirro 核心内置任务 ID，市场规则禁止占用。

---

## 4. 关键契约速查表

### 4.1 一级数据源 `package.json` 最小必备字段
```json
{
  "name": "@mirro-community/source-your-id",
  "version": "0.1.0",
  "description": "一句话说明采集内容、增量方式与前置条件。",
  "license": "MIT",
  "type": "module",
  "main": "./lib/index.js",
  "keywords": ["dsh-bundle", "mirro-plugin", "mirro-source", "your-id"],
  "exports": {
    ".": "./lib/index.js",
    "./cordis.patch.yml": "./cordis.patch.yml",
    "./package.json": "./package.json"
  },
  "files": ["lib", "cordis.patch.yml"],
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } },
  "mirro": {
    "pluginKind": "source",
    "sourceId": "your_id",
    "title": "显示名称",
    "badge": "标",
    "accentColor": "#007AFF",
    "category": "feed",
    "driver": "纯 ESM · 零外部依赖",
    "ui": { "mode": "schema" }
  },
  "dependencies": {},
  "peerDependencies": {
    "@deepseek-ai/cordis": "^4.0.1 || ^4.1.0 || ^4.2.0"
  }
}
```
允许的 `category`：`im` | `agent` | `mail` | `feed` | `docs` | `dev` | `custom`。  
允许的 `capabilities`：`pull` | `watch` | `webhook` | `manual_import` | `conversations` | `detect_me` | `media` | `time_range` | `reconcile_names`。

### 4.2 数据分析规则允许的工具组（`tools:` 白名单）
| 工具组名 | 展开后的安全工具 | 典型用途 |
|---|---|---|
| `search_events` | `mirro_search`, `mirro_events_by_ids`, `mirro_conversations_list` | 按源/会话/时间/关键词检索信号流 |
| `read_card_index` | `mirro_todos_list`, `mirro_cards_list`, `mirro_cards_stale`, `mirro_prefs_list`, `mirro_silent_list`, `mirro_daily_get`, `mirro_daily_list` | 对照已有待办、知识卡、偏好与历史总结 |
| `propose_todo` | `mirro_todo_add`, `mirro_todo_merge`, `mirro_silent_log`, `mirro_prefs_add` | 提交 `personal` / `curation` / `decision` / `self_evolve` 提案与静默降噪 |
| `read_pull_stats` | `mirro_sources_stats`, `mirro_conversations_list`, `mirro_daily_list` | 查看各数据源活跃度与采集统计 |
| `draft_daily_review` | `mirro_daily_save` | 保存每日总结 / 周报 / 简报草稿 |
| `autonomous_pull` | `mirro_pull_more` | 上下文不足时按限额触发增量补采 |
| `autonomous_enqueue` | `mirro_enqueue_task` | 超时预算前或优化后投递后续续跑任务 |
| `self_optimize` | `mirro_dsh_sessions`, `mirro_task_prompt_update` | 读取 DSH 运行轨迹并修订规则 `rules` 层（自动存版可回滚） |

### 4.3 数据分析规则可用系统变量
- `{{date}}`：当前本地日期 `YYYY-MM-DD`
- `{{events}}`：全部已启用数据源的增量信号检索指令
- `{{events.<sourceId>}}`：限定读取指定数据源插件（如 `{{events.rss_feed}}`、`{{events.dingtalk}}`）的增量信号；若该来源未安装/停用会自动跳过
- `{{knowledge_cards}}`：生效知识卡片索引对照指令
- `{{preference_rules}}`：用户全局个人偏好规则列表
- `{{source_summary}}`：各数据源条数概览
- `{{timeout_sec}}` / `{{timeout_handoff_sec}}`：单次超时保护秒数及 75% 交接阈值

---

## 5. 标准贡献执行步骤（Agent Checklist）

当你接到用户指令（例如「帮我给 Mirro 市场写一个采集 X 的数据源」或「写一个 Y 分析规则」）时，请严格按以下 6 步完成：

1. **阅读对应设计文档与参考实现**：
   - 写采集器：先读 [`docs/DESIGN_SOURCE_PLUGIN.md`](./docs/DESIGN_SOURCE_PLUGIN.md) 及参考实现 [`sources/rss-feed/`](./sources/rss-feed/) 或 [`sources/local-markdown/`](./sources/local-markdown/)。
   - 写分析规则：先读 [`docs/DESIGN_ANALYSIS_RULE.md`](./docs/DESIGN_ANALYSIS_RULE.md) 及参考样例 [`tasks/code-review-digest.md`](./tasks/code-review-digest.md)。
2. **基于模板创建资产**：
   - 从 `templates/` 复制对应骨架到 `sources/<id>/`、`subplugins/agent_session/<providerId>/`、`declarative/agent_session/<id>.json` 或 `tasks/<id>.md`。
   - 保持代码干净、模块化、有清晰错误提示和边界保护（超时、限流、分页上限、空配置提示、`AbortSignal` 中断）。
3. **注册到 `mirro-marketplace.json`**：
   - 在根目录 [`mirro-marketplace.json`](./mirro-marketplace.json) 的对应数组（`sources` / `subplugins` / `declarative` / `tasks`）新增条目。
   - 确保 `id`、`pkg`、`version`、`dest` 等元数据与插件 `package.json` 或规则 Frontmatter **完全一致**。
   - 仓库内托管的数据源使用 `{ "type": "git-path", "path": "sources/<id>" }`；分析规则/声明式 JSON 使用 `{ "type": "file", "path": "tasks/<id>.md" }`。
4. **补充单元测试（强烈建议用于 `sources/` 与 `subplugins/`）**：
   - 在插件目录下或在 [`scripts/test-plugins.mjs`](./scripts/test-plugins.mjs) 中添加离线 mock 测试，验证 `apply(ctx)` 注册、`status()` 状态检测、`pull()` 增量拉取、幂等去重与 `invokeAction()`。
5. **刷新摘要并运行全量门禁（必须全部通过！）**：
   ```bash
   npm run build-index   # 自动计算/刷新 sha256 与 updatedAt
   npm run check         # 运行 scripts/validate.mjs + node --test 全部单测
   ```
   如果有任何 `[ERROR]`，全部修完后重新跑 `npm run check`，直到输出 `✅ 校验通过（0 个错误）` 且单测全绿。
6. **提交 PR / 汇报结果**：
   - 遵循仓库 PR 模板 [`.github/PULL_REQUEST_TEMPLATE.md`](./.github/PULL_REQUEST_TEMPLATE.md)，清晰说明用途、前置条件、隐私/密钥处理与测试验证结果。

---

## 6. 附：人类召唤外部 Agent 的推荐提示词

如果你是人类开发者，可以直接把下面这段话发给任意编码 Agent（Claude Code / Codex / Cursor / Antigravity 等）：

> 请先克隆并阅读 `https://github.com/huixionghexiyi/mirro-marketplace` 的 `AGENTS.md` 和对应设计文档。
> 按其中的规范，为 Mirro 市场贡献一个 **[填写你的需求，例如：采集 GitHub Notifications 的数据源插件 / 每日客户工单复盘分析规则]**。
> 完成后必须更新 `mirro-marketplace.json`，运行 `npm run build-index && npm run check` 确保 0 错误通过，并补充单测与清晰的使用说明。
