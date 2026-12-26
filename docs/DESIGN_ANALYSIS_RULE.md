# 数据分析规则设计指南（AI Analysis Rule Design Guide）

本文档说明如何为 Mirro 的「✨ 数据分析」市场设计高质量、安全、低噪、高可用的 `.md` 规则包（AI Task Pack）。

---

## 1. Mirro 分析规则的工作原理

Mirro 的每一条数据分析规则都是一个**零代码的单文件 Markdown（`tasks/<id>.md`）**，由两大部分组成：
1. **YAML Frontmatter**：声明规则元数据、目标去向、工具最小权限集合、推理强度（`effort`）与默认调度策略。
2. **四层提示词架构（Four-Layer Prompt）**：
   - `## sys` — 角色定位与输入上下文锚点（锁定层，绑定日期与输入变量）
   - `## pref` — 注入用户的长期个人偏好规则（`{{preference_rules}}`）
   - `## rules` — 核心判断标准、归类逻辑、降噪与反幻觉约束（**用户最常自定义微调的一层**）
   - `## proto` — 工具调用输出协议与简明中文收尾汇报格式（锁定层）

运行时，隔离 DSH 引擎会按 `tools` 白名单动态装配安全的 `mirro_*` 工具，并把 `{{...}}` 变量编译为实时上下文检索指令交给模型执行。

---

## 2. YAML Frontmatter 字段完整参考

```yaml
---
id: code-review-digest               # 必填：[a-z0-9-]+，不可为 triage / daily / reflect
pkg: "@mirro-community/task-code-review-digest" # 必填：唯一包名标识
name: 代码评审与架构共识摘要          # 必填：展示在界面上的简洁中文/英文名称
icon: 🔍                             # 必填：单个 Emoji 图标
version: 0.1.0                       # 必填：SemVer 版本号
category: 工程研效                    # 必填：如 复盘沉淀 / 会议办公 / 工程研效 / 信息简报 / 个人成长
author: Mirro Community              # 必填：作者名
origin: community                    # official | community | local
dest: triage                         # 必填：产物主去向 triage(收件箱) | daily(每日总结) | vault(知识库)
description: 汇聚群聊与本地 Agent 会话里的 PR 讨论，提炼阻塞缺陷、设计共识与待跟进改动。
effort: medium                       # low | medium | high（推理力度）
persona: 严谨务实的高级架构师，只保留可验证的缺陷与共识，拒绝空泛点评。
tools:                               # 必填：仅允许白名单工具组或 mirro_* 工具（最小权限原则！）
  - search_events
  - read_card_index
  - propose_todo
schedule_mode: timed                 # manual | timed | event
schedule_time: "19:30"               # schedule_mode=timed 时生效（HH:MM）
weekdays: [1, 2, 3, 4, 5]            # 1=周一 ... 7=周日
pull_before_run: true                # 定时运行前是否先拉取数据源
catch_up_next_day: true              # 错过当天是否次日补跑
# schedule_mode=event 时生效：
# schedule_threshold: 8              # 累计达到 N 条新事件触发
# daily_cap: 4                       # 每日最多自动触发次数
# active_start: "09:00"
# active_end: "20:00"
---
```

---

## 3. 物理安全红线（不可绕过）

Mirro 的 `parseTaskMarkdown()` 与本仓库 `scripts/validate.mjs` 对以下红线执行**硬拒绝**：

1. **禁止高危工具**：`tools` 中出现以下任意一项即直接拒绝安装与合入：
   `bash`, `shell`, `exec`, `pwsh`, `write_file`, `edit_file`, `apply_patch`, `run_code`, `fs_write`, `delete_file`。
2. **禁止直改知识卡片文件**：提示词严禁要求模型直接编辑 `~/mirro-memory/cards/*.md`。所有知识沉淀必须走 `mirro_todo_add(kind="curation", proposed_md="...")` 交给人一键批准后再落盘并 Git Commit。
3. **最小权限原则**：
   - 仅生成日报/周报/简报（`dest: daily`）→ 只需 `search_events` + `read_card_index` + `draft_daily_review`（可按需加 `read_pull_stats`），**不要**多申请 `propose_todo` 或 `self_optimize`。
   - 需要产出待办、知识提案、待拍板事项（`dest: triage`）→ 使用 `search_events` + `read_card_index` + `propose_todo`。
   - 仅当规则明确需要复盘执行日志并自优化其他规则时，才使用 `self_optimize`。

