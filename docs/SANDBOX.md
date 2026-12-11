# 无人值守沙箱

无人值守运行（定时、例程、来源自动处理和来源调查）的 Agent 启动时，core 在环境里加 `ANTUMI_SANDBOX=1`。daemon 在真正拉起进程前做两件事：

1. 从继承的环境里去掉 SSH、云、Git 和代码托管平台的凭证变量，保留模型服务商自己的 key（Agent 仍要登录模型）。
2. 有系统沙箱时，把命令包进去：
   - **macOS**：`/usr/bin/sandbox-exec`，生成 profile，拒绝读写下面这些路径。
   - **Linux**：`bwrap`（bubblewrap），用 `--tmpfs` 盖住凭证目录，用 `/dev/null` 盖住凭证文件。
   - **Windows**：目前只做第 1 步；没有可包住任意 CLI 的、随系统自带的最小沙箱，日志里会提示一次 `windows-env-only`。

## 被隔离的路径

`~/.ssh`、`~/.aws`、`~/.azure`、`~/.config/gcloud`、`~/.kube`、`~/.docker`、`~/.gnupg`、`~/.git-credentials`、`~/.netrc`、`~/.npmrc`、`~/.pypirc`、`~/.config/gh`、`~/.config/glab`。

被去掉的环境变量包括 `SSH_AUTH_SOCK`、`GIT_ASKPASS`、`GIT_SSH_COMMAND`、`AWS_*`、`AZURE_*`、`GOOGLE_APPLICATION_CREDENTIALS`、`KUBECONFIG`、`DOCKER_CONFIG`、`GH_TOKEN`、`GITHUB_TOKEN`、`GITLAB_TOKEN` 等；`GIT_TERMINAL_PROMPT=0`，避免 git 卡在无法出现的提示上。

## 影响

- 无人值守运行里的 `git push`、SSH、云 CLI 可能失败：凭证被隔离了。提交仍可做；推送和 PR 建议走应用的 Git/PR 操作，或把这次运行改回有人看着的普通运行。
- 用户自己发起、自己看着的会话不受影响，Agent 仍能使用自己的登录、Git 凭证和 SSH。
- macOS/Linux 找不到 `sandbox-exec`/`bwrap` 时，只剩环境清理，daemon 日志会提示原因。
- core 进程的环境里设置 `ANTUMI_SANDBOX=off` 可以关掉这条链路，作为排障或临时兼容开关。

## 不在这一版

- Windows 的 OS 级路径隔离（AppContainer / 受限令牌）还没做；目前只清理环境变量。
- 没有按 Agent 单独声明“需要哪些凭证”的白名单；需要凭证的无人值守流程要显式改回普通运行。
- 没有把沙箱状态展示在界面上，只有 daemon 日志。
