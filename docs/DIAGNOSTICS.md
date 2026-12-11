# 诊断包

设置 → 诊断 → 「导出诊断包」，或命令行：

```bash
assay diagnostics
```

core 会把报告写到 `ANTUMI_HOME/diagnostics/diagnostics-<时间>.json`（权限 0600），桌面端导出后会自动在文件管理器里定位它。

## 报告内容

- App 版本、协议版本、Node、平台、架构
- `antumi.db` 的 `user_version` 和字节数；只写文件名 `antumi.db`，不写绝对路径
- 各 Agent CLI 的可用性、版本、渠道；不含账号、邮箱或安装路径
- core 启动以来的 RPC 调用数、失败数、失败率，以及失败最多的 20 个方法
- 最近 200 条 `warn` / `error`，来自内存 ring buffer
- 滚动日志的文件名

## 不包含

聊天内容、提示词、工具输出、附件、凭据、token、账号、MCP/服务商配置。结构化字段不含绝对路径；日志消息会把 `ANTUMI_HOME` 替换为 `~`，项目路径可能仍出现。日志在进入报告前会脱敏：

- `ANTUMI_HOME` 替换为 `~`
- `token` / `secret` / `password` / `api_key` / `authorization` 的值替换为 `[redacted]`
- `Bearer ...`、`sk-...`、`ghp_...`、`github_pat_...`、`xox...-...` 替换为 `[redacted]`
- 单条消息最多 4000 字符

## 滚动日志

`ANTUMI_HOME/diagnostics.log` 记录 `console.warn`、`console.error` 和未捕获异常；超过 512KB 时轮转到 `diagnostics.log.1`。报告里的 `errors` 来自内存 ring buffer（最近 200 条），不是整个文件。

RPC 统计只在本次 core 运行期间累计，重启后从零开始。Agent CLI 版本在导出时按需读取，可能需要几秒。
