# Mirro Marketplace Protocol Specification (`mirro.marketplace/v1`)

本文档定义 **如何将任意 GitHub、GitLab.com 或企业自建 GitLab 仓库作为 Mirro 的统一能力市场**，同时承载「数据源采集器市场」与「数据分析规则市场」，以及 Mirro 客户端如何识别、拉取、安装与校验其中的资产。

---

## 1. 核心设计目标

1. **零后端服务器（Git-Native）**：市场本身就是一个普通的 Git 仓库，无需搭建和维护中心化后端或私有 npm registry。
2. **双市场合一**：一个仓库同时管理 **数据源（`sources` / `subplugins` / `declarative`）** 与 **数据分析规则（`tasks`）**，方便个人或企业团队用单一地址分发一整套「采集 + 分析」工作流。
3. **单一识别文件**：通过仓库根目录的 **`mirro-marketplace.json`** 及顶层指纹 `"schema": "mirro.marketplace/v1"` 即可 100% 确定该仓库为合法 Mirro 市场。
4. **公私两用（GitHub + GitLab + 私有内网）**：同时兼容 GitHub 公开市场、GitLab.com、企业自建内网 GitLab 与带 SSH / PAT 鉴权的私有仓库。
5. **Monorepo 与外链联邦并存**：社区贡献者既可以直接把插件/规则提交到市场仓库目录内，也可以仅在 `mirro-marketplace.json` 里登记指向独立 Git 仓、npm 包或 Release Tarball 的外链。
6. **Agent-First 可进化**：每个市场仓库内置 `AGENTS.md` + `schemas/` + `scripts/validate.mjs`，任何外部 AI Agent 读到仓库即可自主贡献并完成本地验收。

---

## 2. 仓库识别与 URL 解析协议

### 2.1 用户可输入的地址格式
Mirro 客户端（`市场管理` / `添加市场地址`）应接受以下任意写法：
- GitHub HTTPS：`https://github.com/<owner>/<repo>`、`https://github.com/<owner>/<repo>.git`、`https://github.com/<owner>/<repo>/tree/<ref>`
- GitHub 简写：`github:<owner>/<repo>`、`github:<owner>/<repo>#<ref>`
- GitLab.com / 企业自建 GitLab：`https://<gitlab-host>/<group>/<subgroup>/<repo>`、`https://<gitlab-host>/<group>/<repo>/-/tree/<ref>`
- 通用 SSH / Git URL：`git@github.com:<owner>/<repo>.git`、`ssh://git@gitlab.corp.com/<group>/<repo>.git`
- 直链 Manifest URL：`https://.../mirro-marketplace.json`

### 2.2 三级探测策略（自动识别为 Mirro 市场）

```text
输入仓库 URL
  │
  ├─ 1. 归一化解析 → { provider, host, repoPath, ref }
  │
  ├─ 2. 按顺序探测识别文件 `mirro-marketplace.json`（兼容备用 `.mirro/marketplace.json`）：
  │     • GitHub 公开仓（绕过 GitHub API 60/h 限流）：
  │         GET https://raw.githubusercontent.com/<owner>/<repo>/<ref|main|master>/mirro-marketplace.json
  │     • GitLab（含自建企业域名）：
  │         GET https://<host>/<repoPath>/-/raw/<ref|main|master>/mirro-marketplace.json
  │         （如配置了私有 Token，优先走 GitLab API v4:
  │          GET https://<host>/api/v4/projects/<urlencode(repoPath)>/repository/files/mirro-marketplace.json/raw?ref=<ref>
  │          Header: PRIVATE-TOKEN: <token>）
  │     • 私有 SSH / 内网兜底：
  │         本地执行 `git ls-remote <url> HEAD` 解析默认分支 commit，
  │         通过浅克隆 `--depth 1 --filter=blob:none --sparse` 拉取 `mirro-marketplace.json`
  │
  └─ 3. 指纹校验：
        • 必须为合法 JSON 对象
        • `manifest.schema === "mirro.marketplace/v1"`
        • 存在合法的 `id` / `name` 及 4 个数组字段 `sources`、`subplugins`、`declarative`、`tasks`
        → ✅ 识别成功！展示市场信息卡片并允许用户订阅。
```

---

## 3. 清单结构与四种资产分发方式

`mirro-marketplace.json` 完整 JSON Schema 见 [`schemas/marketplace.schema.json`](../schemas/marketplace.schema.json)。

### 3.1 仓库目录布局约定
```text
<marketplace-repo>/
├── mirro-marketplace.json          # 根识别与总索引文件
├── AGENTS.md                       # 面向 AI Agent 的贡献提示词
├── schemas/                        # JSON Schema
├── sdk/                            # 公开插件类型声明（mirro-sdk.d.ts）
├── scripts/                        # validate.mjs / build-index.mjs
├── sources/<source-id>/            # 一级数据源插件（DSH Bundle）
├── subplugins/<host>/<provider>/   # 二级数据源子插件（如 agent_session）
├── declarative/<host>/<id>.json    # 免代码声明式适配器
└── tasks/<task-id>.md              # AI 数据分析规则包（4 层 Markdown）
```

### 3.2 `delivery` 分发契约（如何落盘安装到 Mirro）

#### A. 一级数据源 (`sources[]`) 与二级子插件 (`subplugins[]`)
由 Mirro 隔离宿主通过 `@deepseek-ai/dsh-plugin-manager` 的 `installBundle(spec)` 安装：

