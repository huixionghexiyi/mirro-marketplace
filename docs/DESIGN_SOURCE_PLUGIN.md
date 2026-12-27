# 数据源采集器设计指南（Data Source Collector Design Guide）

本文档面向人类开发者与 AI Agent，说明如何设计并实现一个高质量、零踩坑的 Mirro 数据源采集器。

---

## 1. 架构定位与职责边界

Mirro 数据源插件运行在**隔离的 DSH Host（Node.js ≥ 20 ESM）**中，通过 `ctx.mirro.sources.register(plugin)` 或 `ctx.mirro.agentSessions.register(provider)` 挂载到 Mirro。

数据源插件**只负责一件事**：把外部系统或本机文件里的增量事实，可靠、幂等、脱敏地转换成标准 `IngestEventInput` 写入 Mirro 本地记忆账本（`ctx.ingest(...)`）。

- **不要**在采集器里调用 LLM 做总结/分类（分析属于 `tasks/*.md` 的职责）
- **不要**直接读写 `~/mirro-memory/memory.db` 或 `cards/*.md`（一律通过 `MirroSourceContext` API）
- **不要**在插件代码里硬编码个人账号、Token 或绝对路径

---

## 2. 一级数据源插件（`sources/<id>/`）设计规范

### 2.1 目录结构
```text
sources/<id>/
├── package.json        # DSH bundle + mirro 元数据（零内部依赖、零 install 脚本）
├── cordis.patch.yml    # 向 Cordis 注册本插件包名
├── lib/
│   └── index.js        # 预构建的纯 ESM 入口（导出 name / inject / apply）
├── ui/                 # 仅当 ui.mode === "custom" 时需要
│   └── index.html
└── README.md           # 使用说明、配置项与排障
```

### 2.2 入口导出契约（`lib/index.js`）
```js
/** @typedef {import('../../sdk/mirro-sdk.d.ts').MirroCordisContext} MirroCordisContext */
/** @typedef {import('../../sdk/mirro-sdk.d.ts').MirroSourcePlugin} MirroSourcePlugin */

export const name = 'mirro-source-example'
export const inject = ['mirro']

/** @returns {MirroSourcePlugin} */
export function createExamplePlugin() {
  return {
    id: 'example',                    // 全局唯一 snake_case ID，与 package.json#mirro.sourceId 一致
    pkg: '@mirro-community/source-example',
    version: '0.1.0',
    title: '示例数据源',
    description: '简明说明采集什么内容。',
    badge: '示',                       // 1-2 个字符，用于左侧导航与卡片图标
    accentColor: '#007AFF',           // 6 位 Hex 品牌色
    category: 'feed',                 // im | agent | mail | feed | docs | dev | custom
    defaultTag: '#示例',
    capabilities: ['pull', 'time_range'],
    ui: { mode: 'schema' },           // 首选 schema 自动表单；复杂交互才用 custom
    configSchema: [ /* ... */ ],
    actions: [ /* ... */ ],
    async status(ctx, opts) { /* 返回 ConnectorStatus */ },
    async pull(ctx, params, signalOrHooks) { /* 增量拉取并调用 ctx.ingest */ },
    async invokeAction(ctx, actionId, payload) { /* 快捷按钮，如测试连接/重置游标 */ },
  }
}

/** @param {MirroCordisContext} ctx */
export function apply(ctx) {
  ctx.effect(() => ctx.mirro.sources.register(createExamplePlugin()), name)
}
```

### 2.3 `IngestEventInput` 事件建模最佳实践

| 字段 | 要求与建议 |
|---|---|
| `external_id` | **强烈必填**！全局稳定的幂等键（如 `rss:<sha256(feedUrl+guid)>`、`md:<relPath>#<mtime>`、`gh:notif:<id>`）。Mirro 用它做去重与 `upsert` 更新。 |
| `source_channel` | 人类可读的会话/订阅源/项目/目录名（展示在信号流左侧树中，如 `Hacker News`、`工作笔记/架构`）。 |
| `canonical_channel` | 稳定的内部通道标识（如 Feed URL、群 ID、目录相对路径），即使展示名改名也能溯源。 |
| `sender` | 发送者 / 作者 / 文件修改者名称。 |
| `content_text` | 清洗后的纯文本或简洁 Markdown 正文。单条建议控制在 **4,000–8,000 字符以内**，剥离无意义 HTML 标签、base64 内联图与导航噪音。 |
| `occurred_at` | 事件真实发生时间，RFC3339 / ISO-8601 格式（如 `new Date(ts).toISOString()`）。切忌全部填成当前拉取时间！ |
| `content_kind` | 语义分类：`message`（聊天）/ `document`（文档/文章/笔记）/ `email`（邮件）/ `issue`（工单/PR）/ `event`（日程/日志）。 |
| `tags` | 1–3 个简洁 `#标签`（如 `['#订阅', '#技术']`）。 |
| `metadata` | `JSON.stringify({ url, title, ... })`，用于前端溯源跳转或通用富卡片协议（见下文 2.3.1）。 |

