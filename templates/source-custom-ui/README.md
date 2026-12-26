# Template: Custom iframe UI Source Plugin

仅当 `ui.mode = "schema"` 无法满足交互需求（如需要搜索会话列表、复杂认证步骤）时复制本目录。
样式必须使用 Mirro 宿主注入的 CSS 变量（`--bg`、`--card`、`--ink`、`--accent` 等），且严禁引入不可信第三方远程脚本。
