import { useEffect, useState } from 'react'
import {
  githubRepository,
  type PluginInfo,
  type PluginInstallSource,
  type RecommendedPlugin,
  type RpcConnection
} from '@antumi/protocol'
import { pluginPageSummary, settingsPluginAnchor } from './settings-extensions'
import './plugins-panel.css'

type PluginTab = 'installed' | 'recommended' | 'install'
type RowTone = 'busy' | 'ok' | 'error'
type RowNote = { readonly tone: RowTone; readonly message: string }

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

// 本地来源要填完整路径；相对路径交给 core 只会在安装阶段才报错。
function localPathProblem(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return '路径必填'
  const windowsAbsolute = /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')
  return windowsAbsolute || trimmed.startsWith('/') ? null : '请填写完整路径'
}

function noteClass(note: RowNote): string {
  return note.tone === 'error' ? 'plugins-error' : note.tone === 'ok' ? 'plugins-status' : 'plugins-hint'
}

// 展示名与旧壳一致：优先插件来源名，其次页面名，最后退回插件 ID。
function pluginLabel(plugin: PluginInfo): string {
  const names =
    plugin.sources.length > 0
      ? plugin.sources.map((source) => source.name)
      : plugin.pages.map((page) => page.label)
  return names.join('、') || plugin.id
}

// 在本地列表里替换同 ID 插件，新安装的追加到末尾，避免每次操作后重新拉取整份列表。
function mergePlugin(current: PluginInfo[] | null, plugin: PluginInfo): PluginInfo[] {
  if (!current) return [plugin]
  return current.some((each) => each.id === plugin.id)
    ? current.map((each) => (each.id === plugin.id ? plugin : each))
    : [...current, plugin]
}

function originLabel(plugin: PluginInfo): string {
  if (plugin.origin.kind === 'bundled') return '内置'
  if (plugin.origin.kind === 'github') return `GitHub · ${plugin.origin.repository}`
  return `本地 · ${plugin.origin.path}`
}

function UpdateBadge({ plugin }: { plugin: PluginInfo }) {
  const update = plugin.update
  if (!update) return null
  if (update.availability === 'available') {
    return <span className="status warn">可更新到 {update.latestVersion ?? '新版本'}</span>
  }
  if (update.availability === 'current') return <span className="status ok">已是最新</span>
  if (update.availability === 'manual') return <span className="status neutral">需手动更新</span>
  return <span className="status bad">检查更新失败</span>
}

