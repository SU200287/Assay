import { useEffect, useState, type FormEvent } from 'react'
import type { AppEnvironment, ProjectConfig, RpcConnection } from '@antumi/protocol'

type RunConfigEditorProps = {
  rpc: RpcConnection
  conversationId: string
  // 该编辑器读取和写入的项目目录（.workbench/project.json 所在仓库）。
  workspacePath: string
  onClose: () => void
  // 启动后的环境，交回聊天状态栏显示，避免再查询一次。
  onStarted: (environment: AppEnvironment) => void
  notify: (message: string) => void
}

// 环境栏的手动配置编辑器：只暴露用户通常需要修正的三个字段。文件里已有的其它配置
// （setup/check/copy/env/pullRequest）在保存时原样保留，避免在这里悄悄丢掉项目配置。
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
    if (saving || !dev.trim()) return
    // 以读取到的配置为基底合并：编辑器只负责 dev/url/ready；清空 url 或 ready 会删除该字段，
    // setup/check/copy/env/pullRequest 保持原样。
    const config: ProjectConfig = { ...base, dev: dev.trim() }
    if (url.trim()) config.url = url.trim()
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
        <span className="env-editor-note">保存后会写入项目配置，并信任这条启动命令</span>
      </div>
      <div className="env-editor-fields">
        <label className="env-editor-field">
          <span>启动命令（必填）</span>
          <input
            className="real-input"
            value={dev}
            onChange={(event) => setDev(event.target.value)}
            placeholder="例如 pnpm dev"
            disabled={loading || saving}
            aria-label="启动命令"
          />
        </label>
        <label className="env-editor-field">
          <span>访问地址</span>
          <input
            className="real-input"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="http://localhost:{port}"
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
            : !dev.trim()
              ? '启动命令不能为空'
              : '地址留空时自动检测端口'}
        </span>
        <div className="env-editor-actions">
          <button type="button" className="btn ghost small" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn primary small" disabled={loading || saving || !dev.trim()}>
            {saving ? '保存中…' : '保存并启动'}
          </button>
        </div>
      </div>
    </form>
  )
}
