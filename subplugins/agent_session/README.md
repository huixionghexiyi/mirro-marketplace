# `agent_session` 二级编码 Agent 子插件目录

本目录存放挂接在 `@mirro/source-agent-session` 薄 Hub 容器下的代码型二级子插件。

- 若目标编码 Agent 的本地会话为标准 JSON / JSONL 文件，请优先以零代码声明式配置提交至 [`declarative/agent_session/`](../../declarative/agent_session/)。
- 若需要读取 SQLite / Protobuf / 自定义二进制或提供定制配置 UI，请复制 [`templates/subplugin-agent/`](../../templates/subplugin-agent/) 至 `subplugins/agent_session/<providerId>/`，并在根目录 `mirro-marketplace.json` 的 `subplugins` 数组中登记。
- 详细开发规范见 [`AGENTS.md`](../../AGENTS.md) 与 [`docs/DESIGN_SOURCE_PLUGIN.md`](../../docs/DESIGN_SOURCE_PLUGIN.md)。
