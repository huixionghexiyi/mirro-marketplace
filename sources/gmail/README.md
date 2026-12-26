# Gmail 邮箱 (`@mirro-community/source-gmail`)

零外部依赖的 Mirro Gmail 数据源插件（纯 ESM），采用 **Google 应用专用密码 + IMAP 只读直连**——**无需 Google Cloud 控制台、无需下载或粘贴任何 JSON、永不过期**。

## 核心特点

- **3 步 30 秒接入**：输入 Gmail 邮箱 → 一键跳转 Google 生成 16 位应用专用密码 → 粘贴即连，永久有效。
- **自动适配本机代理**：内置纯 Node.js TLS + HTTP CONNECT / SOCKS5 隧道，自动探测 macOS 系统代理（`scutil --proxy`）与环境变量代理。
- **只读不标已读**：全程使用 `EXAMINE` 只读打开全部邮件 + `BODY.PEEK[...]` 拉取，绝不修改未读状态。
- **省空间附件策略**：
  - **正文文本**：保留主题、发件人/收件人、原始 Gmail 网页链接与清洗后正文（支持 UTF-8 / GBK / GB18030 / QP / Base64）。
  - **小尺寸图片（默认 `≤ 2 MB`）**：按 `BODYSTRUCTURE` 预判大小，仅下载小图并通过 `media_paths` 存入 `~/mirro-memory/media/`（SHA-256 去重）。
  - **大图与非图片文件附件（PDF / Word / Excel / ZIP / 音视频等）**：**根本不会从网络下载到本地**，只保留文件名、MIME 类型、大小与原始 Gmail 网页直达链接。
