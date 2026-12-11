# 数据与备份

core 的数据全部在 `ANTUMI_HOME` 下，默认是 `~/.workbench`。本文说明每份数据归谁管、是否持久，以及升级或故障时怎么恢复。

## 持久数据

| 路径 | 格式 | 归属 / 内容 | 备份 |
| --- | --- | --- | --- |
| `antumi.db` | SQLite | core：任务、会话、PR、来源、工作流、书签、浏览器历史、终端、用量等 | **每次启动前自动备份，保留最近 5 份** |
| `chat-settings.json` | JSON | core：聊天、Agent、权限、外观等设置 | 原子写入；导出/导入待补 |
| `sources.json` | JSON | core：事项来源实例和设置，不含密钥 | 原子写入；导出/导入待补 |
| `credentials.json` | JSON，0600 | core：事项来源、MCP、服务商等密钥 | **敏感**，不进入诊断包；导出/导入待补 |
| `mcp-servers.json` | JSON | core：MCP 服务器配置；密钥在 `credentials.json` | 原子写入；导出/导入待补 |
| `model-providers.json` | JSON | core：模型服务商配置；密钥在 `credentials.json` | 原子写入；导出/导入待补 |
| `agent-accounts.json` | JSON，0600 | core：Agent 账号索引 | **敏感**，导出/导入待补 |
| `agent-accounts/` | 目录 | core：各账号独立的 Agent 配置目录 | 由账号功能管理 |
| `project-trust.json` | JSON | core：用户允许过的项目设置/检查命令哈希 | 原子写入；导出/导入待补 |
| `awake.json` | JSON | core：保持唤醒设置 | 原子写入 |
| `worktree-roots.json` | JSON | core：用过的 worktree 根目录 | 原子写入 |
| `sessions/` | JSONL，0600 | core：会话聊天日志；wire 日志也在其中 | 聊天日志持久；wire 日志按阶段 50MB、保留 7 天；不自动备份 |
| `attachments/` | 文件 | core：按内容哈希保存的图片和附件 | 持久且可能很大；不自动备份 |
| `skills/` | 目录 | core：安装的技能仓库、锁文件和构建产物 | 可从仓库重建；不自动备份 |
| `plugins/`、`pets/`、`danmaku/`、`workbuddy-plugins/` | 目录 | core：插件、宠物、弹幕语料、WorkBuddy 插件 | 可重新安装/下载；不自动备份 |

`worktrees/` 下是任务和会话的 Git worktree。它可能保存着 Agent 唯一的工作副本，不属于普通数据目录，不能当成缓存删除；清理规则见 `AGENTS.md` 的 Safety 一节。

## schema 版本

`antumi.db` 只有一个 schema 版本：`PRAGMA user_version`，由 `TaskStore` 的 append-only 迁移推进。其他 store 共用这个文件，不各自维护版本；它们依赖 TaskStore 先建表和迁移。少数较早的列由 `ConversationStore` 在打开时按 `pragma_table_info` 幂等补齐，属于兼容旧库的兜底，不是第二套版本号。

## 启动备份

core 在打开 `antumi.db` 之前：

1. 用 `PRAGMA quick_check` 检查完整性；
2. 通过后执行 `VACUUM INTO`，把一致性快照写到 `backups/antumi-<时间>-<随机后缀>.db`；
3. 只保留最近 5 份，其他文件不动；
4. 检查失败时**不覆盖、不重建**，打印数据库路径和备份目录后退出。

备份文件权限为 0600，备份目录为 0700。`VACUUM INTO` 会包含 WAL 中已提交的内容，所以上一次异常退出不会丢掉尾部写入。

只备份 `antumi.db`。`sessions/`、`attachments/` 和 JSON 设置目前不在自动备份范围内；需要完整迁移时，停止 core 后整体复制 `ANTUMI_HOME`。

## 导出与导入

`assay` 命令行可以导出和恢复数据库、设置和会话日志：

```bash
assay export [--out <目录>] [--full]
assay import <目录> --yes [--force]
```

- `export` 默认包含 `antumi.db`、上面列出的 JSON 设置和 `sessions/`；`--full` 再加上 `attachments/` 和 `agent-accounts/`。导出时 Assay 可以继续运行，数据库用 `VACUUM INTO` 取一致性快照。
- 导出目录里的 `manifest.json` 记录格式版本、App/协议版本、数据库 `user_version`，以及每个文件的字节数和 SHA-256。
- 导出目录包含 `credentials.json`、`agent-accounts.json` 等敏感文件，按敏感数据处理；不要上传到公开位置。
- `import` 必须先完全退出 Assay/core。它会先校验清单和校验和，把当前数据库、设置、`sessions/`（以及清单里的其他目录）移到 `backups/pre-import-<时间>/`，再替换。
- 导出由更新的 App 生成时默认拒绝；确认兼容后可加 `--force`。
- 导入后启动 Assay；core 会再跑一次完整性和备份。
- 不在导出里的数据：`skills/`、`plugins/`、`pets/`、`workbuddy-plugins/`、`browser/`。这些可以重新安装或下载；需要完整迁移时停止 core 后复制整个 `ANTUMI_HOME`。
- `backups/pre-import-*` 不会被自动清理，确认导入无误后可以手动删除。

## 恢复

1. 退出 Assay，确认没有 core、daemon 或 Agent 在运行；
2. 把现在的 `antumi.db`、`antumi.db-wal`、`antumi.db-shm` 移到别处；
3. 从 `backups/` 选一份 `antumi-*.db`，复制为 `antumi.db`；
4. 重新启动 Assay，core 会先检查并再备份一次。

不要只覆盖 `antumi.db` 而留下旧的 `-wal` / `-shm`，否则 SQLite 可能把旧日志重放到新文件上。

## 只读的外部数据库

以下几类文件由其他工具维护，core 只读，不备份、不迁移：

- OpenCode：`opencode.db`
- CC Switch：`cc-switch.db`
- Cursor：`store.db`
- ZCode：其会话记录

## 不属于数据的数据

- `diagnostics.log`、`diagnostics/`：诊断日志和导出包，不含业务数据；见 [DIAGNOSTICS.md](DIAGNOSTICS.md)。
- `core.json`：core 的端口和 token，启动时重新生成；不要提交或分享。
- `browser/`：浏览器 host 文件和缓存；浏览器历史在 `antumi.db` 中。
- `jira.json`：旧版 Jira 配置，迁移成功后由迁移逻辑移除；迁移失败时留在原处。
