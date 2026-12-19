import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RpcConnection, Terminal, TerminalCommand } from '@antumi/protocol'
import { useCore } from '../core/core'
import { Icon } from '../ui/Icon'
import {
  commandTitle,
  offeredCommands,
  terminalProject
} from './terminal-commands'
import { terminalSelection, typeIntoTerminal } from './terminal-registry'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'

type Draft = {
  id?: string
  label: string
  command: string
  run: boolean
  projectPath: string | null
}

function projectName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

/**
 * 终端工具栏里的“保存命令”菜单：项目/全局命令、搜索、运行或仅插入、编辑和删除。
 * 命令通过 xterm 的 paste 进入当前 shell，多行命令不会逐行自动执行。
 */
export function TerminalCommandsMenu({
  rpc,
  terminal,
  x,
  y,
  anchor,
  onClose
}: {
  rpc: RpcConnection
  terminal: Terminal
  x: number
  y: number
  anchor?: HTMLElement | null
  onClose: () => void
}) {
  const tasks = useCore((state) => state.tasks)
  const conversations = useCore((state) => state.conversations)
  const menu = useRef<HTMLDivElement>(null)
  const [commands, setCommands] = useState<TerminalCommand[]>([])
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)

  const reload = async () => {
    try {
      setCommands(await rpc.call('terminalCommands.list', {}))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let disposed = false
    void reload()
    const off = rpc.on('terminalCommands.changed', ({ commands: next }) => {
      if (!disposed) setCommands(next)
    })
    return () => {
      disposed = true
      off()
    }
    // reload is stable enough for one open; the menu remounts each time it is reopened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc])

  useEffect(() => {
    const pointer = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return
      if (menu.current?.contains(event.target)) return
      if (anchor?.contains(event.target)) return
      onClose()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('pointerdown', pointer, true)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', pointer, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [onClose, anchor])

  const project = terminalProject(terminal.cwd, tasks)
  const knownProject =
    tasks.some((task) => task.repos.some((repo) => repo.path === project)) ||
    conversations.some((conversation) => conversation.projectPaths.includes(project))
  const offered = offeredCommands(commands, project, query)
  const all = [...offered.project, ...offered.global]
  const offeredProjects = [
    ...new Set(
      offered.project
        .map((command) => command.projectPath)
        .filter((path): path is string => path !== null)
    )
  ]
  const projectLabel = offeredProjects.length === 1 ? projectName(offeredProjects[0]!) : '当前项目'

  const send = (command: TerminalCommand) => {
    try {
      if (!typeIntoTerminal(terminal.sessionId, command.command, command.run)) {
        setError('终端还没有准备好，请稍后再试。')
        return
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      return
    }
    onClose()
  }

  const startAdd = () => {
    setDraft({
      label: '',
      command: terminalSelection(terminal.sessionId).trim(),
      run: true,
      projectPath: knownProject ? project : null
    })
    setConfirmingId(null)
    setError(null)
  }

  const startEdit = (command: TerminalCommand) => {
    setDraft({
      id: command.id,
      label: command.label,
      command: command.command,
      run: command.run,
      projectPath: command.projectPath
    })
    setConfirmingId(null)
    setError(null)
  }

  const save = async () => {
    if (!draft) return
    const command = draft.command.trim()
    if (!command) {
      setError('命令不能为空。')
      return
    }
    try {
      await rpc.call('terminalCommands.save', {
        ...(draft.id ? { id: draft.id } : {}),
        label: draft.label.trim(),
        command,
        run: draft.run,
        projectPath: draft.projectPath
      })
      setDraft(null)
      setError(null)
      await reload()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const remove = async (command: TerminalCommand) => {
    if (confirmingId !== command.id) {
      // 菜单里不弹确认框：第一次点标红，第二次才删。
      setConfirmingId(command.id)
      return
    }
    try {
      await rpc.call('terminalCommands.delete', { id: command.id })
      setConfirmingId(null)
      if (draft?.id === command.id) setDraft(null)
      await reload()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const left = Math.max(4, Math.min(x, window.innerWidth - 348))
  const top = Math.max(4, Math.min(y, window.innerHeight - 470))
  const rows = (list: TerminalCommand[]) =>
    list.map((command) => (
      <div className="terminal-command-row" key={command.id}>
        <button
          type="button"
          className="terminal-command-send"
          title={command.run ? `运行：${command.command}` : `插入：${command.command}`}
          onClick={() => send(command)}
        >
          <span className="terminal-command-title">
            {commandTitle(command)}
            {!command.run ? <span className="terminal-command-tag">仅插入</span> : null}
          </span>
          {command.label && command.label !== command.command ? (
            <span className="terminal-command-text mono">{command.command}</span>
          ) : null}
        </button>
        <button
          type="button"
          className="terminal-command-action"
          title="编辑"
          aria-label={`编辑「${commandTitle(command)}」`}
          onClick={() => startEdit(command)}
        >
          <Icon name="pencil" size={10} />
        </button>
        <button
          type="button"
          className="terminal-command-action"
          data-confirming={confirmingId === command.id || undefined}
          title={confirmingId === command.id ? '再点一次删除' : '删除'}
          aria-label={`删除「${commandTitle(command)}」`}
          onClick={() => void remove(command)}
        >
          ×
        </button>
      </div>
    ))

  return createPortal(
    <div
      ref={menu}
      className="terminal-commands-menu"
      role="dialog"
      aria-label="保存的终端命令"
      style={{ left, top }}
    >
      <div className="terminal-commands-head">
        <span>保存的命令</span>
        <button type="button" className="terminal-commands-close" title="关闭" aria-label="关闭" onClick={onClose}>
          ×
        </button>
      </div>
      {draft ? (
        <form
          className="terminal-command-form"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <label>
            <span>命令</span>
            <AutoGrowTextarea
              value={draft.command}
              onChange={(event) => setDraft({ ...draft, command: event.target.value })}
              rows={3}
              autoFocus
              spellCheck={false}
              placeholder="例如 pnpm dev"
            />
          </label>
          <label>
            <span>名称（可选）</span>
            <input
              value={draft.label}
              onChange={(event) => setDraft({ ...draft, label: event.target.value })}
              maxLength={80}
              placeholder="例如 启动开发服务器"
            />
          </label>
          <label className="terminal-command-run">
            <input
              type="checkbox"
              checked={draft.run}
              onChange={(event) => setDraft({ ...draft, run: event.target.checked })}
            />
            <span>直接运行</span>
            <small>{draft.run ? '按 Enter 执行' : '只插入命令行，检查后再按 Enter'}</small>
          </label>
          {knownProject ? (
            <div className="terminal-command-scope" role="group" aria-label="适用范围">
              <button
                type="button"
                aria-pressed={draft.projectPath === null}
                onClick={() => setDraft({ ...draft, projectPath: null })}
              >
                所有终端
              </button>
              <button
                type="button"
                aria-pressed={draft.projectPath !== null}
                title={project}
                onClick={() => setDraft({ ...draft, projectPath: project })}
              >
                仅当前项目
              </button>
            </div>
          ) : null}
          <div className="terminal-command-buttons">
            <button type="button" className="btn small ghost" onClick={() => setDraft(null)}>
              取消
            </button>
            <button type="submit" className="btn small" disabled={!draft.command.trim()}>
              保存
            </button>
          </div>
        </form>
      ) : (
        <>
          <input
            className="terminal-commands-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              if (all[0]) send(all[0])
            }}
            placeholder="搜索命令，Enter 运行第一条"
            aria-label="搜索保存的命令"
            spellCheck={false}
          />
          <div className="terminal-commands-list">
            {offered.project.length ? (
              <>
                <div className="terminal-commands-label">{projectLabel}</div>
                {rows(offered.project)}
              </>
            ) : null}
            {offered.global.length ? (
              <>
                {offered.project.length ? <div className="terminal-commands-label">所有终端</div> : null}
                {rows(offered.global)}
              </>
            ) : null}
            {!loading && !all.length ? (
              <div className="terminal-commands-empty">
                {query.trim() ? '没有匹配的命令。' : '还没有保存的命令。'}
              </div>
            ) : null}
          </div>
          <div className="terminal-commands-foot">
            <button type="button" className="terminal-command-add" onClick={startAdd}>
              <Icon name="plus" size={11} /> 添加命令
            </button>
            <span className="terminal-commands-hint">选中终端文字可作为命令模板</span>
          </div>
        </>
      )}
      {error ? <div className="terminal-commands-error">{error}</div> : null}
    </div>,
    document.body
  )
}
