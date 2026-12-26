# Template: `agent_session` Sub-Plugin

如果目标编码 Agent 使用标准 JSONL/JSON 存储会话，请优先使用零代码的 [`templates/declarative-agent/`](../declarative-agent/)。
仅当需要解析 SQLite、Protobuf 或自定义格式时，复制本目录至 `subplugins/agent_session/<providerId>/`。