| `delivery.type` | 清单写法 | 客户端解析后的 DSH `installSpec` | 适用场景 |
|---|---|---|---|
| `git-path`（推荐） | `{ "type": "git-path", "path": "sources/rss-feed" }` | `<repoUrl>.git#<resolvedCommitSha>&path:sources/rss-feed` | 市场仓内直接托管（纯 TS/ESM 插件） |
| `git` | `{ "type": "git", "url": "https://github.com/a/b.git", "ref": "<sha-or-tag>", "path"?: "..." }` | `<url>#<ref>[&path:<path>]` | 独立 Git 仓维护的第三方插件 |
| `npm` | `{ "type": "npm", "package": "@scope/mirro-source-foo", "range": "^1.0.0" }` | `@scope/mirro-source-foo@^1.0.0` | 已发布到 npm / 私服的插件 |
| `tarball` | `{ "type": "tarball", "url": "https://.../plugin.tgz", "sha256": "..." }` | 先校验 `sha256` 再传 tarball URL / 本地路径 | 含预编译原生二进制（如 Rust/Go helper）的插件 |

> **关键设计**：DSH 底层 `@deepseek-ai/dsh-plugin-manager` 的 `pinnedGitOrigin()` 原生支持 `#<40位SHA-1>&path:<subdir>` 格式，且对 GitHub / GitLab.com 自动支持 HTTPS/SSH 回退。市场订阅客户端在刷新索引时应记录当前仓库的 `resolvedCommitSha`，安装 `git-path` 插件时自动拼接该 Commit SHA，实现**可重现安装 + 一键检测更新**！
>
> **二级子插件联动**：安装 `subplugins[]` 条目时，Mirro 客户端检查 `hostSource`（如 `agent_session`）是否已安装；若未安装，自动先安装父容器再安装子插件。

#### B. 免代码声明式适配器 (`declarative[]`)
| `delivery.type` | 安装流程 |
|---|---|
| `file` | 由市场仓库同源 raw URL 拉取 `delivery.path` → 校验 `sha256`（若提供）→ 调用 `agent_session` 的 `saveDeclarativeProvider` RPC → 经 `normalizeDeclarativeSpec` 校验后立即生效 |
| `url` | 直接拉取 HTTPS JSON → 校验 `sha256` → 同上 |

#### C. AI 数据分析规则包 (`tasks[]`)
| `delivery.type` | 安装流程 |
|---|---|
| `file` | 由市场仓库同源 raw URL 拉取 `delivery.path`（`.md` 原文）→ 校验 `sha256` → 调用 `POST /mirro/api/tasks/parse-md`（触发零 Bash 物理红线校验）→ 通过后调用 `POST /mirro/api/tasks/install-md` 落盘到 `<DSH_HOME>/tasks/<id>.md` 并镜像到 `kv("tasks.markdown")` 随 Sync v2 多端同步 |
| `url` | 拉取指定 HTTPS `.md` → 校验 `sha256` → 同上 |

---

## 4. 客户端多市场聚合与命名冲突规则

Mirro 客户端建议在 `kv("market.registries")` 中维护用户的市场订阅列表：

```json
[
  {
    "id": "huixionghexiyi.mirro-official",
    "url": "https://github.com/huixionghexiyi/mirro-marketplace",
    "ref": "main",
    "enabled": true,
    "authSecretKey": null,
    "lastFetchedAt": "2026-12-26T12:00:00Z",
    "lastCommitSha": "..."
  }
]
```

- **信任分层**：
  1. `official`（内置随包官方插件 + 官方默认市场）
  2. `verified`（团队/认证市场）
  3. `community`（第三方社区市场）
  4. `private`（用户自建私有 GitHub / 内网 GitLab 市场，鉴权 Token 仅存隔离 `credentials`，绝不写入 `memory.db`）
- **合并与去重**：
  - 多个市场存在相同 `pkg` 或 `task.id` 时，默认按订阅优先级展示来源徽章（如 `官方市场` / `团队内网`），允许用户在详情卡片看到完整来源仓库、Commit SHA、所需权限与工具清单。
  - **更新检测**：对比已安装插件的 `version` / `pinnedGitOrigin` Commit SHA 与市场最新 `mirro-marketplace.json`，发现变更即在 UI 提示「可更新」。

---

## 5. 安全与信任边界

1. **分析规则（`.md`）天然沙盒化**：纯声明式 Markdown，进入 Mirro 前必经 `parseTaskMarkdown()` 物理红线校验，无法获得 `bash`、`write_file` 等任意代码执行权限，安全等级最高。
2. **声明式适配器（`.json`）只读本地日志**：仅按 JSON 路径规则读取指定目录，经过 `source-agent-session` 统一的 7 类正则脱敏与防自引用拦截管道，零任意代码执行。
3. **数据源插件（JS/TS Bundle）需明示授权**：属于在隔离 DSH 进程中运行的 Node.js 代码，客户端安装非内置插件前应向用户明确展示：
   - 来源市场与仓库 URL / Commit SHA
   - 声明的 `capabilities`（是否读取本机文件/监听网络/需要外部 CLI）
   - 需要的敏感凭据字段（`configSchema` 中的 `type: "secret"`）
   - 市场 CI 校验要求插件**无任何 `postinstall`/`prepare` 安装期脚本**，避免 `pnpm add` 阶段静默执行任意代码。
