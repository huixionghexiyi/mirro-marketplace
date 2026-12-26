# `@mirro-community/source-gmail` — Gmail 邮箱采集器

零外部依赖的 Google Gmail REST API v1 增量采集插件，遵循「**保留文本与小图，文件不占本地空间**」原则。

## 核心特性

- **文本完整沉淀**：提取主题、发件人、收件人、抄送、真实时间、纯文本（或清洗后的 HTML 正文）与原始 Gmail 邮件网页链接。
- **小图自动入库，大图跳过**：仅对 `image/*` 且大小不超过阈值（默认 `2 MB`，支持 `0.1–10 MB` 配置）的图片调用 Attachments API 下载，并经 Mirro `media_paths` 按 SHA-256 存入本地媒体库；超过阈值的大图不下载，仅保留名称、体积与原邮件链接。
- **非图片文件附件一律不下载**：PDF / Word / Excel / ZIP 等文件永不拉取到本地，只在正文与 `metadata.file_attachments` 中保留文件名、类型、大小与原始 Gmail 网页链接，需要时可一键前往 Gmail 自行下载。
- **安全与代理友好**：仅申请只读权限 `https://www.googleapis.com/auth/gmail.readonly`；OAuth Token 隔离存于 `ctx.secrets`；内置 HTTP CONNECT 隧道代理支持。

## 快速授权步骤

1. 在 [Google Cloud Console](https://console.cloud.google.com/apis/library/gmail.googleapis.com) 启用 **Gmail API**。
2. 创建 OAuth 2.0 客户端 ID（Web 应用或桌面应用），将插件界面显示的回调地址添加到「已获授权的重定向 URI」。
3. 将 `Client ID` + `Client Secret`（或直接粘贴整段 `credentials.json`）填入插件配置并保存，点击「使用 Google 登录授权」即可。