### 2.3.1 平台级通用富卡片与联系人头像协议（零改 Rust / 零改前端）

Mirro 已把富媒体卡片渲染与联系人头像管理抽象为**平台级通用能力**，任何数据源插件（飞书、Slack、X/Twitter、Readwise、Notion 等）只需按标准协议写入事件或调用 `ctx.avatars`，即可自动获得原生视觉体验，无需修改 Mirro 本体代码：

1. **通用联系人头像中心（`ctx.avatars`）**：
   - 调用 `await ctx.avatars.set({ senderId, displayName, localPath | base64, filename?, mimeType? })` 即可将联系人头像去重存入 Mirro 本地媒体库；
   - 约定：`senderId: "__self__"` 用于注册用户本人头像，自动展示在「信号流」我方消息、「知识库 → 👤 人物」置顶自我画像与「🕸 关系图谱」中心「我」节点；
   - 其他联系人头像自动按 `(source_type, sender_id)` 或 `display_name` 渲染在「信号流」头像与「👤 人物」档案/图谱中。
2. **通用富事件渲染协议（`EventRecord.metadata` JSON）**：
   - **多级合并转发卡片**（`rich_kind: "forward"`）：`{ rich_kind: "forward", title, count, truncated?, items: [{ sender, time?, kind?, text, url?, children? }] }` → 自动渲染可折叠多级对话树。
   - **社交动态 / 朋友圈卡片**（`rich_kind: "post"`）：`{ rich_kind: "post", body, location?, link?: { title, description?, url? }, likes?: string[], comments?: [{ author, reply_to?, text, time? }] }` + `media_paths` → 自动渲染多图九宫格、位置、链接与点赞/评论区。
   - **收藏 / 书签 / 摘录卡片**（`rich_kind: "bookmark"`）：`{ rich_kind: "bookmark", bookmark_type, title, source_name?, url?, excerpt?, article_fetched?: boolean, items?: ForwardItem[] }` → 自动渲染分类徽章、全文折叠区与外链跳转。
   - **语音消息原生转文字**：`{ duration_ms?, transcript: "转写文本" }` → 自动在音频播放器下方展示转写内容。
   - **通用文件附件卡片**（`attachments[]`）：`{ attachments: [{ name, size, mime?, media_hash?, status: "saved" | "skipped_size" | "not_downloaded" | "remote_only", max_mb?, hint?, remote_url?, download_action?: { source, method, params } }] }` → 自动在信号流中渲染文件图标、大小与状态，已入库文件一键「打开 / 下载到下载目录 / 访达显示」，未下载大文件若声明 `download_action` 自动呈现「↓ 按需下载到本地」按钮（点击直接触发插件 RPC 并经 `ctx.appendEventMedia(eventId, [path], nextMetadata)` 原地回填）。

### 2.4 `append` vs `upsert` 模式
- **不可变消息流**（群聊、邮件、RSS 条目、Agent 对话）：使用默认 `ctx.ingest(batch)`（`mode: 'append'`），已有 `external_id` 自动跳过。
- **可变文档/工单**（本地 Markdown 笔记、Issue、日程）：使用 `ctx.ingest(batch, { mode: 'upsert' })`，当内容变化时按相同 `external_id` 原地更新正文与时间，不产生重复条目。

### 2.5 增量游标、时间窗与取消信号
```js
const isHooks = Boolean(signalOrHooks && typeof signalOrHooks === 'object' && 'onProgress' in signalOrHooks)
const signal = isHooks ? signalOrHooks.signal : signalOrHooks
const onProgress = isHooks ? signalOrHooks.onProgress : () => {}

// 1. 读取上次游标
const prevCursor = await ctx.cursors.get('feed:main')
// 2. 响应用户取消
if (signal?.aborted) { report.cancelled = true; break }
// 3. 实时汇报进度（推送给前端灵动岛 SSE）
onProgress({ conversation: channelName, message: `正在同步 ${channelName}…`, inserted: report.inserted, skipped: report.skipped })
// 4. 批次入库成功后再推进游标（绝不在入库前提前写游标！）
await ctx.cursors.set('feed:main', nextCursor)
```

### 2.6 凭据隔离（`ctx.secrets`）
- 在 `configSchema` 中声明 `{ key: 'api_token', label: 'API Token', type: 'secret', required: true }`。
- Mirro 宿主会自动将其加密/隔离保存到 `MIRRO_SRC_<SOURCE_ID>_<KEY>`（绝不写入 `memory.db`，界面上也绝不回显明文）。
- 插件内通过 `await ctx.secrets.get('api_token')` 读取、`await ctx.secrets.has('api_token')` 检查是否已配置。

