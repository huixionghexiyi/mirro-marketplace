# Mirro Marketplace

**Mirro 统一能力市场** — 基于 Git（GitHub / GitLab / 企业自建 Git）的开放市场，同时承载：
- 🔌 **数据源市场（Data Source Collectors）**：一级数据源插件、二级子插件（如编码 Agent 会话适配器）、免代码声明式 JSONL/JSON 适配器
- ✨ **数据分析市场（AI Analysis Rules）**：四层提示词 `.md` 分析规则包（物理零 Bash、禁直改 `cards/*.md`）

---

## 1. Mirro 如何识别一个 GitHub / GitLab 市场？

任何 GitHub、GitLab.com 或企业自建 GitLab 仓库，只需在根目录包含符合 [`schemas/marketplace.schema.json`](./schemas/marketplace.schema.json) 的 **`mirro-marketplace.json`**，并声明识别指纹：

```json
{
  "schema": "mirro.marketplace/v1",
  "id": "your-org.mirro-marketplace",
  "name": "Your Mirro Marketplace",
  "sources": [],
  "subplugins": [],
  "declarative": [],
  "tasks": []
}
```

用户输入任意仓库 URL（如 `https://github.com/huixionghexiyi/mirro-marketplace` 或 `https://gitlab.company.com/team/mirro-market`），Mirro 客户端即可自动探测根目录的 `mirro-marketplace.json`，验证 `schema === "mirro.marketplace/v1"` 后订阅该市场，并同时把市场内的采集器展示在 **`🔌 数据源 → 发现`**、把分析规则展示在 **`✨ 数据分析 → 发现`**。

完整协议见 [`docs/MARKETPLACE_SPEC.md`](./docs/MARKETPLACE_SPEC.md)。

---

## 2. 当前市场收录一览

### 🔌 一级数据源采集器（Sources）
| ID | 名称 | 分类 | UI 模式 | 说明 | 路径 |
|---|---|---|---|---|---|
| `dingtalk` | 钉钉工作消息 | `im` | `custom` | 通过本机 `dws` CLI 采集钉钉群聊与私聊消息 | [`sources/dingtalk`](./sources/dingtalk) |
| `wechat` | 微信本地采集 | `im` | `custom` | 读取微信 4.x SQLCipher 消息、图片/语音/表情与备注归一 | [`sources/wechat`](./sources/wechat) |
| `agent_session` | 本地 Agent 会话 | `agent` | `custom` | 薄 Hub 容器：托管脱敏/防自引用/游标与二级子插件生态 | [`sources/agent-session`](./sources/agent-session) |
| `gmail` | Gmail 邮箱 | `mail` | `custom` | Gmail REST API + OAuth 2.0：仅保存文本与小图，大图与文件不下载仅留原邮件链接 | [`sources/gmail`](./sources/gmail) |
| `rss_feed` | RSS / Atom 订阅源 | `feed` | `schema` | 零外部依赖增量采集 RSS 2.0 / Atom 订阅文章与博客更新 | [`sources/rss-feed`](./sources/rss-feed) |
| `local_markdown` | 本地 Markdown / Obsidian 笔记 | `docs` | `schema` | 增量同步本地 Markdown / Obsidian 文件夹变更与 `#标签` | [`sources/local-markdown`](./sources/local-markdown) |

### 🧩 二级数据源子插件（`agent_session` Sub-plugins）
| Provider ID | 名称 | UI 模式 | 路径 |
|---|---|---|---|
| `claude` | Claude Code | `schema` | [`subplugins/agent_session/claude`](./subplugins/agent_session/claude) |
| `antigravity` | Antigravity / Orca | `custom` | [`subplugins/agent_session/antigravity`](./subplugins/agent_session/antigravity) |
| `codex` | Codex CLI | `schema` | [`subplugins/agent_session/codex`](./subplugins/agent_session/codex) |
| `gemini` | Gemini CLI | `schema` | [`subplugins/agent_session/gemini`](./subplugins/agent_session/gemini) |
| `cursor` | Cursor | `custom` | [`subplugins/agent_session/cursor`](./subplugins/agent_session/cursor) |
| `opencode` | OpenCode | `schema` | [`subplugins/agent_session/opencode`](./subplugins/agent_session/opencode) |

### 📄 免代码声明式适配器（Declarative）
| ID | 宿主源 | 名称 | 格式 | 说明 | 路径 |
|---|---|---|---|---|---|
| `continue_dev` | `agent_session` | Continue.dev 会话 | `json` | 免代码读取 `~/.continue/sessions/*.json` 编码对话 | [`declarative/agent_session/continue_dev.json`](./declarative/agent_session/continue_dev.json) |

