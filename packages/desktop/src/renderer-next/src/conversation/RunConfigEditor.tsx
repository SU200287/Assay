import { useEffect, useState, type FormEvent } from 'react'
import type { AppEnvironment, ProjectConfig, RpcConnection } from '@antumi/protocol'

type RunConfigEditorProps = {
  rpc: RpcConnection
  conversationId: string
  // 该编辑器读取和写入的项目目录（.workbench/project.json 所在项目根目录）。
  workspacePath: string
  onClose: () => void
  // 启动后的环境，交回聊天状态栏显示，避免再查询一次。
  onStarted: (environment: AppEnvironment) => void
  notify: (message: string) => void
}

// 环境栏的手动配置编辑器：只暴露用户通常需要修正的三个字段。文件里已有的其它配置
// （setup/check/copy/env/pullRequest）在保存时原样保留，避免在这里悄悄丢掉项目配置。
// 启动命令和访问地址至少填一个：没有启动命令时，地址指向 IIS 等已在运行的外部服务。
export function RunConfigEditor({
  rpc,
  conversationId,
  workspacePath,
  onClose,
  onStarted,
  notify
}: RunConfigEditorProps) {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  // 读取时的配置作为保存基底，保证未编辑的字段不被覆盖。
  const [base, setBase] = useState<ProjectConfig>({})
  const [dev, setDev] = useState('')
  const [url, setUrl] = useState('')
  const [ready, setReady] = useState('')

  useEffect(() => {
    let disposed = false
    void (async () => {
      // 项目还没有配置文件时，先用检测到的命令预填；只有点保存才会写入。
      const info = await rpc.call('projects.config', { path: workspacePath }).catch(() => null)
      if (disposed) return
      if (info) {
        setBase(info.config)
        setDev(info.config.dev ?? '')
        setUrl(info.config.url ?? '')
        setReady(info.config.ready ?? '')
      } else {
        const suggested = await rpc.call('projects.suggestConfig', { path: workspacePath }).catch(() => null)
        if (disposed) return
        setDev(suggested?.config.dev ?? '')
        setUrl(suggested?.config.url ?? '')
        setReady(suggested?.config.ready ?? '')
      }
      setLoading(false)
    })()
    return () => {
      disposed = true
    }
  }, [rpc, workspacePath])

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const command = dev.trim()
    const address = url.trim()
    // 没有启动命令时页面必须已在外部运行；{port} 只能由 dev 启动的进程填入。
    if (saving || (!command && !address)) return
    if (!command && address.includes('{port}')) {
      notify('访问地址里的 {port} 需要启动命令；已运行的站点请填写实际地址')
      return
    }
    // 以读取到的配置为基底合并：编辑器只负责 dev/url/ready；清空启动命令或地址会删除该字段，
    // setup/check/copy/env/pullRequest 保持原样。
    const config: ProjectConfig = { ...base }
    if (command) config.dev = command
    else delete config.dev
    if (address) config.url = address
    else delete config.url
    if (ready.trim()) config.ready = ready.trim()
    else delete config.ready

    setSaving(true)
    let stage = '写入配置'
    try {
      const info = await rpc.call('projects.writeConfig', { path: workspacePath, config })
      if (!info?.hash) throw new Error('没有读到写入后的配置')
      // 写入不等于信任：用户点保存，才表示允许这些命令运行。
      stage = '信任配置'
      await rpc.call('projects.trustConfig', { path: workspacePath, hash: info.hash })
      stage = '启动项目'
      const environment = await rpc.call('environments.start', { id: conversationId })
      onStarted(environment)
      // Agent 可能正因为缺少运行配置而停在报告里：启动成功后发一条继续消息，让它接着
      // 打开页面验证，而不是等用户再催一次。发送失败不影响已启动的环境，只提示。
      if (environment.status === 'running') {
        await rpc.call('conversations.send', {
          id: conversationId,
          text: `运行配置已就绪，项目入口是 ${environment.url ?? '页面地址'}。请从入口按菜单逐级进入本轮改动的页面继续验证，并在最终回复里写清入口、操作路径和仍未验证的项。`
        }).catch((error) => notify(`项目已启动，但没能通知 Agent 继续验证：${error instanceof Error ? error.message : String(error)}`))
      }
      onClose()
    } catch (error) {
      notify(`${stage}失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="env-editor" aria-label="项目运行配置" onSubmit={(event) => void submit(event)}>
      <div className="env-editor-head">
        <strong>项目运行配置</strong>
        <span className="env-editor-note">访问地址填应用入口（登录后的首页/菜单）；启动成功后 Agent 会从菜单逐级点击验证</span>
      </div>
      <div className="env-editor-fields">
        <label className="env-editor-field">
          <span>启动命令（可选）</span>
          <input
            className="real-input"
            value={dev}
            onChange={(event) => setDev(event.target.value)}
            placeholder="例如 pnpm dev；已运行的外部站点留空"
            disabled={loading || saving}
            aria-label="启动命令"
          />
        </label>
        <label className="env-editor-field">
          <span>访问地址（应用入口）</span>
          <input
            className="real-input"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder={dev.trim() ? 'http://localhost:{port}' : '例如 http://localhost/YourApp/Default.aspx'}
            disabled={loading || saving}
            aria-label="访问地址"
          />
        </label>
        <label className="env-editor-field">
          <span>就绪标志</span>
          <input
            className="real-input"
            value={ready}
            onChange={(event) => setReady(event.target.value)}
            placeholder="可选，例如 ready in"
            disabled={loading || saving}
            aria-label="就绪标志"
          />
        </label>
      </div>
      <div className="env-editor-foot">
        <span className="env-editor-hint">
          {loading
            ? '正在读取项目配置…'
            : !dev.trim() && !url.trim()
              ? '启动命令和访问地址至少填一个'
              : !dev.trim() && url.includes('{port}')
                ? '地址里的 {port} 需要启动命令'
                : !dev.trim()
                  ? '只确认入口可达：不会启动或停止外部服务'
                  : '地址留空时自动检测端口'}
        </span>
        <div className="env-editor-actions">
          <button type="button" className="btn ghost small" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn primary small" disabled={loading || saving || (!dev.trim() && !url.trim())}>
            {saving ? '保存中…' : '保存并启动'}
          </button>
        </div>
      </div>
    </form>
  )
}