### 2.7 双模 UI 选择：`schema` vs `custom`

#### 模式一：`schema`（推荐，零前端代码）
适合 90% 的采集器！只需在插件对象上声明 `configSchema` 与 `actions`：
- 支持的字段类型：`string`、`textarea`、`secret`、`boolean`、`select`（含 `options`）、`number`。
- 支持的按钮样式：`default`、`primary`、`danger`，点击后自动触发 `invokeAction(ctx, actionId, values)`。

#### 模式二：`custom`（沙盒 `<iframe>` + `MirroPluginUI` SDK）
仅在需要搜索会话列表、实时向导、复杂 OAuth 交互时使用：
1. 在 `package.json` 的 `mirro.ui` 声明 `{ "mode": "custom", "entry": "./ui/index.html" }`，并在插件对象声明 `ui: { mode: 'custom', uiDir, entry: 'index.html' }`。
2. HTML 中引入宿主自动提供的桥接脚本：
   ```html
   <script src="/mirro/plugin-ui-sdk.js"></script>
   <script>
     const bridge = window.MirroPluginUI.createClient();
     // 可用方法：bridge.getStatus(force), bridge.getConfig(), bridge.saveConfig(patch),
     // bridge.saveConversations(list), bridge.setSecret(key, val), bridge.pull(opts),
     // bridge.call('myRpcMethod', params), bridge.toast('提示'), bridge.onEvent(type, cb)
   </script>
   ```
3. 颜色必须使用 Mirro 宿主自动注入的 CSS 变量以完美适配浅色/深色主题：
   `--bg`, `--card`, `--card-hover`, `--sidebar`, `--surface`, `--line`, `--line-light`, `--ink`, `--ink-sec`, `--ink-ter`, `--accent`, `--accent-ink`, `--ok-ink`, `--warn-ink`, `--err-ink`。

---

## 3. 二级数据源子插件（`subplugins/agent_session/<providerId>/`）

如果你要适配一个**本地 AI 编码 Agent**（且它不能用免代码 JSONL/JSON 声明式解决），请注册为 `agent_session` 的二级子插件：
- `package.json` 中设置：
  ```json
  "mirro": {
    "pluginKind": "source-subplugin",
    "hostSource": "agent_session",
    "providerId": "your_agent",
    "title": "Your Agent",
    "badge": "YA",
    "accentColor": "#5856D6",
    "category": "agent",
    "probePaths": ["~/.your-agent/sessions"],
    "ui": { "mode": "schema" }
  }
  ```
- 入口在 `apply(ctx)` 中注册 `ctx.mirro.agentSessions.register(provider)`。
- **最简接口**：只需实现 `defaultDirs()`、`detect()` 与 `readIncremental(cursor, signal)` 返回 `{ turns: NormalizedAgentTurn[], nextCursor }`！父容器 `@mirro/source-agent-session` 会**自动托管**防自引用拦截（排除 `mirro-memory` / `DSH_HOME`）、7 类密钥正则脱敏、事件格式化与游标持久化！

---

## 4. 免代码声明式适配器（`declarative/agent_session/<id>.json`）

如果目标 Coding Agent 把对话存为本地 `.jsonl` 或 `.json` 文件，**一行代码都不用写**！只需提交一个 JSON 文件（Schema 见 [`schemas/declarative-provider.schema.json`](../schemas/declarative-provider.schema.json)）：

```json
{
  "$schema": "../../schemas/declarative-provider.schema.json",
  "id": "continue_dev",
  "title": "Continue.dev",
  "description": "增量采集 Continue.dev 本地 JSON 会话（~/.continue/sessions/*.json）。",
  "badge": "CN",
  "accentColor": "#0A84FF",
  "format": "json",
  "root_dir": "~/.continue/sessions",
  "file_pattern": "*.json",
  "messages_path": "history",
  "role_path": "message.role",
  "content_path": "message.content",
  "project_path": "workspaceDirectory",
  "session_id_path": "sessionId",
  "user_roles": ["user"],
  "assistant_roles": ["assistant"]
}
```

字段路径支持 `$.a.b[0].c` 点号与数组下标语法；`content_path` 自动兼容纯字符串、文本块数组（`[{ text }]` / `[{ content }]`）及嵌套对象。

---

## 5. 发布前自检清单

1. 未配置参数时，`status()` 必须返回 `readiness: { state: 'not_configured', message: '...' }`，不能抛未捕获异常。
2. 网络请求必须设 `AbortSignal.timeout(...)`（建议 10–20s）并与用户取消 `signal` 联动（`AbortSignal.any`）。
3. 零 `@mirro/dsh-core` / `@mirro/sdk` 依赖、零 `prepare`/`postinstall` 脚本、零硬编码密钥。
4. 在 `mirro-marketplace.json` 登记条目并通过 `npm run check`。
