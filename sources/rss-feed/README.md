# `@mirro-community/source-rss-feed` — RSS / Atom 订阅源采集器

Mirro 市场首发参考数据源插件（纯 ESM、零外部运行时依赖）。

## 功能特点

- 原生解析 **RSS 2.0** 与 **Atom 1.0** XML（自动清洗 CDATA、HTML 实体与多余标签）
- 支持每行一个订阅源，可选「`自定义显示名 | URL`」格式；`#` 开头行自动忽略
- 按订阅源独立维护 `ctx.cursors` 增量游标与 SHA-256 稳定 `external_id` 去重
- 支持私有订阅源的可选 `Bearer Token`（通过 `ctx.secrets` 安全隔离存储）
- 搭配数据分析市场中的 **`web-brief`（技术资讯每日简报）** 规则即可每天自动生成精华简报

## 配置示例

```text
# 技术博客
阮一峰的网络日志 | https://www.ruanyifeng.com/blog/atom.xml
Hacker News | https://hnrss.org/frontpage
```
