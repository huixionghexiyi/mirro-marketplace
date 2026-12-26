# Gmail 邮箱 (`@mirro-community/source-gmail`)

零外部依赖的 Mirro Gmail 数据源插件（纯 ESM），默认使用 **应用专用密码（IMAP 只读直连）**——**无需 Google Cloud 控制台、无需下载/粘贴任何 `credentials.json`、永不 7 天过期**，同时保留可选的 Google OAuth 2.0 高级模式。

## 为什么默认采用应用专用密码？

- Google 的 `gmail.readonly` 属于受限权限（Restricted Scope），公开插件无法内置共享 OAuth 密钥，个人自建 GCP 测试应用又会每 7 天强制过期。
- 使用 Google 官方 **16 位应用专用密码 + `imap.gmail.com:993`（TLS）**：
  - 15 秒完成配置，无需建 GCP 项目或上传 JSON；
  - 自动探测本机系统代理（支持 macOS `scutil --proxy` / `HTTPS_PROXY` / HTTP CONNECT / SOCKS5）；
  - 全程以只读 `EXAMINE` + `BODY.PEEK[...]` 拉取，绝不把未读邮件标为已读；
  - 支持 Gmail 原生 `X-GM-RAW` 搜索语法与 `X-GM-THRID` 精确生成原始 Gmail 网页链接。

## 存储与省空间策略

- **正文文本**：保存主题、发件人、收件人、原始 Gmail 网页链接和清洗后的正文（自动解码 UTF-8 / GBK / GB18030 / Quoted-Printable / Base64）。
- **小尺寸图片（默认 `≤ 2 MB`）**：按 `BODYSTRUCTURE` 提前判断大小，仅拉取小图并通过 `media_paths` 存入 `~/mirro-memory/media/`（SHA-256 去重）。
- **大图与非图片文件附件（PDF / Word / Excel / ZIP / 音视频等）**：**根本不会从网络下载到本地**，仅在正文与 `metadata` 中保留文件名、MIME 类型、大小和原始 Gmail 网页链接，需要时点击原链接去 Gmail 下载即可。

## 快速上手（免 JSON）

1. 在 Mirro「数据源 → 发现」安装 **Gmail 邮箱**。
2. 点击「打开 Google 应用专用密码页 ↗」（`https://myaccount.google.com/apppasswords`），输入名称 `Mirro` 生成 16 位应用专用密码。
3. 填入你的 Gmail 邮箱与 16 位应用专用密码，点击 **「保存并连接 Gmail」** 即可开始采集。
