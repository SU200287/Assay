# M1 首屏拆包基线（2026-12-06）

范围：renderer 入口拆包与按需加载。未重新打安装包，也未测冷启动/内存。

## 结果

| 指标 | 拆包前 | 拆包后 | 变化 |
| --- | ---: | ---: | ---: |
| renderer 入口 JS | 9.3 MB | 3.32 MB | -64% |
| renderer 产物总量 | 30 MB | 31 MB | +1 MB（多出按需 chunk） |
| main 进程 bundle | 973 KB | 973 KB | 未变 |
| preload bundle | 13.7 KB | 13.7 KB | 未变 |

入口文件：`packages/desktop/out/renderer/assets/index-*.js`（`index.html` 的 module script）。

## 已做的改动

1. `App.tsx`：设置页、总览、任务看板/详情/聊天、会话视图/分屏/草稿、右栏 Dock、插件页、讨论、搜索面板、工作树、例程、引导、发布说明、任务弹窗、宠物/弹幕都改为 `React.lazy`，并加 `Suspense`。
2. `main.tsx`：设置预览、宠物 playground、请求弹窗、面板窗口、桌宠窗口、联系作者对话框改为懒加载；窗口专属钩子改为进入对应 hash 时动态导入。
3. `file-icons.ts` / `FileTypeIcon.tsx`：`material-icon-theme` 的 JSON 清单从静态导入改为首次画文件图标时动态导入；加载前显示通用文档图标。移除了入口约 6 MB 的图标关联数据。
4. `folder-changes.ts`：把 `useFolderChanges` / `useFocusCount` / `fetchFolderChanges` 从 Inspector/ConversationInspector 抽到轻量模块，`StatusBar` 直接引用，避免状态栏把整个检查器、Diff 和来源面板拉进入口。
5. `SourceUpdatesPanel.tsx`：`MarkdownEditor` 改为懒加载，切断 `ConversationList → SourceUpdatesPanel → CodeMirror` 的静态链。
6. `agent-profile-editor.ts`：把 `useProfileEditor`、`openAgentProfile`、`editAgentProfile` 从 AgentProfiles.tsx 抽出；菜单/引用/搜索面板不再为了打开编辑器而拉入整个 AgentProfiles/Squads 页面。
7. `StatusBar.tsx`：更新按钮改为懒加载，`UpdatesButton → ChatMarkdown → lowlight/highlight.js` 不再进入入口。
8. `styles.css` / `preferences.ts`：聊天正文默认字号从 15px 改为 16px，仍在 1.7 行高和 800px 阅读列宽内。
9. `electron-builder.yml`：新增 `electronLanguages: [zh-CN, en-US]` 和 `!**/*.map` 排除；安装包体积尚未重新测量。

## 未验证

- 冷启动到可交互时间、空闲内存。
- 安装包 zip 体积与 `electronLanguages` 的实际收益。
- 1366×768 / 1920×1080、100%/125%、浅色/深色截图。
- Claude/Codex 聊天、终端、任务、检查、委派的端到端回归。
