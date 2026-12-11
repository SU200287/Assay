# 旧壳 / 新壳 parity

新壳 `packages/desktop/src/renderer-next` 是本版本唯一构建和运行的界面。旧壳 `packages/desktop/src/renderer` 的源码保留一个版本周期，但不再构建、不再提供 `--legacy-shell`。

这张表是发布前的 cutover 清单。标为「部分」的入口需要在发布前人工点一遍，确认不依赖旧壳的独立窗口或页面。

| 功能 | 新壳 | 处理 |
| --- | --- | --- |
| 主聊天、输入框、附图、队列、发送方式、会话查找 | 有 | 逐项验收 |
| 任务看板、依赖、任务链、验收、检查、质量基线 | 有 | 逐项验收 |
| PR、评审导览、工作树、编排、工作流、TFS、端口 | 有 | 逐项验收 |
| 设置、诊断包、用量、账号、服务商、MCP、技能、插件、例程、定时 | 有 | 逐项验收 |
| 群聊、团队、委派 | 部分 | 任务和会话入口已有；完整的团队/群聊管理页逐项验收 |
| 宠物 | 部分 | 侧栏和命令面板保留入口；桌面宠物窗口不再提供 |
| 弹幕 | 无 | 随旧壳下线 |
| 微信远程 | 无 | 随旧壳下线 |
| 请求浮窗（`request-popup`） | 无 | 用输入框上方的请求 Dock 和通知替代 |
| 独立面板窗口（`panel-window`） | 无 | 用右栏聚焦模式替代 |
| 宠物 playground、旧外观页 | 无 | 旧壳源码保留一个版本，不构建 |

## Cutover 验收

```bash
pnpm --filter @antumi/desktop run typecheck   # 只检查新壳
pnpm --filter @antumi/desktop run build       # 只产出 out/renderer-next
test -f packages/desktop/out/renderer-next/index.html
test ! -e packages/desktop/out/renderer/index.html
grep -rn "legacyShell\|--legacy-shell\|WORKBENCH_SHELL" packages/desktop/src/main   # 应为空
```

- `electron-builder.yml` 排除 `out/renderer/**`，即使本地残留旧构建也不会打进安装包。
- 旧壳的 `typecheck:legacy` 仍可手动跑，覆盖保留源码的一个版本周期。
- 下一个版本把 `src/renderer` 移到 `attic/`，并删除 `tsconfig.web.json`。

## 发布说明

旧壳下线后不再提供：弹幕、微信远程、桌面宠物窗口、请求浮窗、独立面板窗口、宠物 playground 和旧外观页。其余入口以新壳为准。