### ✨ 数据分析规则（Analysis Tasks）
| ID | 名称 | 分类 | 目标去向 | 默认调度 | 路径 |
|---|---|---|---|---|---|
| `triage` | 信号提取与待办整理 | 核心官方 | `triage` | 新事件触发 | [`tasks/triage.md`](./tasks/triage.md) |
| `daily` | 每日工作复盘 | 核心官方 | `daily` | 工作日 18:30 | [`tasks/daily.md`](./tasks/daily.md) |
| `reflect` | 知识自进化体检 | 核心官方 | `triage` | 手动 | [`tasks/reflect.md`](./tasks/reflect.md) |
| `self-evolve` | 提示词自我诊断 | 核心官方 | `triage` | 手动 | [`tasks/self-evolve.md`](./tasks/self-evolve.md) |
| `weekly-okr` | 周报与 OKR 复盘 | 复盘沉淀 | `daily` | 每周五 18:00 | [`tasks/weekly-okr.md`](./tasks/weekly-okr.md) |
| `meeting-minutes` | 会议纪要与行动项 | 会议办公 | `triage` | 新事件触发 | [`tasks/meeting-minutes.md`](./tasks/meeting-minutes.md) |
| `bug-postmortem` | 故障复盘与根因归档 | 工程研效 | `triage` | 手动 | [`tasks/bug-postmortem.md`](./tasks/bug-postmortem.md) |
| `web-brief` | 技术资讯每日简报 | 信息简报 | `daily` | 每日 08:30 | [`tasks/web-brief.md`](./tasks/web-brief.md) |
| `code-review-digest` | 代码评审与架构共识摘要 | 工程研效 | `triage` | 工作日 19:30 | [`tasks/code-review-digest.md`](./tasks/code-review-digest.md) |

---

## 3. 让你的 AI Agent 直接向本市场贡献！

本仓库内置了完整的 Agent-First 提示词与自动化门禁（[`AGENTS.md`](./AGENTS.md) / [`CLAUDE.md`](./CLAUDE.md)）。你可以直接把下面的话发给 Claude Code、Codex、Cursor、Antigravity 或任何编码 Agent：

> 请阅读 `https://github.com/huixionghexiyi/mirro-marketplace` 里的 `AGENTS.md`，按其中的设计规范与安全红线，为 Mirro 市场编写一个「**[描述你要采集的源或分析规则]**」，注册到 `mirro-marketplace.json`，运行 `npm run build-index && npm run check` 通过全部校验后提交 PR。

---

## 4. 三分钟自建你自己的私有 / 团队市场（GitHub 或内网 GitLab）

1. Fork 或复制本仓库到你的 GitHub / GitLab（公开或企业私有均可）。
2. 清空不需要的示例，修改根目录 [`mirro-marketplace.json`](./mirro-marketplace.json) 的 `id`、`name`、`repository`、`maintainer` 与 `trustLevel: "private"`。
3. 放入你团队内部的采集器（例如内网 Jira、语雀、企业工单、自研 IM）和团队专属分析规则（例如迭代复盘、值班巡检周报）。
4. 运行 `npm run build-index && npm run check` 确保索引与红线通过，推送后将仓库地址添加到 Mirro 即可！

---

## 5. 本地校验与开发命令

本仓库校验与测试工具 **零外部依赖**（仅需 Node.js ≥ 20）：

```bash
npm run build-index   # 自动计算/刷新声明式 JSON 与 .md 规则的 sha256 摘要
npm run validate      # 全量校验清单、插件结构、安全红线与孤儿文件
npm test              # 运行参考数据源插件的离线单元测试
npm run check         # 一键执行 validate + test（与 GitHub Actions CI 完全一致）
```

---

## 6. 文档导航

- [`AGENTS.md`](./AGENTS.md) — **AI Agent 贡献总提示词与操作清单**（`CLAUDE.md` 同义入口）
- [`docs/MARKETPLACE_SPEC.md`](./docs/MARKETPLACE_SPEC.md) — GitHub / GitLab 市场识别、安装与安全架构规范
- [`docs/DESIGN_SOURCE_PLUGIN.md`](./docs/DESIGN_SOURCE_PLUGIN.md) — 数据源采集器设计手册（一级插件 / 二级子插件 / 声明式 / 双模 UI）
- [`docs/DESIGN_ANALYSIS_RULE.md`](./docs/DESIGN_ANALYSIS_RULE.md) — 数据分析规则设计手册（四层提示词 / 工具白名单 / 变量 / 调度）
- [`CONTRIBUTING.md`](./CONTRIBUTING.md) — PR 提交流程与社区治理约定