export function PluginsPanel({ rpc }: { rpc: RpcConnection }) {
  const supported = rpc.features.includes('plugins')
  const recommendationsSupported = rpc.features.includes('plugin-recommendations')
  const updateCheckSupported = rpc.features.includes('plugin-update-check')

  const [tab, setTab] = useState<PluginTab>('installed')
  const [installed, setInstalled] = useState<PluginInfo[] | null>(null)
  const [recommended, setRecommended] = useState<RecommendedPlugin[] | null>(null)
  const [recommendedError, setRecommendedError] = useState<string | null>(null)
  const [loading, setLoading] = useState(supported)
  const [checking, setChecking] = useState(false)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [rowNotes, setRowNotes] = useState<Record<string, RowNote>>({})
  const [confirming, setConfirming] = useState<string | null>(null)
  const [rollbackChoice, setRollbackChoice] = useState<Record<string, string>>({})
  const [kind, setKind] = useState<'local' | 'github'>('github')
  const [location, setLocation] = useState('')
  const [tag, setTag] = useState('')
  const [asset, setAsset] = useState('')
  const busy = pending !== null

  // 读取已安装插件；支持检查更新时顺带填充 PluginInfo.update，更新状态才不是猜测。
  const load = async (refreshUpdates: boolean) => {
    if (!supported) return
    setLoading(true)
    setError(null)
    setUpdateError(null)
    try {
      const list = await rpc.call('plugins.list', {})
      setInstalled(list)
      setLoading(false)
      if (!updateCheckSupported || list.length === 0) return
      setChecking(true)
      try {
        const checked = await rpc.call('plugins.checkUpdates', refreshUpdates ? { refresh: true } : {})
        setInstalled(checked)
      } catch (reason) {
        // 更新检查失败只影响更新提示，已安装列表仍可正常管理。
        setUpdateError(errorText(reason))
      } finally {
        setChecking(false)
      }
    } catch (reason) {
      setInstalled(null)
      setError(errorText(reason))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!supported) {
      setInstalled([])
      return
    }
    void load(false)
  }, [rpc, supported])

  useEffect(() => {
    if (!supported || !recommendationsSupported) {
      setRecommended(null)
      return
    }
    let active = true
    setRecommended(null)
    setRecommendedError(null)
    void rpc
      .call('plugins.recommended', {})
      .then((list) => {
        if (active) setRecommended(list)
      })
      .catch((reason: unknown) => {
        if (!active) return
        setRecommended([])
        setRecommendedError(errorText(reason))
      })
    return () => {
      active = false
    }
  }, [rpc, supported, recommendationsSupported])

  // core 在安装、启用或回滚后会推送完整列表，设置页打开期间始终跟着 core 走。
  useEffect(() => {
    if (!supported) return
    return rpc.on('plugins.changed', ({ plugins }) => setInstalled(plugins))
  }, [rpc, supported])

  const run = async (key: string, feedbackKey: string, message: string, action: () => Promise<void>) => {
    if (busy) return
    setPending(key)
    setError(null)
    setStatus(null)
    setRowNotes((current) => ({ ...current, [feedbackKey]: { tone: 'busy', message: '处理中…' } }))
    try {
      await action()
      setStatus(message)
      setRowNotes((current) => ({ ...current, [feedbackKey]: { tone: 'ok', message } }))
    } catch (reason) {
      const failure = errorText(reason)
      setError(failure)
      setRowNotes((current) => ({ ...current, [feedbackKey]: { tone: 'error', message: `操作失败：${failure}` } }))
    } finally {
      setPending(null)
    }
  }

  const setEnabled = (plugin: PluginInfo, enabled: boolean) => {
    void run(`enabled:${plugin.id}`, plugin.id, enabled ? '插件已启用' : '插件已停用', async () => {
      const next = await rpc.call('plugins.setEnabled', { id: plugin.id, enabled })
      setInstalled((current) => mergePlugin(current, next))
    })
  }

  const update = (plugin: PluginInfo) => {
    void run(`update:${plugin.id}`, plugin.id, '已检查并应用可用更新', async () => {
      const next = await rpc.call('plugins.update', { id: plugin.id })
      setInstalled((current) => mergePlugin(current, next))
    })
  }

  const rollback = (plugin: PluginInfo, version: string) => {
    if (!version) return
    void run(`rollback:${plugin.id}`, plugin.id, `已回滚到 ${version}`, async () => {
      const next = await rpc.call('plugins.rollback', { id: plugin.id, version })
      setInstalled((current) => mergePlugin(current, next))
      setRollbackChoice((current) => {
        const choices = { ...current }
        delete choices[plugin.id]
        return choices
      })
    })
  }

  const uninstall = (plugin: PluginInfo) => {
    void run(`uninstall:${plugin.id}`, plugin.id, '插件已卸载', async () => {
      await rpc.call('plugins.uninstall', { id: plugin.id })
      setInstalled((current) => (current ? current.filter((each) => each.id !== plugin.id) : current))
      setConfirming(null)
    })
  }

  const installRecommended = (entry: RecommendedPlugin) => {
    void run(`recommended:${entry.id}`, `recommended:${entry.id}`, `已安装 ${entry.name}`, async () => {
      const next = await rpc.call('plugins.installRecommended', { id: entry.id })
      setInstalled((current) => mergePlugin(current, next))
      setTab('installed')
    })
  }

  const installSource = (source: PluginInstallSource) => {
    void run('install:manual', 'manual', '插件已安装', async () => {
      const next = await rpc.call('plugins.install', { source })
      setInstalled((current) => mergePlugin(current, next))
      setLocation('')
      setTag('')
      setAsset('')
      setTab('installed')
    })
  }

  const repository = kind === 'github' ? githubRepository(location) : null
  const localProblem = kind === 'local' && location.trim() ? localPathProblem(location) : null
  const repositoryProblem = kind === 'github' && location.trim() && repository === null ? '请输入 owner/repository 或 GitHub 项目地址' : null
  const canInstall = kind === 'local' ? localPathProblem(location) === null : repository !== null
  const manualNote = rowNotes.manual

  const installManual = () => {
    if (busy) return
    if (kind === 'local') {
      const problem = localPathProblem(location)
      if (problem) {
        setRowNotes((current) => ({ ...current, manual: { tone: 'error', message: problem } }))
        return
      }
      installSource({ kind: 'local', path: location.trim() })
      return
    }
    if (!repository) {
      setRowNotes((current) => ({
        ...current,
        manual: { tone: 'error', message: '请输入 owner/repository 或 GitHub 项目地址' }
      }))
      return
    }
    installSource({
      kind: 'github',
      repository,
      ...(tag.trim() ? { tag: tag.trim() } : {}),
      ...(asset.trim() ? { asset: asset.trim() } : {})
    })
  }

  const activeTab: PluginTab = tab === 'recommended' && !recommendationsSupported ? 'installed' : tab

  return (
    <section className="settings-section plugins-panel">
      <div className="settings-label">
        <span>插件</span>
        <button
          type="button"
          className="tool-btn"
          disabled={!supported || loading || busy || checking}
          onClick={() => void load(true)}
        >
          {checking ? '检查更新…' : '刷新'}
        </button>
      </div>

      {!supported ? (
        <div className="note">当前 core 不支持插件功能。请升级到支持 plugins 的版本后再安装或管理插件。</div>
      ) : (
        <>
          <div className="plugins-tabs" role="tablist" aria-label="插件">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'installed'}
              className={`plugins-tab${activeTab === 'installed' ? ' active' : ''}`}
              onClick={() => setTab('installed')}
            >
              已安装{installed ? ` · ${installed.length}` : ''}
            </button>
            {recommendationsSupported ? (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'recommended'}
                className={`plugins-tab${activeTab === 'recommended' ? ' active' : ''}`}
                onClick={() => setTab('recommended')}
              >
                推荐
              </button>
            ) : null}
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'install'}
              className={`plugins-tab${activeTab === 'install' ? ' active' : ''}`}
              onClick={() => setTab('install')}
            >
              手动安装
            </button>
          </div>

          {error ? <div className="plugins-error" role="alert">{error}</div> : null}
          {status ? <div className="plugins-status" role="status">{status}</div> : null}

          {activeTab === 'installed' ? (
            <>
              {loading && installed === null ? <div className="note">正在读取已安装插件…</div> : null}
              {installed !== null && installed.length === 0 ? (
                <div className="plugins-empty">还没有安装插件。可以在「推荐」中安装，或手动指定来源。</div>
              ) : null}
              {installed !== null && installed.length > 0 ? (
                <div className="plugins-list">
                  {installed.map((plugin) => {
                    const label = pluginLabel(plugin)
                    const pages = pluginPageSummary(plugin)
                    const note = rowNotes[plugin.id]
                    const rollbackOptions = plugin.versions.filter((version) => version !== plugin.version)
                    const storedChoice = rollbackChoice[plugin.id]
                    const choice =
                      storedChoice && rollbackOptions.includes(storedChoice)
                        ? storedChoice
                        : rollbackOptions[0] ?? ''
                    return (
                      <div className="plugins-row" key={plugin.id} id={settingsPluginAnchor(plugin.id)}>
                        <div className="plugins-main">
                          <div className="plugins-name">
                            <strong title={label}>{label}</strong>
                            <span className="mono plugins-id">{plugin.id}</span>
                            <span className={`status ${plugin.enabled ? 'ok' : 'neutral'}`}>
                              {plugin.enabled ? '已启用' : '已停用'}
                            </span>
                          </div>
                          <div className="plugins-meta">
                            <span className="mono">{plugin.version}</span> · {originLabel(plugin)}
                            {plugin.versions.length > 1 ? ` · ${plugin.versions.length} 个版本` : ''}
                          </div>
                          {pages ? (
                            <div className="plugins-pages">{pages}</div>
                          ) : null}
                          <div className="plugins-badges">
                            <UpdateBadge plugin={plugin} />
                            {plugin.problem ? <span className="status bad">启动失败</span> : null}
                          </div>
                          {plugin.problem ? <div className="plugins-error">{plugin.problem}</div> : null}
                          {plugin.update && plugin.update.availability === 'error' && plugin.update.error ? (
                            <div className="plugins-error">更新检查失败：{plugin.update.error}</div>
                          ) : null}
                          {note ? (
                            <div className={noteClass(note)} role={note.tone === 'error' ? 'alert' : 'status'}>
                              {note.message}
                            </div>
                          ) : null}
                          {confirming === plugin.id ? (
                            <div className="plugins-confirm" role="group" aria-label="确认卸载插件">
                              <span>
                                卸载「{label}」会删除插件程序，已保留来源设置、凭据和导入的任务；之后可以重新安装，但本次卸载不能撤销。
                              </span>
                              <button
                                type="button"
                                className="btn small"
                                disabled={busy}
                                onClick={() => uninstall(plugin)}
                              >
                                {pending === `uninstall:${plugin.id}` ? '卸载中…' : '确认卸载'}
                              </button>
                              <button
                                type="button"
                                className="btn ghost small"
                                disabled={busy}
                                onClick={() => setConfirming(null)}
                              >
                                取消
                              </button>
                            </div>
                          ) : null}
                        </div>
                        <div className="plugins-actions">
                          <label className="plugins-toggle">
                            <input
                              type="checkbox"
                              checked={plugin.enabled}
                              disabled={busy}
                              onChange={(event) => setEnabled(plugin, event.target.checked)}
                            />
                            启用
                          </label>
                          <button
                            type="button"
                            className="btn ghost small"
                            disabled={busy}
                            onClick={() => update(plugin)}
                          >
                            {pending === `update:${plugin.id}`
                              ? '更新中…'
                              : plugin.update?.availability === 'available'
                                ? '更新'
                                : '检查并更新'}
                          </button>
                          {rollbackOptions.length > 0 ? (
                            <span className="plugins-rollback">
                              <select
                                aria-label={`回滚 ${label} 的版本`}
                                value={choice}
                                disabled={busy}
                                onChange={(event) =>
                                  setRollbackChoice((current) => ({
                                    ...current,
                                    [plugin.id]: event.target.value
                                  }))
                                }
                              >
                                {rollbackOptions.map((version) => (
                                  <option key={version} value={version}>{version}</option>
                                ))}
                              </select>
                              <button
                                type="button"
                                className="btn ghost small"
                                disabled={busy || !choice}
                                onClick={() => rollback(plugin, choice)}
                              >
                                {pending === `rollback:${plugin.id}` ? '回滚中…' : '回滚'}
                              </button>
                            </span>
                          ) : null}
                          {confirming !== plugin.id ? (
                            <button
                              type="button"
                              className="btn ghost small"
                              disabled={busy}
                              onClick={() => setConfirming(plugin.id)}
                            >
                              卸载
                            </button>
                          ) : null}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : null}
              {!recommendationsSupported ? (
                <div className="note">当前 core 不支持插件推荐列表，可以在「手动安装」中按来源安装。</div>
              ) : null}
              {installed !== null && installed.length > 0 && !updateCheckSupported ? (
                <div className="note">当前 core 不支持自动检查插件更新，「检查并更新」仍会尝试应用最新版本。</div>
              ) : null}
              {updateError ? <div className="plugins-error">更新检查失败：{updateError}</div> : null}
            </>
          ) : null}

          {activeTab === 'recommended' ? (
            recommended === null ? (
              recommendedError ? (
                <div className="plugins-error" role="alert">{recommendedError}</div>
              ) : (
                <div className="note">正在读取推荐插件…</div>
              )
            ) : recommended.length === 0 ? (
              <div className="plugins-empty">当前没有可安装的推荐插件。</div>
            ) : (
              <div className="plugins-market">
                {recommended.map((entry) => {
                  const installedEntry = installed?.find((plugin) => plugin.id === entry.id)
                  const note = rowNotes[`recommended:${entry.id}`]
                  return (
                    <div className="plugins-market-row" key={entry.id}>
                      <div className="plugins-market-main">
                        <div className="plugins-name">
                          <strong>{entry.name}</strong>
                          <span className="mono plugins-id">{entry.id}</span>
                        </div>
                        {entry.description ? <div className="plugins-market-desc">{entry.description}</div> : null}
                        {entry.descriptionEn && entry.descriptionEn !== entry.description ? (
                          <div className="plugins-market-desc muted">{entry.descriptionEn}</div>
                        ) : null}
                        <a
                          className="plugins-market-link"
                          href={`https://github.com/${entry.repository}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {entry.repository}
                        </a>
                        {note ? (
                          <div className={noteClass(note)} role={note.tone === 'error' ? 'alert' : 'status'}>
                            {note.message}
                          </div>
                        ) : null}
                      </div>
                      <div className="plugins-actions">
                        <button
                          type="button"
                          className="btn small"
                          disabled={busy || installed === null || Boolean(installedEntry)}
                          onClick={() => installRecommended(entry)}
                        >
                          {installedEntry
                            ? '已安装'
                            : pending === `recommended:${entry.id}`
                              ? '安装中…'
                              : '安装'}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          ) : null}

          {activeTab === 'install' ? (
            <form
              className="plugins-form"
              onSubmit={(event) => {
                event.preventDefault()
                installManual()
              }}
            >
              <div className="plugins-form-row">
                <select
                  aria-label="安装来源"
                  value={kind}
                  disabled={busy}
                  onChange={(event) => {
                    setKind(event.target.value === 'local' ? 'local' : 'github')
                    // 两种来源的含义不同，切换后清空旧地址，避免把 GitHub 地址当成本地路径提交。
                    setLocation('')
                    setTag('')
                    setAsset('')
                    setRowNotes((current) => {
                      const next = { ...current }
                      delete next.manual
                      return next
                    })
                  }}
                >
                  <option value="github">GitHub Release</option>
                  <option value="local">本地目录或 ZIP</option>
                </select>
                <input
                  className="real-input"
                  value={location}
                  disabled={busy}
                  placeholder={
                    kind === 'local'
                      ? '插件目录或 ZIP 的完整路径（必填）'
                      : 'owner/repository 或 https://github.com/owner/repository（必填）'
                  }
                  aria-label={kind === 'local' ? '插件路径' : 'GitHub 仓库'}
                  aria-invalid={localProblem || repositoryProblem ? true : undefined}
                  onChange={(event) => {
                    setLocation(event.target.value)
                    setRowNotes((current) => {
                      const next = { ...current }
                      delete next.manual
                      return next
                    })
                  }}
                />
              </div>
              {localProblem || repositoryProblem ? <div className="plugins-error">{localProblem ?? repositoryProblem}</div> : null}
              {manualNote ? (
                <div className={noteClass(manualNote)} role={manualNote.tone === 'error' ? 'alert' : 'status'}>
                  {manualNote.message}
                </div>
              ) : null}
              {kind === 'github' ? (
                <>
                  <div className="plugins-form-row">
                    <input
                      className="real-input"
                      value={tag}
                      disabled={busy}
                      placeholder="版本标签（可选）"
                      aria-label="版本标签"
                      onChange={(event) => setTag(event.target.value)}
                    />
                    <input
                      className="real-input"
                      value={asset}
                      disabled={busy}
                      placeholder="安装包文件名（可选）"
                      aria-label="安装包文件名"
                      onChange={(event) => setAsset(event.target.value)}
                    />
                  </div>
                  <div className="plugins-hint">
                    GitHub 来源支持 owner/repository 或项目地址；不填版本标签和安装包时使用最新 Release。
                  </div>
                </>
              ) : (
                <div className="plugins-hint">本地来源支持已解压的插件目录或插件 ZIP 包。</div>
              )}
              <div className="plugins-hint">插件是本机运行的第三方代码，请只安装可信来源。</div>
              <div className="plugins-form-row">
                <button type="submit" className="btn small primary" disabled={busy || !canInstall}>
                  {pending === 'install:manual' ? '安装中…' : '安装插件'}
                </button>
              </div>
            </form>
          ) : null}
        </>
      )}
    </section>
  )
}