---

## 4. `dest` 与工具映射关系

| 目标去向 (`dest`) | 应搭配的写入工具组 | 产出在 Mirro 中的落点 |
|---|---|---|
| `triage` | `propose_todo` | `personal` → 待办事项；`curation` / `decision` / `self_evolve` → 收件箱待裁决；噪音 → 静默审计日志 |
| `daily` | `draft_daily_review` | 落盘为结构化总结版本（`journals/YYYY-MM-DD.md`）展示在每日总结视图 |
| `vault` | `propose_todo`（`kind="curation"`） | 生成带 `#标签` 与 `evolve_mode` 的知识演进提案，经用户确认后进入知识库 |

---

## 5. 提示词工程最佳实践（如何写出高信噪比规则）

1. **始终保留两个核心占位符**：
   - 在 `## sys` 中引用 `{{date}}`、`{{events}}`（或按需限定 `{{events.<sourceId>}}`）与 `{{knowledge_cards}}`；
   - 在 `## pref` 中引用 `{{preference_rules}}`，确保尊重用户的全局偏好。
2. **明确写出「不该做什么」（降噪边界）**：
   - Mirro 的核心价值是**降低决策成本**，每条面向 `triage` 的规则都应明确指出哪些低价值信息应直接静默忽略（`mirro_silent_log`），避免给用户制造待办噪音。
3. **强制反幻觉与可溯源**：
   - 明确要求：「只基于真实检索到的记录，绝不编造未出现的单号、commit hash、文件路径、责任人或截止时间；每条提案尽量附带 `source_event_ids` 便于点击溯源。」
4. **避免重复造轮子（去重与演进）**：
   - 面向 `triage` 的规则应引导模型先用 `mirro_todos_list` 与 `mirro_cards_list` 对照已有条目：
     - 同主题待办用 `mirro_todo_merge` 追加进展，而不是新建重复待办；
     - 同主题知识卡用 `target_card_id` + `evolve_mode: "update"` 增量修订。
5. **用大白话写 `## rules`，把技术工具细节留在 `## proto`**：
   - Mirro Studio 中用户会直接阅读和编辑 `## rules` 段落。因此 `## rules` 应当像写给人类助理的工作准则一样简洁自然（3–6 条编号要点），不要堆砌 JSON Schema 或内部函数名。
6. **合理控制 Token 预算**：
   - 简报、高频抽取用 `effort: low` 或 `medium`；周报、架构复盘、根因分析用 `effort: high`。
   - 在 `## proto` 中约定简洁的中文收尾汇报（1–3 句），方便在顶部灵动岛胶囊中一眼读懂结论。

---

## 6. 在 `mirro-marketplace.json` 中登记规则

在根目录 `mirro-marketplace.json` 的 `tasks` 数组中加入对应条目：

```json
{
  "id": "code-review-digest",
  "pkg": "@mirro-community/task-code-review-digest",
  "version": "0.1.0",
  "name": "代码评审与架构共识摘要",
  "icon": "🔍",
  "description": "汇聚群聊与本地 Agent 会话里的 PR 讨论，提炼阻塞缺陷、设计共识与待跟进改动。",
  "category": "工程研效",
  "dest": "triage",
  "effort": "medium",
  "scheduleMode": "timed",
  "tools": ["search_events", "read_card_index", "propose_todo"],
  "recommendedSources": ["agent_session", "dingtalk"],
  "author": "Mirro Community",
  "tags": ["code-review", "engineering", "pr"],
  "delivery": {
    "type": "file",
    "path": "tasks/code-review-digest.md"
  }
}
```

最后运行 `npm run build-index && npm run check`，`build-index` 会自动为 `delivery` 填充 `sha256` 校验和，`validate.mjs` 会校验全部 Frontmatter、段落与安全红线。
