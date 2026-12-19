import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  AGENT_SKILL_DIRS,
  MAX_MEMORY_CHARS,
  MAX_SHARED_PROJECT_MEMORY_CHARS,
  memoryCapacity,
  memoryUse,
  type AgentMemory,
  type AgentProfile,
  type DirectoryEntry,
  type KnowledgeFolder,
  type KnowledgeVault,
  type MemoryOrigin,
  type ProjectMemory,
  type RpcConnection
} from '@antumi/protocol'
import { useCore } from '../core/core'
import { Icon } from '../ui/Icon'
import { confirmAction } from '../ui/confirm'
import './memory-panel.css'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'

// Agent 记忆与知识库面板：只读写 core 已有的 RPC，不改动任何文件，也不把规则复制到这里。
// 记忆的容量、待审核和替换规则都在 protocol/core；知识库只读取 Obsidian 注册表与目录结构。

type Tab = 'memory' | 'project' | 'knowledge'

type ProjectMemoryList = { memories: ProjectMemory[]; enabled: boolean }

// agentMemories.list 的返回，按面板需要保留同名字段。
type MemoryList = { memories: AgentMemory[]; enabled: boolean; review?: boolean }

const EVERYWHERE = ''

// 与旧壳 labels.memoryOrigin* 保持一致，方便识别条目来源。
const ORIGIN_LABEL: Record<MemoryOrigin, string> = {
  agent: '智能体',
  user: '你',
  caller: '主会话',
  review: '自动整理'
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

// 记忆面板的写操作反馈：成功/忙碌用提示色，失败用现有危险提示色，留在操作所在的行或工具条。
type MemoryTone = 'busy' | 'ok' | 'error'
type MemoryNote = { readonly tone: MemoryTone; readonly message: string }

function MemoryNoteLine({ note }: { note: MemoryNote | null | undefined }) {
  if (!note) return null
  if (note.tone === 'error') {
    return (
      <p className="memory-notice" role="alert">
        {note.message}
      </p>
    )
  }
  return (
    <p className="memory-hint" role="status">
      {note.message}
    </p>
  )
}

// 危险操作统一走 ui/confirm 的确认框，说明影响和能否恢复；不再使用行内确认。
function pathName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

function projectLabel(project: string | null): string {
  return project === null ? '通用（所有项目）' : pathName(project)
}

function timeText(ms: number): string {
  return new Date(ms).toLocaleString('zh-CN', { hour12: false })
}

// 新条目可以放在通用或已经出现过的项目；新项目没有入口，和旧壳一致。
function memoryScopes(memories: readonly AgentMemory[]): (string | null)[] {
  return [null, ...new Set(memories.flatMap((memory) => memory.project ?? []))]
}

// 接受待审核条目后，被替换的条目一起消失，接受后的条目原地更新。
function withAccepted(memories: readonly AgentMemory[], waiting: AgentMemory, accepted: AgentMemory): AgentMemory[] {
  return memories
    .filter((memory) => memory.id !== waiting.replaces)
    .map((memory) => (memory.id === accepted.id ? accepted : memory))
}

function MemoryForm({
  rpc,
  profileId,
  memory,
  scopes,
  onSaved,
  onCancel
}: {
  rpc: RpcConnection
  profileId: string
  memory: AgentMemory | null
  scopes: readonly (string | null)[]
  onSaved: (saved: AgentMemory) => void
  onCancel: () => void
}) {
  const [text, setText] = useState(memory?.text ?? '')
  const [project, setProject] = useState<string | null>(memory?.project ?? null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [touched, setTouched] = useState(false)
  const written = text.trim()
  const tooLong = text.length > MAX_MEMORY_CHARS
  const emptyProblem = touched && !written ? '记忆内容不能为空。' : null
  const lengthProblem = touched && tooLong ? `最多 ${MAX_MEMORY_CHARS} 个字符。` : null

  const save = async () => {
    if (busy || !written || tooLong) return
    setBusy(true)
    setProblem(null)
    try {
      const saved = await rpc.call('agentMemories.save', {
        profileId,
        ...(memory ? { id: memory.id } : {}),
        text: written,
        project
      })
      onSaved(saved)
    } catch (reason) {
      setProblem(messageOf(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="memory-form"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <AutoGrowTextarea
        className="real-input memory-form-text"
        rows={2}
        autoFocus
        value={text}
        disabled={busy}
        placeholder="一句话，例如：提交信息用英文，不超过 72 个字符"
        aria-label="记忆内容"
        aria-invalid={problem || emptyProblem || lengthProblem ? true : undefined}
        onChange={(event) => {
          setTouched(true)
          setText(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            void save()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (!busy) onCancel()
          }
        }}
      />
      <div className="memory-form-row">
        {memory ? (
          <span className="memory-form-scope">适用于：{projectLabel(memory.project)}</span>
        ) : scopes.length > 1 ? (
          <label className="memory-form-scope">
            适用于：
            <select
              className="real-input memory-scope-select"
              value={project ?? EVERYWHERE}
              disabled={busy}
              onChange={(event) => {
                const value = event.target.value
                setProject(value === EVERYWHERE ? null : value)
              }}
            >
              {scopes.map((scope) => (
                <option key={scope ?? EVERYWHERE} value={scope ?? EVERYWHERE}>
                  {projectLabel(scope)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="memory-form-scope">适用于：{projectLabel(project)}</span>
        )}
        {/* 前端先按一条记忆的上限提示；服务端仍会再校验并给出原因。 */}
        <span className={`memory-count${tooLong ? ' over' : ''}`}>
          {text.length} / {MAX_MEMORY_CHARS}
        </span>
        <button type="button" className="btn small" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="btn primary small" disabled={busy || !written || tooLong}>
          {busy ? '保存中…' : '保存'}
        </button>
      </div>
      {problem || emptyProblem || lengthProblem ? (
        <p className="memory-notice" role="alert">
          {problem ?? emptyProblem ?? lengthProblem}
        </p>
      ) : null}
    </form>
  )
}

// 项目共享记忆：读写 core 的 projectMemories.*，按项目主工作区注入同项目的所有 Agent 会话。
function ProjectMemorySection({ rpc }: { rpc: RpcConnection }) {
  // 选择器必须返回稳定引用，否则 zustand 每次都会认为状态变化导致无限重渲染。
  const conversations = useCore((state) => state.conversations)
  const projectPaths = useMemo(() => {
    const paths = new Set<string>()
    for (const conversation of conversations) {
      for (const project of conversation.projectPaths ?? []) paths.add(project)
    }
    return [...paths].sort()
  }, [conversations])
  const [selected, setSelected] = useState<string | null>(null)
  const [list, setList] = useState<ProjectMemoryList | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<MemoryNote | null>(null)
  const [writing, setWriting] = useState<{ id: string | null; text: string } | null>(null)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    setSelected((current) => (current && projectPaths.includes(current) ? current : projectPaths[0] ?? null))
  }, [projectPaths])

  useEffect(() => {
    if (!selected) {
      setList(null)
      setLoading(false)
      setError(null)
      return
    }
    let alive = true
    setLoading(true)
    setError(null)
    void rpc.call('projectMemories.list', { project: selected }).then((found) => {
      if (alive) setList(found)
    }).catch((reason: unknown) => {
      if (!alive) return
      setList(null)
      setError(messageOf(reason))
    }).finally(() => {
      if (alive) setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [rpc, selected, nonce])

  useEffect(() => {
    if (!selected) return
    return rpc.on('projectMemories.changed', ({ project }) => {
      if (project === selected) setNonce((value) => value + 1)
    })
  }, [rpc, selected])

  const save = async (text: string, id: string | null) => {
    if (!selected || busy) return
    setBusy('save')
    setNotice(null)
    try {
      const saved = await rpc.call('projectMemories.save', { project: selected, text, ...(id ? { id } : {}) })
      setList((current) => current ? {
        ...current,
        memories: current.memories.some((memory) => memory.id === saved.id)
          ? current.memories.map((memory) => memory.id === saved.id ? saved : memory)
          : [...current.memories, saved]
      } : current)
      setWriting(null)
      setNotice({ tone: 'ok', message: '已保存，下一次会话启动时生效。' })
    } catch (reason) {
      setNotice({ tone: 'error', message: `保存失败：${messageOf(reason)}` })
    } finally {
      setBusy(null)
    }
  }

  const remove = async (memory: ProjectMemory) => {
    if (busy) return
    setBusy(memory.id)
    try {
      await rpc.call('projectMemories.remove', { id: memory.id })
      setList((current) => current ? { ...current, memories: current.memories.filter((each) => each.id !== memory.id) } : current)
      setNotice({ tone: 'ok', message: '已删除项目记忆。' })
    } catch (reason) {
      setNotice({ tone: 'error', message: `删除失败：${messageOf(reason)}` })
    } finally {
      setBusy(null)
    }
  }

  const clear = async () => {
    if (!selected || busy) return
    setBusy('clear')
    try {
      await rpc.call('projectMemories.clear', { project: selected })
      setList((current) => current ? { ...current, memories: [] } : current)
      setNotice({ tone: 'ok', message: '已清空该项目的共享记忆。' })
    } catch (reason) {
      setNotice({ tone: 'error', message: `清空失败：${messageOf(reason)}` })
    } finally {
      setBusy(null)
    }
  }

  const configure = async (enabled: boolean) => {
    if (!selected || busy) return
    setBusy('configure')
    try {
      await rpc.call('projectMemories.configure', { project: selected, enabled })
      setList((current) => current ? { ...current, enabled } : current)
    } catch (reason) {
      setNotice({ tone: 'error', message: `保存失败：${messageOf(reason)}` })
    } finally {
      setBusy(null)
    }
  }

  const memories = list?.memories ?? []
  const used = memories.reduce((sum, memory) => sum + memory.text.length, 0)
  const form = writing ? (
    <ProjectMemoryForm
      key={writing.id ?? 'new'}
      initial={writing.text}
      editing={writing.id !== null}
      busy={busy === 'save'}
      onCancel={() => setWriting(null)}
      onSave={(text) => void save(text, writing.id)}
    />
  ) : null

  return (
    <div className="memory-body" role="tabpanel" aria-label="项目共享记忆">
      <aside className="memory-side" aria-label="项目">
        <span className="memory-side-title">项目</span>
        {projectPaths.length > 0 ? projectPaths.map((project) => (
          <button
            key={project}
            type="button"
            className="memory-side-item"
            aria-current={project === selected}
            title={project}
            onClick={() => {
              setSelected(project)
              setWriting(null)
              setNotice(null)
            }}
          >
            <span className="memory-side-name">{pathName(project)}</span>
            <span className="memory-side-meta">{project}</span>
          </button>
        )) : <p className="memory-side-note">还没有打开过项目。</p>}
      </aside>
      <div className="memory-main">
        {!selected ? (
          <p className="memory-empty">请选择一个项目。</p>
        ) : (
          <>
            <div className="memory-main-head">
              <div className="memory-title">
                <strong>{pathName(selected)}</strong>
                <span className="memory-subtitle" title={selected}>同项目的所有 Agent 共享，会话启动时自动注入</span>
              </div>
              <div className="memory-switches">
                <label className="memory-switch" title="关闭后保留已有条目，但运行时不注入">
                  <input
                    type="checkbox"
                    checked={list?.enabled ?? false}
                    disabled={!list || busy !== null}
                    onChange={(event) => void configure(event.currentTarget.checked)}
                  />
                  启用共享记忆
                </label>
              </div>
            </div>
            <MemoryNoteLine note={notice} />
            {list?.enabled === false ? <p className="memory-hint">共享记忆已关闭：已有条目保留，但不会注入任何 Agent 会话。</p> : null}
            {error ? (
              <div className="memory-notice" role="alert">
                <span>没能读取项目记忆：{error}</span>
                <button type="button" className="btn small" onClick={() => setNonce((value) => value + 1)}>重试</button>
              </div>
            ) : loading && !list ? (
              <p className="memory-empty">正在读取项目共享记忆…</p>
            ) : list ? (
              <>
                <div className="memory-toolbar">
                  <button type="button" className="btn small" disabled={busy !== null || writing !== null} onClick={() => setWriting({ id: null, text: '' })}>
                    <Icon name="plus" size={12} />
                    添加项目记忆
                  </button>
                  {memories.length > 0 ? (
                    <button
                      type="button"
                      className="btn ghost small"
                      disabled={busy !== null}
                      onClick={() => {
                        void confirmAction({
                          title: `清空「${pathName(selected)}」的项目共享记忆？`,
                          description: `会永久删除 ${memories.length} 条项目记忆，无法恢复。`,
                          confirmLabel: '清空共享记忆',
                          danger: true
                        }).then((confirmed) => { if (confirmed) void clear() })
                      }}
                    >
                      {busy === 'clear' ? '清空中…' : '清空'}
                    </button>
                  ) : null}
                </div>
                {writing?.id === null ? form : null}
                {memories.length === 0 && writing?.id !== null ? (
                  <p className="memory-empty">还没有项目共享记忆。写在这里的规范、命令和踩坑会注入同项目的每个 Agent 会话。</p>
                ) : null}
                {memories.length > 0 ? (
                  <section className="memory-group" aria-label="项目共享条目">
                    <div className="memory-group-head">
                      <strong>共享条目</strong>
                      <span className={`memory-group-cap${used >= MAX_SHARED_PROJECT_MEMORY_CHARS * 0.9 ? ' near' : ''}`}>
                        {used} / {MAX_SHARED_PROJECT_MEMORY_CHARS} 字
                      </span>
                    </div>
                    <ul className="memory-list">
                      {memories.map((memory) => (
                        <li key={memory.id} className="memory-row">
                          {writing?.id === memory.id ? form : (
                            <>
                              <div className="memory-row-body">
                                <p className="memory-text">{memory.text}</p>
                                <p className="memory-row-meta">
                                  <span>项目共享</span>
                                  <time dateTime={new Date(memory.updatedAt).toISOString()} title={timeText(memory.updatedAt)}>
                                    {new Date(memory.updatedAt).toLocaleDateString('zh-CN')}
                                  </time>
                                </p>
                              </div>
                              <div className="memory-row-actions">
                                <button
                                  type="button"
                                  className="tool-btn"
                                  title="编辑"
                                  aria-label={`编辑：${memory.text}`}
                                  disabled={busy !== null}
                                  onClick={() => setWriting({ id: memory.id, text: memory.text })}
                                >
                                  <Icon name="pencil" size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="tool-btn memory-danger"
                                  title="删除"
                                  aria-label={`删除：${memory.text}`}
                                  disabled={busy !== null}
                                  onClick={() => {
                                    void confirmAction({
                                      title: '删除这条项目记忆？',
                                      description: '删除后同项目的 Agent 之后不会再收到它。',
                                      confirmLabel: '删除记忆',
                                      danger: true
                                    }).then((confirmed) => { if (confirmed) void remove(memory) })
                                  }}
                                >
                                  删除
                                </button>
                              </div>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
              </>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}

function ProjectMemoryForm({ initial, editing, busy, onSave, onCancel }: {
  initial: string
  editing: boolean
  busy: boolean
  onSave(text: string): void
  onCancel(): void
}) {
  const [text, setText] = useState(initial)
  const written = text.trim()
  const tooLong = text.length > MAX_MEMORY_CHARS
  // 表单内的校验错误与保存错误共用提示行；保存失败由父组件 notice 展示，这里只拦空值和超长。
  const localProblem = tooLong ? `最多 ${MAX_MEMORY_CHARS} 个字符。` : null
  return (
    <form
      className="memory-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (busy || !written || tooLong) return
        onSave(written)
      }}
    >
      <AutoGrowTextarea
        className="real-input memory-form-text"
        rows={2}
        autoFocus
        value={text}
        disabled={busy}
        placeholder="一句话，例如：集成测试前先启动 docker compose"
        aria-label="项目共享记忆内容"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            if (!busy && written && !tooLong) onSave(written)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (!busy) onCancel()
          }
        }}
      />
      <div className="memory-form-row">
        <span className="memory-form-scope">适用于：当前项目的所有 Agent</span>
        <span className={`memory-count${tooLong ? ' over' : ''}`}>{text.length} / {MAX_MEMORY_CHARS}</span>
        <button type="button" className="btn small" disabled={busy} onClick={onCancel}>取消</button>
        <button type="submit" className="btn primary small" disabled={busy || !written || tooLong}>
          {busy ? '保存中…' : editing ? '保存' : '添加'}
        </button>
      </div>
      {localProblem ? <p className="memory-notice" role="alert">{localProblem}</p> : null}
    </form>
  )
}

export function MemoryPanel({ onClose }: { onClose: () => void }) {
  const rpc = useCore((state) => state.rpc)
  const [tab, setTab] = useState<Tab>('memory')
  const memorySupported = rpc !== null && rpc.features.includes('agent-memory')
  const projectSupported = rpc !== null && rpc.features.includes('project-memory')
  const knowledgeSupported = rpc !== null && rpc.features.includes('knowledge-base')

  // Agent Profile：面板打开时读取一次，归档的 Profile 不展示。
  const [profiles, setProfiles] = useState<AgentProfile[] | null>(null)
  const [profilesLoading, setProfilesLoading] = useState(false)
  const [profilesError, setProfilesError] = useState<string | null>(null)
  const [profileNonce, setProfileNonce] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  // 当前 Profile 的记忆列表与操作状态。
  const [list, setList] = useState<MemoryList | null>(null)
  const [memoryLoading, setMemoryLoading] = useState(false)
  const [memoryError, setMemoryError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [panelNote, setPanelNote] = useState<MemoryNote | null>(null)
  const [configNote, setConfigNote] = useState<MemoryNote | null>(null)
  const [rowNotes, setRowNotes] = useState<Record<string, MemoryNote>>({})
  const [reloadNonce, setReloadNonce] = useState(0)
  // 正在新建（id 为 null）或编辑的条目；同一时间只打开一个表单。
  const [writing, setWriting] = useState<{ id: string | null } | null>(null)

  // 知识库：Obsidian vaults、只读检查结果和逐层展开的目录。
  const [vaults, setVaults] = useState<KnowledgeVault[] | null>(null)
  const [vaultsLoading, setVaultsLoading] = useState(false)
  const [vaultsError, setVaultsError] = useState<string | null>(null)
  const [knowledgeNonce, setKnowledgeNonce] = useState(0)
  const [selectedVault, setSelectedVault] = useState<string | null>(null)
  const [folder, setFolder] = useState<KnowledgeFolder | null>(null)
  const [inspectLoading, setInspectLoading] = useState(false)
  const [inspectError, setInspectError] = useState<string | null>(null)
  const [dirEntries, setDirEntries] = useState<Record<string, DirectoryEntry[]>>({})
  const [expandedDirs, setExpandedDirs] = useState<ReadonlySet<string>>(new Set())
  const [loadingDirs, setLoadingDirs] = useState<ReadonlySet<string>>(new Set())
  const [rootLoading, setRootLoading] = useState(false)
  const [treeError, setTreeError] = useState<string | null>(null)

  useEffect(() => {
    if (!rpc || !memorySupported) return
    let alive = true
    setProfilesLoading(true)
    setProfilesError(null)
    void rpc
      .call('agentProfiles.list', {})
      .then((found) => {
        if (!alive) return
        const usable = found.filter((profile) => profile.archivedAt === null)
        setProfiles(usable)
        setSelectedId((current) =>
          current && usable.some((profile) => profile.id === current) ? current : usable[0]?.id ?? null
        )
      })
      .catch((reason: unknown) => {
        if (!alive) return
        setProfiles(null)
        setProfilesError(messageOf(reason))
      })
      .finally(() => {
        if (alive) setProfilesLoading(false)
      })
    return () => {
      alive = false
    }
  }, [rpc, memorySupported, profileNonce])

  // 切换 Profile 时收起上一次的表单、列表与操作提示，避免把条目写到别的 Agent 上。
  useEffect(() => {
    setList(null)
    setWriting(null)
    setPanelNote(null)
    setConfigNote(null)
    setRowNotes({})
    setMemoryError(null)
  }, [selectedId])

  useEffect(() => {
    if (!rpc || !memorySupported || !selectedId) {
      setList(null)
      setMemoryLoading(false)
      setMemoryError(null)
      return
    }
    let alive = true
    setMemoryLoading(true)
    setMemoryError(null)
    void rpc
      .call('agentMemories.list', { profileId: selectedId })
      .then((found) => {
        if (alive) setList(found)
      })
      .catch((reason: unknown) => {
        if (!alive) return
        setList(null)
        setMemoryError(messageOf(reason))
      })
      .finally(() => {
        if (alive) setMemoryLoading(false)
      })
    return () => {
      alive = false
    }
  }, [rpc, memorySupported, selectedId, reloadNonce])

  // core 里记忆被 Agent 或别的入口改动时重读当前 Profile，列表不会停在旧状态。
  useEffect(() => {
    if (!rpc || !memorySupported || !selectedId) return
    return rpc.on('agentMemories.changed', ({ profileId }) => {
      if (profileId === selectedId) setReloadNonce((value) => value + 1)
    })
  }, [rpc, memorySupported, selectedId])

  // 知识库只在打开对应标签时读取，避免在记忆页多做一次 RPC。
  useEffect(() => {
    if (!rpc || !knowledgeSupported || tab !== 'knowledge') return
    let alive = true
    setVaultsLoading(true)
    setVaultsError(null)
    void rpc
      .call('knowledge.vaults', {})
      .then((found) => {
        if (!alive) return
        setVaults(found)
        setSelectedVault((current) =>
          current && found.some((vault) => vault.path === current) ? current : found[0]?.path ?? null
        )
      })
      .catch((reason: unknown) => {
        if (!alive) return
        setVaults(null)
        setVaultsError(messageOf(reason))
      })
      .finally(() => {
        if (alive) setVaultsLoading(false)
      })
    return () => {
      alive = false
    }
  }, [rpc, knowledgeSupported, tab, knowledgeNonce])

  useEffect(() => {
    if (!rpc || !knowledgeSupported || tab !== 'knowledge' || !selectedVault) {
      setFolder(null)
      setInspectError(null)
      return
    }
    let alive = true
    setFolder(null)
    setInspectLoading(true)
    setInspectError(null)
    void rpc
      .call('knowledge.inspect', { path: selectedVault })
      .then((found) => {
        if (alive) setFolder(found)
      })
      .catch((reason: unknown) => {
        if (!alive) return
        setFolder(null)
        setInspectError(messageOf(reason))
      })
      .finally(() => {
        if (alive) setInspectLoading(false)
      })
    return () => {
      alive = false
    }
  }, [rpc, knowledgeSupported, tab, selectedVault, knowledgeNonce])

  // 换库时目录树从头展开，只列根目录；子目录在用户展开时再读取。
  useEffect(() => {
    setDirEntries({})
    setExpandedDirs(new Set())
    setLoadingDirs(new Set())
    setTreeError(null)
    if (!rpc || !knowledgeSupported || tab !== 'knowledge' || !selectedVault) {
      setRootLoading(false)
      return
    }
    // 固定本次请求的库路径，避免请求返回时用户已切到别的库。
    const vaultPath = selectedVault
    let alive = true
    setRootLoading(true)
    void rpc
      .call('files.list', { roots: [vaultPath], path: vaultPath })
      .then((listing) => {
        if (alive) setDirEntries({ [vaultPath]: listing.entries })
      })
      .catch((reason: unknown) => {
        if (alive) setTreeError(messageOf(reason))
      })
      .finally(() => {
        if (alive) setRootLoading(false)
      })
    return () => {
      alive = false
    }
  }, [rpc, knowledgeSupported, tab, selectedVault, knowledgeNonce])

  // Escape 先收起编辑表单，再关闭面板，和旧壳的逐层退出一致。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (writing) setWriting(null)
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [writing, onClose])

  const selectedProfile = profiles?.find((profile) => profile.id === selectedId) ?? null

  const setRowNote = (id: string, note: MemoryNote | null) => {
    setRowNotes((current) => {
      const next = { ...current }
      if (note) next[id] = note
      else delete next[id]
      return next
    })
  }

  const configure = async (settings: { enabled?: boolean; review?: boolean }) => {
    if (!rpc || !selectedId) return
    setBusy('configure')
    setConfigNote({ tone: 'busy', message: '正在保存记忆设置…' })
    try {
      await rpc.call('agentMemories.configure', { profileId: selectedId, ...settings })
      setList((current) => (current ? { ...current, ...settings } : current))
      setConfigNote({ tone: 'ok', message: '记忆设置已保存' })
    } catch (reason) {
      setConfigNote({ tone: 'error', message: `保存记忆设置失败：${messageOf(reason)}` })
    } finally {
      setBusy(null)
    }
  }

  const accept = async (memory: AgentMemory) => {
    if (!rpc) return
    setBusy(memory.id)
    setRowNote(memory.id, { tone: 'busy', message: '正在接受…' })
    try {
      const accepted = await rpc.call('agentMemories.accept', { id: memory.id })
      setList((current) => (current ? { ...current, memories: withAccepted(current.memories, memory, accepted) } : current))
      setRowNote(memory.id, { tone: 'ok', message: '已接受' })
    } catch (reason) {
      setRowNote(memory.id, { tone: 'error', message: `接受失败：${messageOf(reason)}` })
    } finally {
      setBusy(null)
    }
  }

  const remove = async (memory: AgentMemory) => {
    if (!rpc) return
    setBusy(memory.id)
    setRowNote(memory.id, { tone: 'busy', message: '正在删除…' })
    try {
      await rpc.call('agentMemories.remove', { id: memory.id })
      setList((current) =>
        current ? { ...current, memories: current.memories.filter((each) => each.id !== memory.id) } : current
      )
      setRowNote(memory.id, null)
      setPanelNote({ tone: 'ok', message: '已删除记忆' })
    } catch (reason) {
      setRowNote(memory.id, { tone: 'error', message: `删除失败：${messageOf(reason)}` })
    } finally {
      setBusy(null)
    }
  }

  const clear = async () => {
    if (!rpc || !selectedId || !list) return
    setBusy('clear')
    setPanelNote({ tone: 'busy', message: '正在清空记忆…' })
    try {
      await rpc.call('agentMemories.clear', { profileId: selectedId })
      setList((current) => (current ? { ...current, memories: [] } : current))
      setWriting(null)
      setRowNotes({})
      setPanelNote({ tone: 'ok', message: '已清空全部记忆' })
    } catch (reason) {
      setPanelNote({ tone: 'error', message: `清空失败：${messageOf(reason)}` })
    } finally {
      setBusy(null)
    }
  }

  const savedMemory = (saved: AgentMemory) => {
    setList((current) => {
      if (!current) return current
      const exists = current.memories.some((memory) => memory.id === saved.id)
      return {
        ...current,
        memories: exists
          ? current.memories.map((memory) => (memory.id === saved.id ? saved : memory))
          : [saved, ...current.memories]
      }
    })
    setWriting(null)
    setPanelNote({ tone: 'ok', message: '记忆已保存' })
  }

  const toggleDir = async (entry: DirectoryEntry) => {
    if (!rpc || !selectedVault) return
    const vaultPath = selectedVault
    const path = entry.path
    const wasExpanded = expandedDirs.has(path)
    setExpandedDirs((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
    // 收起时只改展开状态；已经读过的目录不重复请求。
    if (wasExpanded || dirEntries[path]) return
    setLoadingDirs((current) => new Set(current).add(path))
    setTreeError(null)
    try {
      const listing = await rpc.call('files.list', { roots: [vaultPath], path })
      setDirEntries((current) => ({ ...current, [path]: listing.entries }))
    } catch (reason) {
      setTreeError(messageOf(reason))
    } finally {
      setLoadingDirs((current) => {
        const next = new Set(current)
        next.delete(path)
        return next
      })
    }
  }

  const renderTree = (dir: string): ReactNode => {
    const entries = dirEntries[dir]
    if (!entries) return null
    return (
      <ul className="knowledge-tree">
        {entries.map((entry) => {
          if (entry.kind === 'directory') {
            const expanded = expandedDirs.has(entry.path)
            const loading = loadingDirs.has(entry.path)
            return (
              <li key={entry.path}>
                <button
                  type="button"
                  className="knowledge-node"
                  aria-expanded={expanded}
                  title={entry.path}
                  onClick={() => void toggleDir(entry)}
                >
                  <Icon name="chevron" size={10} className={`knowledge-chevron${expanded ? '' : ' collapsed'}`} />
                  <Icon name="folder" size={12} />
                  <span className="knowledge-name">{entry.name}</span>
                </button>
                {loading ? <p className="knowledge-loading">正在读取…</p> : null}
                {expanded ? renderTree(entry.path) : null}
              </li>
            )
          }
          return (
            <li key={entry.path}>
              <div className="knowledge-node static" title={entry.path}>
                <Icon name="file" size={12} />
                <span className="knowledge-name">{entry.name}</span>
                {entry.symlink ? <span className="knowledge-symlink">链接</span> : null}
              </div>
            </li>
          )
        })}
      </ul>
    )
  }

  const memories = list?.memories ?? []
  const pending = memories.filter((memory) => memory.status === 'pending')
  const active = memories.filter((memory) => memory.status === 'active')
  // 条目按作用域分组：先通用，再按首次出现的项目；空组不显示。
  const activeProjects = [...new Set(active.flatMap((memory) => memory.project ?? []))]
  const groups = [null, ...activeProjects].flatMap((project) => {
    const own = active.filter((memory) => memory.project === project)
    return own.length > 0
      ? [{ project, memories: own, used: memoryUse(memories, project), capacity: memoryCapacity(project) }]
      : []
  })

  const row = (connection: RpcConnection, memory: AgentMemory) => {
    const replaced =
      memory.status === 'pending' && memory.replaces
        ? memories.find((each) => each.id === memory.replaces && each.id !== memory.id) ?? null
        : null
    return (
      <li key={memory.id} className="memory-row" data-pending={memory.status === 'pending' || undefined}>
        {writing?.id === memory.id ? (
          <MemoryForm
            rpc={connection}
            profileId={memory.profileId}
            memory={memory}
            scopes={[]}
            onSaved={savedMemory}
            onCancel={() => setWriting(null)}
          />
        ) : (
          <>
            <div className="memory-row-body">
              <p className="memory-text">{memory.text}</p>
              {replaced ? (
                <p className="memory-replaces" title={replaced.text}>
                  接受后替换：{replaced.text}
                </p>
              ) : null}
              {memory.quote ? (
                <p className="memory-quote" title={memory.quote}>
                  依据：「{memory.quote}」
                </p>
              ) : null}
              <p className="memory-row-meta">
                {memory.status === 'pending' ? <span title={memory.project ?? undefined}>{projectLabel(memory.project)}</span> : null}
                <span>{ORIGIN_LABEL[memory.origin]}</span>
                <time dateTime={new Date(memory.updatedAt).toISOString()} title={timeText(memory.updatedAt)}>
                  {new Date(memory.updatedAt).toLocaleDateString('zh-CN')}
                </time>
              </p>
              <MemoryNoteLine note={rowNotes[memory.id]} />
            </div>
            <div className="memory-row-actions">
              {memory.status === 'pending' ? (
                <button type="button" className="btn small primary" disabled={busy !== null} onClick={() => void accept(memory)}>
                  {busy === memory.id ? '接受中…' : '接受'}
                </button>
              ) : (
                <button
                  type="button"
                  className="tool-btn"
                  title="编辑"
                  aria-label={`编辑：${memory.text}`}
                  disabled={busy !== null}
                  onClick={() => setWriting({ id: memory.id })}
                >
                  <Icon name="pencil" size={12} />
                </button>
              )}
              <button
                type="button"
                className="tool-btn memory-danger"
                title="删除"
                aria-label={`删除：${memory.text}`}
                disabled={busy !== null}
                onClick={() => {
                  void confirmAction({
                    title: '删除这条记忆？',
                    description: '删除后这条记忆无法恢复，Agent 之后不会再依据它。',
                    confirmLabel: '删除记忆',
                    danger: true
                  }).then((confirmed) => {
                    if (confirmed) void remove(memory)
                  })
                }}
              >
                删除
              </button>
            </div>
          </>
        )}
      </li>
    )
  }

  const vault = vaults?.find((each) => each.path === selectedVault) ?? null

  return (
    <div
      className="memory-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section className="memory-card" role="dialog" aria-modal="true" aria-labelledby="memory-panel-heading">
        <header className="memory-head">
          <div className="memory-head-copy">
            <strong id="memory-panel-heading">记忆与知识</strong>
            <span>Agent 的长期记忆，以及本机 Obsidian 知识库的只读浏览</span>
          </div>
          <div className="memory-head-actions">
            <div className="memory-tabs" role="tablist" aria-label="记忆与知识视图">
              <button
                type="button"
                role="tab"
                className="memory-tab"
                aria-selected={tab === 'memory'}
                onClick={() => setTab('memory')}
              >
                记忆
              </button>
              {projectSupported ? (
                <button
                  type="button"
                  role="tab"
                  className="memory-tab"
                  aria-selected={tab === 'project'}
                  onClick={() => setTab('project')}
                >
                  项目共享
                </button>
              ) : null}
              <button
                type="button"
                role="tab"
                className="memory-tab"
                aria-selected={tab === 'knowledge'}
                onClick={() => setTab('knowledge')}
              >
                知识库
              </button>
            </div>
            <button type="button" className="icon-btn" title="关闭" aria-label="关闭记忆与知识面板" onClick={onClose}>
              ×
            </button>
          </div>
        </header>

        {!rpc ? (
          <div className="memory-main">
            <p className="memory-notice" role="status">
              core 未连接，无法读取 Agent 记忆或知识库。连接 core 后重新打开此面板。
            </p>
          </div>
        ) : tab === 'project' && projectSupported ? (
          <ProjectMemorySection rpc={rpc} />
        ) : tab === 'memory' ? (
          <div className="memory-body" role="tabpanel" aria-label="Agent 记忆">
            <aside className="memory-side" aria-label="Agent Profile">
              <span className="memory-side-title">Agent Profile</span>
              {profilesLoading ? (
                <p className="memory-side-note">正在读取…</p>
              ) : profilesError ? (
                <p className="memory-side-note" role="alert">
                  读取失败：{profilesError}
                </p>
              ) : profiles === null ? (
                <p className="memory-side-note">正在读取…</p>
              ) : profiles.length > 0 ? (
                profiles.map((profile) => (
                  <button
                    key={profile.id}
                    type="button"
                    className="memory-side-item"
                    aria-current={profile.id === selectedId}
                    onClick={() => setSelectedId(profile.id)}
                  >
                    <span className="memory-side-name">{profile.name}</span>
                    <span className="memory-side-meta">{profile.description || profile.agent}</span>
                  </button>
                ))
              ) : (
                <p className="memory-side-note">没有可用的 Agent Profile。</p>
              )}
            </aside>

            <div className="memory-main">
              {!memorySupported ? (
                <p className="memory-notice" role="status">
                  当前 core 版本不支持 Agent 记忆（agentMemories.*）。升级 core 后再试。
                </p>
              ) : profilesError ? (
                <div className="memory-notice" role="alert">
                  <span>没能读取 Agent Profile：{profilesError}</span>
                  <button type="button" className="btn small" onClick={() => setProfileNonce((value) => value + 1)}>
                    重试
                  </button>
                </div>
              ) : profiles === null ? (
                <p className="memory-empty">正在读取 Agent Profile…</p>
              ) : profiles.length === 0 ? (
                <div className="memory-empty-block">
                  <strong>还没有 Agent Profile</strong>
                  <p>记忆属于具体的 Agent Profile。先创建或选择一个 Agent，再回来管理它的长期记忆。</p>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      window.dispatchEvent(new Event('assay:open-settings'))
                      onClose()
                    }}
                  >
                    打开设置
                  </button>
                </div>
              ) : !selectedId ? (
                <p className="memory-empty">请选择一个 Agent Profile。</p>
              ) : (
                <>
                  <div className="memory-main-head">
                    <div className="memory-title">
                      <strong>{selectedProfile?.name ?? 'Agent'}</strong>
                      <span className="memory-subtitle">
                        {selectedProfile?.description || selectedProfile?.agent || ''}
                      </span>
                    </div>
                    <div className="memory-switches">
                      <label className="memory-switch" title="关闭后已有条目保留，但运行时不读取也不再写入">
                        <input
                          type="checkbox"
                          checked={list?.enabled ?? false}
                          disabled={!list || busy !== null}
                          onChange={(event) => void configure({ enabled: event.currentTarget.checked })}
                        />
                        启用记忆
                      </label>
                      {/* 旧 core 的 list 没有 review 字段，就不显示这个开关。 */}
                      {list?.review !== undefined ? (
                        <label className="memory-switch" title="从对话中提出值得记下的条目，接受后才生效">
                          <input
                            type="checkbox"
                            checked={list.review}
                            disabled={busy !== null}
                            onChange={(event) => void configure({ review: event.currentTarget.checked })}
                          />
                          审核开关
                        </label>
                      ) : null}
                    </div>
                  </div>

                  <MemoryNoteLine note={configNote} />

                  {list?.enabled === false ? (
                    <p className="memory-hint">记忆已关闭：已有条目保留，但它运行时读不到，也不会再写入。</p>
                  ) : null}
                  <MemoryNoteLine note={panelNote} />
                  {memoryError ? (
                    <div className="memory-notice" role="alert">
                      <span>没能读取记忆：{memoryError}</span>
                      <button type="button" className="btn small" onClick={() => setReloadNonce((value) => value + 1)}>
                        重试
                      </button>
                    </div>
                  ) : memoryLoading && !list ? (
                    <p className="memory-empty">正在读取记忆…</p>
                  ) : list ? (
                    <>
                      <div className="memory-toolbar">
                        <button
                          type="button"
                          className="btn small"
                          disabled={writing?.id === null}
                          onClick={() => setWriting({ id: null })}
                        >
                          <Icon name="plus" size={12} />
                          添加记忆
                        </button>
                        {memories.length > 0 ? (
                          <button
                            type="button"
                            className="btn ghost small"
                            disabled={busy !== null}
                            onClick={() => {
                              void confirmAction({
                                title: `清空「${selectedProfile?.name ?? '这个 Agent'}」的全部记忆？`,
                                description: `会永久删除 ${memories.length} 条记忆（含待确认），无法恢复。`,
                                confirmLabel: '清空全部记忆',
                                danger: true
                              }).then((confirmed) => {
                                if (confirmed) void clear()
                              })
                            }}
                          >
                            {busy === 'clear' ? '清空中…' : '清空'}
                          </button>
                        ) : null}
                      </div>

                      {writing?.id === null ? (
                        <MemoryForm
                          rpc={rpc}
                          profileId={selectedId}
                          memory={null}
                          scopes={memoryScopes(memories)}
                          onSaved={savedMemory}
                          onCancel={() => setWriting(null)}
                        />
                      ) : null}

                      {memories.length === 0 && writing?.id !== null ? (
                        <p className="memory-empty">
                          还没有记忆。它在对话里记下的要求和经验会出现在这里，你也可以自己添加。
                        </p>
                      ) : null}

                      {pending.length > 0 ? (
                        <section className="memory-group" aria-label="待确认的记忆">
                          <div className="memory-group-head">
                            <strong>待确认</strong>
                            <span className="memory-group-cap">{pending.length} 条</span>
                          </div>
                          <p className="memory-hint">接受前不会被使用。来自没人看着的运行或自动整理的条目会先放这里。</p>
                          <ul className="memory-list">{pending.map((memory) => row(rpc, memory))}</ul>
                        </section>
                      ) : null}

                      {groups.map((group) => (
                        <section key={group.project ?? EVERYWHERE} className="memory-group">
                          <div className="memory-group-head">
                            <strong title={group.project ?? undefined}>{projectLabel(group.project)}</strong>
                            <span className={`memory-group-cap${group.used >= group.capacity * 0.9 ? ' near' : ''}`}>
                              {group.used} / {group.capacity} 字
                            </span>
                          </div>
                          <ul className="memory-list">{group.memories.map((memory) => row(rpc, memory))}</ul>
                        </section>
                      ))}
                    </>
                  ) : null}
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="memory-body" role="tabpanel" aria-label="知识库">
            <aside className="memory-side" aria-label="Obsidian 库">
              <span className="memory-side-title">Obsidian vaults</span>
              {vaultsLoading ? (
                <p className="memory-side-note">正在读取…</p>
              ) : vaultsError ? (
                <p className="memory-side-note" role="alert">
                  读取失败：{vaultsError}
                </p>
              ) : vaults === null ? (
                <p className="memory-side-note">正在读取…</p>
              ) : vaults.length > 0 ? (
                vaults.map((each) => (
                  <button
                    key={each.path}
                    type="button"
                    className="memory-side-item"
                    aria-current={each.path === selectedVault}
                    title={each.path}
                    onClick={() => setSelectedVault(each.path)}
                  >
                    <span className="memory-side-name">
                      {each.name}
                      {each.open ? <span className="knowledge-open">已打开</span> : null}
                    </span>
                    <span className="memory-side-meta">{each.path}</span>
                  </button>
                ))
              ) : (
                <p className="memory-side-note">没有登记过的 Obsidian 库。</p>
              )}
            </aside>

            <div className="memory-main">
              {!knowledgeSupported ? (
                <p className="memory-notice" role="status">
                  当前 core 版本不支持知识库浏览（knowledge.*）。升级 core 后再试。
                </p>
              ) : vaultsError ? (
                <div className="memory-notice" role="alert">
                  <span>没能读取 Obsidian 库：{vaultsError}</span>
                  <button type="button" className="btn small" onClick={() => setKnowledgeNonce((value) => value + 1)}>
                    重试
                  </button>
                </div>
              ) : vaults === null ? (
                <p className="memory-empty">正在读取 Obsidian 库…</p>
              ) : vaults.length === 0 ? (
                <div className="memory-empty-block">
                  <strong>没有可浏览的 Obsidian 库</strong>
                  <p>
                    这里从 Obsidian 自己的注册表读取它打开过的库。先在 Obsidian 里打开一个库，或确认本机已安装
                    Obsidian 后再打开此面板。
                  </p>
                </div>
              ) : !selectedVault ? (
                <p className="memory-empty">请选择一个知识库。</p>
              ) : (
                <>
                  <div className="memory-main-head">
                    <div className="memory-title">
                      <strong>{vault?.name ?? pathName(selectedVault)}</strong>
                      <span className="memory-subtitle" title={selectedVault}>
                        {selectedVault}
                      </span>
                    </div>
                    <span className="knowledge-readonly-badge">只读</span>
                  </div>

                  {inspectLoading ? (
                    <p className="memory-empty">正在检查文件夹…</p>
                  ) : inspectError ? (
                    <div className="memory-notice" role="alert">
                      <span>无法检查文件夹：{inspectError}</span>
                      <button type="button" className="btn small" onClick={() => setKnowledgeNonce((value) => value + 1)}>
                        重试
                      </button>
                    </div>
                  ) : folder ? (
                    <div className="knowledge-inspect">
                      <span className={`knowledge-badge${folder.vault ? ' ok' : ''}`}>
                        {folder.vault ? 'Obsidian 库（.obsidian 存在）' : '普通文件夹（没有 .obsidian）'}
                      </span>
                      <div className="knowledge-skill-dirs">
                        <span className="memory-label">Agent 技能目录</span>
                        {AGENT_SKILL_DIRS.map((dir) => {
                          const present = folder.skillDirs.includes(dir)
                          return (
                            <span key={dir} className={present ? 'present' : 'absent'}>
                              {present ? '✓' : '—'} {dir}
                            </span>
                          )
                        })}
                      </div>
                    </div>
                  ) : null}

                  <div className="knowledge-tree-head">
                    <span className="memory-label">文件夹结构</span>
                    <span className="knowledge-readonly">仅读取文件名，不读取或写入内容</span>
                  </div>
                  {rootLoading ? (
                    <p className="memory-empty">正在读取目录…</p>
                  ) : treeError ? (
                    <div className="memory-notice" role="alert">
                      <span>无法读取目录结构：{treeError}</span>
                      <button type="button" className="btn small" onClick={() => setKnowledgeNonce((value) => value + 1)}>
                        重试
                      </button>
                    </div>
                  ) : dirEntries[selectedVault] ? (
                    renderTree(selectedVault)
                  ) : (
                    <p className="memory-empty">目录为空。</p>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
