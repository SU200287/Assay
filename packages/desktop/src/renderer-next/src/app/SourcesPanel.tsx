import { useEffect, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  AGENT_KINDS,
  AutoInvestigationConfig,
  agentDescriptor,
  type LoginPrompt,
  type RpcConnection,
  type SourceDescriptor,
  type SourceInbox,
  type SourceInstanceInfo
} from '@antumi/protocol'
import './sources-panel.css'

type ActionStatus = { tone: 'ok' | 'error' | 'busy'; message: string } | null

type LoginState = {
  provider: string
  instance: string
  name: string
  flowId: string
  promptId?: string
  prompt?: LoginPrompt
  notices: string[]
  problem?: string
  busy?: boolean
  finished?: boolean
}

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

function Switch({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      className={`sr-switch${checked ? ' on' : ''}`}
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="sr-switch-knob" aria-hidden="true" />
    </button>
  )
}

function StatusLine({ status }: { status: ActionStatus }) {
  if (!status) return null
  return <p className={`sr-status${status.tone === 'ok' ? ' ok' : status.tone === 'error' ? ' error' : ''}`} role="status">{status.message}</p>
}

function LoginBox({ login, onAnswer, onCancel, onClose }: {
  login: LoginState
  onAnswer: (value: string) => void
  onCancel: () => void
  onClose: () => void
}) {
  const prompt = login.prompt
  const [value, setValue] = useState(prompt?.defaultValue ?? prompt?.options?.[0]?.value ?? '')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (prompt) onAnswer(value)
  }
  const select = prompt?.kind === 'select' && prompt.options?.length
    ? <select className="real-input" value={value} onChange={(event) => setValue(event.target.value)}>
        {prompt.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    : <input
        className="real-input"
        type={prompt?.kind === 'secret' ? 'password' : 'text'}
        value={value}
        placeholder={prompt?.placeholder}
        autoFocus
        onChange={(event) => setValue(event.target.value)}
      />
  return createPortal(
    <div className="sources-login-backdrop" onClick={(event) => { if (event.target === event.currentTarget) onCancel() }}>
      <div className="sources-login-box" role="dialog" aria-modal="true" aria-label={`登录 ${login.name}`}>
        <h4>登录 {login.name}</h4>
        {login.notices.map((notice, index) => <p key={index} className="sr-note">{notice}</p>)}
        {login.problem ? <p className="sr-status error">{login.problem}</p> : null}
        {prompt ? (
          <form className="sources-login-form" onSubmit={submit}>
            <label className="sources-field-label">{prompt.label}</label>
            {prompt.hint ? <p className="sr-field-hint">{prompt.hint}</p> : null}
            {prompt.link ? <a href={prompt.link.url} target="_blank" rel="noreferrer">{prompt.link.label}</a> : null}
            {select}
            {prompt.error ? <p className="sr-field-hint error">{prompt.error}</p> : null}
            <div className="sources-inline">
              <button type="submit" className="btn small primary" disabled={login.busy || !value.trim()}>
                {login.busy ? '正在验证…' : prompt.kind === 'secret' ? '登录' : '下一步'}
              </button>
              <button type="button" className="btn small ghost" onClick={onCancel}>取消</button>
            </div>
          </form>
        ) : login.problem ? (
          <div className="sources-inline"><button type="button" className="btn small" onClick={onClose}>关闭</button></div>
        ) : (
          <div className="sources-inline">
            <span className="sr-note">{login.finished ? '登录完成' : '正在连接…'}</span>
            {!login.finished ? <button type="button" className="btn small ghost" onClick={onCancel}>取消</button> : null}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}

function SourceEditor({ source, instance, inbox, rpc, onUpdate, onReload, onLogin }: {
  source: SourceDescriptor
  instance: SourceInstanceInfo
  inbox: SourceInbox | undefined
  rpc: RpcConnection
  onUpdate: (descriptor: SourceDescriptor) => void
  onReload: () => Promise<void>
  onLogin: (provider: string, instance: string, name: string) => void
}) {
  const savedAuto = instance.autoInvestigation?.config ?? AutoInvestigationConfig.parse({})
  const [values, setValues] = useState<Record<string, string>>(instance.settings)
  const [pollMinutes, setPollMinutes] = useState(instance.pollMinutes ?? 15)
  const [enabled, setEnabled] = useState(instance.enabled)
  const [auto, setAuto] = useState(savedAuto)
  const [pathsText, setPathsText] = useState(savedAuto.projectPaths.join('\n'))
  const [busy, setBusy] = useState<string | null>(null)
  const [status, setStatus] = useState<ActionStatus>(null)
  const [autoStatus, setAutoStatus] = useState<ActionStatus>(null)
  const savedKey = JSON.stringify([instance.settings, instance.pollMinutes, instance.enabled, instance.autoInvestigation?.config])
  useEffect(() => {
    setValues(instance.settings)
    setPollMinutes(instance.pollMinutes ?? 15)
    setEnabled(instance.enabled)
    const next = instance.autoInvestigation?.config ?? AutoInvestigationConfig.parse({})
    setAuto(next)
    setPathsText(next.projectPaths.join('\n'))
  }, [savedKey])

  const directSupported = rpc.features.includes('source-direct-start')
  const pollSupported = rpc.features.includes('source-poll-interval')
  const autoSupported = rpc.features.includes('source-auto-investigation')
  const pollValid = Number.isInteger(pollMinutes) && pollMinutes >= 1 && pollMinutes <= 1440
  const direct = directSupported && auto.mode === 'direct'
  const mappingsValid = auto.projectMappings.every((mapping) => {
    const name = mapping.scopeName.trim()
    const pathValue = mapping.projectPath.trim()
    return (name === '' && pathValue === '') || (name !== '' && pathValue !== '')
  })
  const credential = instance.credential
  const credentialText = !credential.configured
    ? '未登录'
    : credential.source === 'env'
      ? '已登录（来自环境变量）'
      : `已登录${credential.account ? `：${credential.account}` : ''}`

  const saveConnection = async (nextEnabled = enabled): Promise<boolean> => {
    if (!pollValid) return false
    setBusy('connection')
    setStatus(null)
    try {
      const result = await rpc.call('sources.saveSettings', {
        provider: source.provider,
        instance: instance.instance,
        settings: values,
        enabled: nextEnabled,
        ...(pollSupported ? { pollMinutes } : {})
      })
      onUpdate(result)
      setEnabled(nextEnabled)
      setStatus({ tone: 'ok', message: '连接设置已保存' })
      return true
    } catch (reason) {
      setStatus({ tone: 'error', message: errorText(reason) })
      return false
    } finally {
      setBusy(null)
    }
  }

  const connect = async () => {
    const missing = source.settings.filter((field) => field.required && !(values[field.key] ?? field.default ?? '').trim())
    if (missing.length > 0) {
      setStatus({ tone: 'error', message: `请先填写并保存：${missing.map((field) => field.label).join('、')}` })
      return
    }
    if (!(await saveConnection(true))) return
    onLogin(source.provider, instance.instance, source.name)
  }

  const disconnect = async () => {
    setBusy('connection')
    setStatus(null)
    try {
      await rpc.call('sources.disconnect', { provider: source.provider, instance: instance.instance })
      await onReload()
      setStatus({ tone: 'ok', message: '已退出登录' })
    } catch (reason) {
      setStatus({ tone: 'error', message: errorText(reason) })
    } finally {
      setBusy(null)
    }
  }

  const saveAuto = async () => {
    setBusy('auto')
    setAutoStatus(null)
    try {
      const config = {
        ...auto,
        projectPaths: pathsText.split(/\r?\n/).map((value) => value.trim()).filter(Boolean),
        projectMappings: auto.projectMappings
          .map((mapping) => ({ ...mapping, scopeName: mapping.scopeName.trim(), projectPath: mapping.projectPath.trim() }))
          .filter((mapping) => mapping.scopeName !== '' && mapping.projectPath !== '')
      }
      const result = await rpc.call('sources.saveAutoInvestigation', { provider: source.provider, instance: instance.instance, config })
      onUpdate(result)
      setAutoStatus({ tone: 'ok', message: '自动化设置已保存' })
    } catch (reason) {
      setAutoStatus({ tone: 'error', message: errorText(reason) })
    } finally {
      setBusy(null)
    }
  }

  const autoInvalid = auto.enabled && (!auto.agent || !mappingsValid || !Number.isInteger(auto.dailyLimit) || auto.dailyLimit < 1 || auto.dailyLimit > 100)
  const summary = instance.autoInvestigation?.summary
  return (
    <div className="sources-entry">
      <div className="sources-block">
        <div className="sources-block-head">
          <div>
            <div className="sources-block-title">连接与同步</div>
            <p className="sr-note">填写来源地址并登录；保存后按间隔定时获取事项。</p>
          </div>
          <Switch checked={enabled} disabled={busy !== null} label={`启用 ${source.name}`} onChange={(next) => { setEnabled(next); void saveConnection(next) }} />
        </div>
        {source.settings.map((field) => (
          <div className="sources-field" key={field.key}>
            <label className="sources-field-label">{field.label}{field.required ? ' *' : ''}</label>
            {field.type === 'select' ? (
              <select
                className="real-input"
                value={values[field.key] ?? field.default ?? ''}
                onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
              >
                {(field.options ?? []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            ) : field.type === 'textarea' ? (
              <textarea
                className="real-input"
                rows={3}
                value={values[field.key] ?? ''}
                placeholder={field.placeholder}
                onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
              />
            ) : (
              <input
                className={`real-input${field.mono ? ' mono' : ''}`}
                value={values[field.key] ?? ''}
                placeholder={field.placeholder}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
              />
            )}
            {field.hint ? <p className="sr-field-hint">{field.hint}</p> : null}
            {field.bindsCredential && credential.source === 'store' ? <p className="sr-field-hint">修改此项需要重新登录。</p> : null}
          </div>
        ))}
        {pollSupported ? (
          <div className="sources-field">
            <label className="sources-field-label">定时获取间隔（分钟）</label>
            <input
              className="real-input"
              type="number"
              min={1}
              max={1440}
              value={pollMinutes}
              onChange={(event) => setPollMinutes(Number(event.target.value))}
            />
            {!pollValid ? <p className="sr-field-hint error">间隔需为 1–1440 的整数分钟</p> : null}
            <p className="sr-field-hint">默认 15 分钟；开启同步后按此间隔从平台获取事项。</p>
          </div>
        ) : null}
        <div className="sources-inline">
          <span className="sources-field-label">账号</span>
          <span className="sr-status" data-state={credential.configured ? 'ok' : undefined}>{credentialText}</span>
          {credential.source === 'store' ? (
            <button
              type="button"
              className="btn small ghost"
              disabled={busy !== null || enabled}
              title={enabled ? '请先关闭同步开关，再退出登录' : undefined}
              onClick={() => void disconnect()}
            >
              退出登录
            </button>
          ) : null}
          {credential.source !== 'env' ? (
            <button type="button" className="btn small" disabled={busy !== null} onClick={() => void connect()}>
              {credential.configured ? '重新登录' : '登录禅道'}
            </button>
          ) : null}
          {!credential.configured && credential.source !== 'env' ? <span className="sr-note">点击登录后输入禅道账号和密码</span> : null}
          <button type="button" className="btn small" disabled={busy !== null || !pollValid} onClick={() => void saveConnection()}>
            {busy === 'connection' ? '保存中…' : '保存连接设置'}
          </button>
        </div>
        {credential.source === 'store' && enabled ? <p className="sr-field-hint">同步开启期间会保持登录；关闭同步开关后才能退出登录。</p> : null}
        {inbox?.problem ? <p className="sr-status error">同步失败：{inbox.problem.message}</p> : null}
        <StatusLine status={status} />
      </div>

      {autoSupported ? (
        <div className="sources-block">
          <div className="sources-block-head">
            <div>
              <div className="sources-block-title">事项自动化</div>
              <p className="sr-note">首次开启只记录已有事项，之后新发现的事项才会自动处理。</p>
            </div>
            <Switch
              checked={auto.enabled}
              disabled={busy !== null}
              label="事项自动化"
              onChange={(next) => setAuto((current) => ({ ...current, enabled: next }))}
            />
          </div>
          {auto.enabled ? (
            <>
              {directSupported ? (
                <div className="sources-field">
                  <label className="sources-field-label">运行方式</label>
                  <select
                    className="real-input"
                    value={auto.mode}
                    onChange={(event) => setAuto((current) => ({ ...current, mode: event.target.value === 'direct' ? 'direct' : 'analyze' }))}
                  >
                    <option value="analyze">分析后执行</option>
                    <option value="direct">直接执行（按项目名匹配并自动打开任务）</option>
                  </select>
                </div>
              ) : null}
              <div className="sources-field">
                <label className="sources-field-label">{direct ? '执行 Agent' : '中枢 Agent'}</label>
                <select
                  className="real-input"
                  value={auto.agent ?? ''}
                  onChange={(event) => setAuto((current) => ({ ...current, agent: event.target.value ? event.target.value as typeof current.agent : null }))}
                >
                  <option value="">请选择 Agent</option>
                  {AGENT_KINDS.map((agent) => <option key={agent} value={agent}>{agentDescriptor(agent).label}</option>)}
                </select>
              </div>
              {direct ? (
                <div className="sources-field">
                  <label className="sources-field-label">项目映射（选填）</label>
                  <p className="sr-field-hint">默认按事项项目名匹配本地已登记项目的目录名；匹配不上或同名冲突时在这里指定「项目名 → 本地项目路径」。</p>
                  {auto.projectMappings.length > 0 ? (
                    <div className="sources-mapping-list">
                      {auto.projectMappings.map((mapping, index) => (
                        <div className="sources-mapping-row" key={index}>
                          <input
                            className="real-input"
                            placeholder="事项项目名"
                            value={mapping.scopeName}
                            onChange={(event) => setAuto((current) => ({ ...current, projectMappings: current.projectMappings.map((entry, position) => position === index ? { ...entry, scopeName: event.target.value } : entry) }))}
                          />
                          <input
                            className="real-input mono"
                            placeholder="本地项目绝对路径"
                            value={mapping.projectPath}
                            onChange={(event) => setAuto((current) => ({ ...current, projectMappings: current.projectMappings.map((entry, position) => position === index ? { ...entry, projectPath: event.target.value } : entry) }))}
                          />
                          <button type="button" className="btn small ghost" onClick={() => setAuto((current) => ({ ...current, projectMappings: current.projectMappings.filter((_, position) => position !== index) }))}>删除</button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  <div><button type="button" className="btn small" disabled={auto.projectMappings.length >= 100} onClick={() => setAuto((current) => ({ ...current, projectMappings: [...current.projectMappings, { scopeName: '', projectPath: '' }] }))}>添加映射</button></div>
                </div>
              ) : (
                <div className="sources-field">
                  <label className="sources-field-label">分析项目路径（每行一个，选填）</label>
                  <textarea className="real-input" rows={2} value={pathsText} onChange={(event) => setPathsText(event.target.value)} />
                </div>
              )}
              <div className="sources-field">
                <label className="sources-field-label">{direct ? '执行补充说明（选填）' : '提示词（选填）'}</label>
                <textarea
                  className="real-input"
                  rows={direct ? 3 : 5}
                  value={auto.note}
                  onChange={(event) => setAuto((current) => ({ ...current, note: event.target.value }))}
                />
              </div>
              <div className="sources-field">
                <label className="sources-field-label">每日处理上限</label>
                <input
                  className="real-input"
                  type="number"
                  min={1}
                  max={100}
                  value={auto.dailyLimit}
                  onChange={(event) => setAuto((current) => ({ ...current, dailyLimit: Number(event.target.value) }))}
                />
              </div>
              {!mappingsValid ? <p className="sr-field-hint error">项目映射的名称和本地路径需要同时填写或同时清空</p> : null}
              {summary ? (
                <p className="sr-note">
                  今日已处理 {summary.today}/{auto.dailyLimit} 条，排队 {summary.queued} 条{!summary.baselineReady ? ' · 等待首次成功同步建立基线' : ''}
                  {summary.reason && summary.message ? ` · ${summary.message}` : ''}
                </p>
              ) : null}
            </>
          ) : null}
          <div className="sources-inline">
            <button type="button" className="btn small primary" disabled={busy !== null || autoInvalid} onClick={() => void saveAuto()}>
              {busy === 'auto' ? '保存中…' : '保存自动化设置'}
            </button>
          </div>
          <StatusLine status={autoStatus} />
        </div>
      ) : null}
    </div>
  )
}

export function SourcesPanel({ rpc }: { rpc: RpcConnection }) {
  const [sources, setSources] = useState<SourceDescriptor[] | null>(null)
  const [inboxes, setInboxes] = useState<Record<string, SourceInbox>>({})
  const [error, setError] = useState<string | null>(null)
  const [login, setLogin] = useState<LoginState | null>(null)

  const reload = async () => {
    try {
      const [list, inboxList] = await Promise.all([rpc.call('sources.list', {}), rpc.call('sources.inbox', {})])
      setSources(list)
      setInboxes(Object.fromEntries(inboxList.map((inbox) => [`${inbox.provider}/${inbox.instance}`, inbox])))
      setError(null)
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  useEffect(() => {
    void reload()
    const offs = [
      rpc.on('sources.listChanged', ({ sources: next }) => setSources(next)),
      rpc.on('sources.inboxChanged', ({ inbox }) => setInboxes((current) => ({ ...current, [`${inbox.provider}/${inbox.instance}`]: inbox }))),
      rpc.on('sources.loginPrompt', ({ flowId, promptId, prompt }) => setLogin((current) => current?.flowId === flowId
        ? { ...current, promptId, prompt, busy: false }
        : current)),
      rpc.on('sources.loginNotice', ({ flowId, notice }) => setLogin((current) => current?.flowId === flowId
        ? { ...current, notices: [...current.notices, notice.message] }
        : current)),
      rpc.on('sources.loginFinished', ({ flowId, problem }) => {
        setLogin((current) => {
          if (current?.flowId !== flowId) return current
          if (problem) return { ...current, prompt: undefined, promptId: undefined, busy: false, finished: true, problem: problem.message }
          return null
        })
        if (!problem) void reload()
      })
    ]
    return () => { for (const off of offs) off() }
  }, [rpc])

  const startLogin = async (provider: string, instance: string, name: string) => {
    const flowId = crypto.randomUUID()
    setLogin({ provider, instance, name, flowId, notices: [] })
    try {
      await rpc.call('sources.login', { provider, instance, flowId })
    } catch (reason) {
      setLogin((current) => current?.flowId === flowId ? { ...current, problem: errorText(reason), finished: true } : current)
    }
  }

  const answerLogin = async (value: string) => {
    const current = login
    if (!current?.promptId) return
    setLogin((state) => state?.flowId === current.flowId ? { ...state, prompt: undefined, busy: true } : state)
    try {
      await rpc.call('sources.answer', { flowId: current.flowId, promptId: current.promptId, value })
    } catch (reason) {
      setLogin((state) => state?.flowId === current.flowId ? { ...state, busy: false, problem: errorText(reason), finished: true } : state)
    }
  }

  const cancelLogin = () => {
    if (login && !login.finished) void rpc.call('sources.cancelLogin', { flowId: login.flowId }).catch(() => {})
    setLogin(null)
  }

  const updateSource = (descriptor: SourceDescriptor) => {
    setSources((current) => current ? current.map((source) => source.provider === descriptor.provider ? descriptor : source) : [descriptor])
  }

  return (
    <div className="sources-panel">
      {login ? (
        <LoginBox
          key={`${login.flowId}:${login.promptId ?? ''}`}
          login={login}
          onAnswer={(value) => void answerLogin(value)}
          onCancel={cancelLogin}
          onClose={() => setLogin(null)}
        />
      ) : null}
      {error ? <p className="sr-status error" role="alert">读取来源失败：{error}</p> : null}
      {sources === null && !error ? <p className="sr-note">正在读取来源…</p> : null}
      {sources?.length === 0 ? (
        <div className="sr-inset">
          <span>还没有可配置的来源插件。</span>
          <span>请先到「设置 → 扩展 → 插件」安装禅道（ZenTao）等来源插件，安装完成后回到这里配置地址、登录、定时获取间隔和自动接单规则。</span>
        </div>
      ) : null}
      {sources?.map((source) => source.instances.map((instance) => (
        <SourceEditor
          key={`${source.provider}/${instance.instance}`}
          source={source}
          instance={instance}
          inbox={inboxes[`${source.provider}/${instance.instance}`]}
          rpc={rpc}
          onUpdate={updateSource}
          onReload={reload}
          onLogin={(provider, instanceId, name) => void startLogin(provider, instanceId, name)}
        />
      )))}
      {sources && sources.length > 0 ? (
        <p className="sr-note">提示：首次启用事项自动化只建立基线，不会处理已有事项；之后新进入查询的事项才按运行方式处理。</p>
      ) : null}
    </div>
  )
}
