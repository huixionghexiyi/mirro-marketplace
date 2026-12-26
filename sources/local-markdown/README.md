# `@mirro-community/source-local-markdown` — 本地 Markdown / Obsidian 笔记采集器

Mirro 市场首发参考数据源插件（纯 ESM、零外部运行时依赖、只读本地文件）。

## 功能特点

- 支持同时采集多个本地 Markdown 文件夹或 Obsidian Vault（自动展开 `~`）
- 内置防自引用保护：自动跳过用户自身的 `~/mirro-memory` 工作区以及 `.git` / `.obsidian` / `.trash` / `node_modules`
- 自动提取 YAML Frontmatter `title` / `tags` 及正文中的 `#标签`
- 采用 `mtime + size` 文件级游标与 **`upsert` 幂等入库**：未改动的笔记零 IO 跳过，修改过的笔记原地更新不产生重复记录
