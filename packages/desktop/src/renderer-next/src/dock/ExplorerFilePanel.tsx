import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type UIEvent } from 'react'
import { useCore } from '../core/core'
import { useShell } from '../app/store'
import { useKeybindingLabel } from '../app/keybindings-store'
import { Markdown } from '../ui/Markdown'
import { confirmAction } from '../ui/confirm'
import {
  EMPTY_EXPLORER_TABS,
  fileNameOf,
  patchedFile,
  updateExplorerTabs,
  useExplorerTabs,
  type ExplorerFileTab
} from './file-tabs'
import { closeExplorerFile } from './explorer-files'
import { scrollToLineInElement } from './file-target'
import { diskTextOf, readFileFormat } from './file-format'
import type { CodeEditorHandle } from './CodeEditor'
import { DelimitedPreview } from './DelimitedPreview'
import { delimitedKind } from './delimited'
import { NotebookPreview } from './NotebookPreview'
import {
  forgetFileDraft,
  scheduleFileDraft
} from './explorer-drafts'
import { isMarkdownPath, showsCodeViewer } from './code-preview'
import { useCodeWrap } from '../ui/code-wrap'
import './explorer.css'

// 只读预览和编辑共用一块懒加载的 CodeMirror；打开普通文件时仍按需加载，不拖慢文件树。
const CodeEditor = lazy(() =>
  import('./CodeEditor').then((module) => ({ default: module.CodeEditor }))
)

// 只读预览里不需要保存/草稿回调，固定引用避免每次渲染都让 CodeEditor 重新比对 props。
const NOOP = () => {}

// 右栏动态文件页签的内容区：只显示当前文件，占满整个右栏；打开的文件标签在顶部页签栏里关闭。
export function ExplorerFilePanel({
  conversationId,
  root,
  path
}: {
  conversationId: string
  root: string
  path: string
}) {
  const rpc = useCore((state) => state.rpc)
  const insertComposer = useShell((state) => state.insertComposer)
  const tabsState = useExplorerTabs((state) => state[conversationId] ?? EMPTY_EXPLORER_TABS)
  const [error, setError] = useState<string | null>(null)
  const [savingPath, setSavingPath] = useState<string | null>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const codeEditor = useRef<CodeEditorHandle>(null)
  const [wrap, setWrap] = useCodeWrap()
  // 只读代码预览默认不换行，宽度不够时横向滚动，和编辑器保持一致。
  const [previewWrap, setPreviewWrap] = useState(false)
  // 同一帧内连按 Ctrl+S 时 savingPath 还没重渲染，用 ref 挡住重复写入。
  const savingRef = useRef(false)
  // 轮询文件 mtime 时避免上一轮还没结束就开下一轮。
  const pollingRef = useRef(false)

  const tabs = tabsState.tabs
  const active = tabs.find((tab) => tab.path === path) ?? null
  const activePath = active?.path ?? null
  const saveShortcut = useKeybindingLabel('save-file')
  const editing = active?.editing ?? false
  const binaryKind = active?.binary?.kind ?? null
  const activeText = active?.text ?? ''
  const markdown = active ? isMarkdownPath(active.path) : false
  const delimited = active ? delimitedKind(active.path) : null
  const notebook = active ? /\.ipynb$/i.test(active.path) : false
  const codeViewer = active ? showsCodeViewer(active) : false

  useEffect(() => {
    setError(null)
  }, [path])

  // 切换标签后恢复该标签的阅读位置；依赖只取路径和展示模式，滚动时更新 scrollTop 不会触发重置。
  useLayoutEffect(() => {
    const element = previewRef.current?.querySelector<HTMLElement>('[data-scroll]')
    if (!element) return
    element.scrollTop = active?.scrollTop ?? 0
    element.scrollLeft = active?.scrollLeft ?? 0
  }, [activePath, editing, active?.source, binaryKind])

  const clearTarget = useCallback(
    (targetPath: string) => {
      updateExplorerTabs(conversationId, (state) =>
        patchedFile(state, targetPath, { targetLine: undefined, targetCol: undefined })
      )
    },
    [conversationId]
  )

  // 打开文件后定位到请求的行：
  // - 编辑态/只读代码预览：CodeEditor 自己按 line/col 滚动；
  // - 其余预览态：按渲染后的文本节点滚到目标行，Markdown 行号对不上时退回按比例滚动。
  const targetLine = active?.targetLine
  const targetCol = active?.targetCol
  useEffect(() => {
    if (!activePath || targetLine === undefined) return
    if (binaryKind) {
      clearTarget(activePath)
      return
    }
    if (editing || codeViewer) return
    const frame = requestAnimationFrame(() => {
      const host = previewRef.current
      if (!host) return
      const scroller = host.querySelector<HTMLElement>('[data-scroll]')
      if (scroller) scrollToLineInElement(scroller, activeText, targetLine, targetCol ?? 1)
      // 在滚动完成后再清空请求；提前 setState 会让 effect 清理取消掉这一帧。
      clearTarget(activePath)
    })
    return () => cancelAnimationFrame(frame)
  }, [activePath, activeText, editing, codeViewer, binaryKind, targetLine, targetCol, clearTarget])

  // 草稿恢复、磁盘重载等提示展示几秒后自动收起。
  const notice = active?.notice
  useEffect(() => {
    if (!activePath || !notice) return
    const timer = window.setTimeout(() => {
      updateExplorerTabs(conversationId, (state) =>
        patchedFile(state, activePath, { notice: undefined })
      )
    }, 4000)
    return () => window.clearTimeout(timer)
  }, [activePath, notice, conversationId])

  const saveScroll = (event: UIEvent<HTMLElement>) => {
    const current = active?.path
    if (!current) return
    const { scrollTop, scrollLeft } = event.currentTarget
    updateExplorerTabs(conversationId, (state) => patchedFile(state, current, { scrollTop, scrollLeft }))
  }

  const startEditing = (tab: ExplorerFileTab) => {
    forgetFileDraft(conversationId, tab.path)
    updateExplorerTabs(conversationId, (state) =>
      patchedFile(state, tab.path, {
        draft: tab.text,
        editing: true,
        dirty: false,
        baseText: tab.baseText ?? tab.text,
        baseMtimeMs: tab.baseMtimeMs ?? tab.mtimeMs
      })
    )
    setError(null)
  }

  const cancelEditing = (tab: ExplorerFileTab) => {
    // 取消等于放弃这次草稿，回到磁盘上的内容；切换标签不会走到这里，草稿仍会保留。
    forgetFileDraft(conversationId, tab.path)
    updateExplorerTabs(conversationId, (state) =>
      patchedFile(state, tab.path, { draft: tab.text, editing: false, dirty: false })
    )
  }

  const updateDraft = (draftPath: string, draft: string) => {
    updateExplorerTabs(conversationId, (state) => {
      const current = state.tabs.find((tab) => tab.path === draftPath)
      return current
        ? patchedFile(state, draftPath, { draft, dirty: draft !== current.text })
        : state
    })
    const current = useExplorerTabs
      .getState()
      [conversationId]?.tabs.find((tab) => tab.path === draftPath)
    if (!current) return
    if (draft !== current.text) {
      scheduleFileDraft({
        conversationId,
        path: draftPath,
        text: draft,
        base: current.baseText ?? current.text,
        mtimeMs: current.baseMtimeMs ?? current.mtimeMs,
        bom: current.bom,
        lineEnding: current.lineEnding
      })
    } else {
      forgetFileDraft(conversationId, draftPath)
    }
  }

  const save = async (tab: ExplorerFileTab, force = false, override?: string) => {
    if (!rpc || !conversationId || savingRef.current || tab.missing) return
    const text = override ?? tab.draft
    // 编辑器里是 LF；写回磁盘时恢复打开时的 CRLF 和 BOM。
    const diskText = diskTextOf({ draft: text, bom: tab.bom, lineEnding: tab.lineEnding })
    const applySaved = (mtimeMs: number) => {
      updateExplorerTabs(conversationId, (state) => {
        // 保存请求期间用户可能又改了草稿：只把磁盘基线推进到刚写入的 text，草稿保持最新。
        const current = state.tabs.find((each) => each.path === tab.path)
        const dirty = Boolean(current && current.draft !== text)
        return patchedFile(state, tab.path, {
          text,
          mtimeMs,
          dirty,
          editing: dirty,
          diskChanged: false,
          missing: false,
          baseText: text,
          baseMtimeMs: mtimeMs
        })
      })
      const latest = useExplorerTabs
        .getState()
        [conversationId]?.tabs.find((each) => each.path === tab.path)
      if (latest && latest.draft !== text) {
        // 保存期间又输入了：草稿记录以刚落盘的 text 为新基线。
        scheduleFileDraft({
          conversationId,
          path: tab.path,
          text: latest.draft,
          base: text,
          mtimeMs,
          bom: latest.bom,
          lineEnding: latest.lineEnding
        })
      } else {
        forgetFileDraft(conversationId, tab.path)
      }
    }
    savingRef.current = true
    setSavingPath(tab.path)
    setError(null)
    try {
      // 恢复的旧草稿或 watcher 已标出磁盘变化：先确认，避免静默覆盖对方修改。
      let overwrite = force
      if (!overwrite && tab.diskChanged) {
        const confirmed = await confirmAction({
          title: '覆盖磁盘上的文件？',
          description: '文件已在磁盘上被修改。用当前草稿覆盖后，对方的修改会丢失，且无法恢复。',
          confirmLabel: '覆盖并保存',
          danger: true
        })
        if (!confirmed) {
          setError('文件已在磁盘上修改；这次没有保存。')
          return
        }
        overwrite = true
      }
      const result = await rpc.call('files.write', {
        conversationId,
        path: tab.path,
        text: diskText,
        expectedMtimeMs: overwrite ? null : tab.mtimeMs
      })
      if (result.kind === 'saved') {
        applySaved(result.mtimeMs)
        return
      }
      // 用户已经在上方提示里选择覆盖时不再追问第二次。
      if (overwrite) {
        setError('保存失败：文件已被删除，或仍在被其他程序修改。')
        return
      }
      // 文件在编辑期间被别的程序改过：先确认是否覆盖，确认后不再带旧 mtime 重写一次。
      // 这与旧壳的「覆盖」入口一致，避免唯一一份未保存草稿只能丢弃。
      const confirmed = await confirmAction({
        title: '覆盖磁盘上的文件？',
        description: '文件已被其他程序修改。用当前草稿覆盖后，对方的修改会丢失，且无法恢复。',
        confirmLabel: '覆盖并保存',
        danger: true
      })
      if (!confirmed) {
        setError('文件已被其他程序修改；这次没有保存。')
        return
      }
      const overwritten = await rpc.call('files.write', {
        conversationId,
        path: tab.path,
        text: diskText,
        expectedMtimeMs: null
      })
      if (overwritten.kind === 'saved') applySaved(overwritten.mtimeMs)
      else setError('保存失败：文件已被删除，或仍在被其他程序修改。')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      savingRef.current = false
      setSavingPath(null)
    }
  }

  // 重新从磁盘读取一个标签。有草稿时必须由用户明确确认；自动轮询只处理干净标签。
  const reloadFromDisk = useCallback(async (tab: ExplorerFileTab, confirmDirty = false): Promise<boolean> => {
    if (!rpc || !conversationId) return false
    if (tab.dirty) {
      if (!confirmDirty) return false
      const confirmed = await confirmAction({
        title: '重新加载磁盘上的文件？',
        description: '未保存的修改会丢失，无法恢复。',
        confirmLabel: '丢弃修改并重新加载',
        danger: true
      })
      if (!confirmed) return false
    }
    try {
      setError(null)
      const read = await rpc.call('files.read', { conversationId, path: tab.path })
      if (read.kind !== 'text') {
        setError(`无法重新加载 ${fileNameOf(tab.path)}：${read.reason}`)
        return false
      }
      // 读取期间用户可能刚开始输入：自动重载遇到新草稿就放弃，交给下一轮提示。
      const latest = useExplorerTabs
        .getState()
        [conversationId]?.tabs.find((each) => each.path === tab.path)
      if (!latest || (latest.dirty && !confirmDirty)) return false
      const formatted = readFileFormat(read.text, read)
      updateExplorerTabs(conversationId, (state) =>
        patchedFile(state, tab.path, {
          text: formatted.text,
          draft: formatted.text,
          mtimeMs: read.mtimeMs ?? null,
          dirty: false,
          bom: formatted.bom,
          lineEnding: formatted.lineEnding,
          mixedLineEndings: formatted.mixedLineEndings,
          diskChanged: false,
          missing: false,
          baseText: formatted.text,
          baseMtimeMs: read.mtimeMs ?? null,
          resetToken: (latest.resetToken ?? 0) + 1,
          notice: '已从磁盘重新加载'
        })
      )
      forgetFileDraft(conversationId, tab.path)
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      return false
    }
  }, [rpc, conversationId])

  // 打开中的文本标签每 2.5 秒查一次 mtime：干净标签自动重载，有草稿的只提示，绝不静默覆盖。
  useEffect(() => {
    if (!rpc || !conversationId || !rpc.features.includes('file-stat')) return
    let disposed = false
    const check = async () => {
      if (disposed || pollingRef.current || savingRef.current) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      const current = useExplorerTabs.getState()[conversationId]?.tabs ?? []
      const watched = current.filter((tab) => !tab.binary && tab.mtimeMs !== null)
      if (!watched.length) return
      pollingRef.current = true
      try {
        for (const snapshot of watched) {
          if (disposed) return
          const info = await rpc
            .call('files.stat', { conversationId, path: snapshot.path })
            .catch(() => null)
          if (disposed || !info) continue
          const latest = useExplorerTabs.getState()[conversationId]?.tabs.find(
            (tab) => tab.path === snapshot.path
          )
          if (!latest) continue
          if (info.kind !== 'file' || info.mtimeMs === null) {
            if (!latest.missing) {
              updateExplorerTabs(conversationId, (state) =>
                patchedFile(state, latest.path, { missing: true, diskChanged: true })
              )
            }
            continue
          }
          if (info.mtimeMs === latest.mtimeMs) {
            if (latest.missing || latest.diskChanged) {
              updateExplorerTabs(conversationId, (state) =>
                patchedFile(state, latest.path, { missing: false, diskChanged: false })
              )
            }
            continue
          }
          if (latest.dirty) {
            if (!latest.diskChanged && !latest.missing) {
              updateExplorerTabs(conversationId, (state) =>
                patchedFile(state, latest.path, { diskChanged: true })
              )
            }
            continue
          }
          await reloadFromDisk(latest)
        }
      } finally {
        pollingRef.current = false
      }
    }
    const timer = window.setInterval(() => void check(), 2500)
    const focus = () => void check()
    const visibility = () => {
      if (document.visibilityState === 'visible') void check()
    }
    window.addEventListener('focus', focus)
    document.addEventListener('visibilitychange', visibility)
    void check()
    return () => {
      disposed = true
      window.clearInterval(timer)
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [rpc, conversationId, reloadFromDisk])

  if (!active) return null

  return (
    <div className="explorer-preview" ref={previewRef}>
      <div className="explorer-preview-head">
        <span className="mono" title={active.path}>{fileNameOf(active.path)}</span>
        {active.binary ? null : active.editing ? (
          <>
            <button
              type="button"
              className="btn small ghost"
              title="查找文件内容"
              onClick={() => codeEditor.current?.search()}
            >
              查找
            </button>
            <button
              type="button"
              className="btn small ghost"
              aria-pressed={wrap}
              title={wrap ? '关闭自动换行' : '自动换行'}
              onClick={() => setWrap(!wrap)}
            >
              换行
            </button>
            <button
              type="button"
              className="btn small primary"
              title={saveShortcut ? `保存（${saveShortcut}）` : '保存'}
              disabled={savingPath === active.path || active.missing}
              onClick={() => void save(active)}
            >
              {savingPath === active.path ? '保存中…' : '保存'}
            </button>
            <button type="button" className="btn small ghost" disabled={savingPath === active.path} onClick={() => cancelEditing(active)}>
              取消
            </button>
          </>
        ) : (
          <>
            {markdown || delimited || notebook ? (
              <button
                type="button"
                className="btn small"
                aria-pressed={active.source}
                onClick={() => updateExplorerTabs(conversationId, (state) => patchedFile(state, active.path, { source: !active.source }))}
              >
                {active.source ? '预览' : '原文'}
              </button>
            ) : null}
            {codeViewer ? (
              <>
                <button
                  type="button"
                  className="btn small ghost"
                  title="查找文件内容"
                  onClick={() => codeEditor.current?.search()}
                >
                  查找
                </button>
                <button
                  type="button"
                  className="btn small ghost"
                  aria-pressed={previewWrap}
                  title={previewWrap ? '关闭自动换行' : '自动换行'}
                  onClick={() => setPreviewWrap((value) => !value)}
                >
                  换行
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="btn small ghost"
              onClick={() => {
                const selected = window.getSelection()?.toString().trim() ?? ''
                insertComposer(
                  [
                    `文件：${active.path}`,
                    selected ? `选中内容：\n${selected}` : '',
                    '请基于这个文件继续处理。'
                  ]
                    .filter(Boolean)
                    .join('\n\n')
                )
              }}
            >
              交给 Agent
            </button>
            <button type="button" className="btn small" disabled={active.missing} onClick={() => startEditing(active)}>
              编辑
            </button>
          </>
        )}
      </div>
      {error ? <div className="note real-error explorer-file-error">{error}</div> : null}
      {active.diskChanged || active.missing ? (
        <div className="explorer-disk-warning" role="alert">
          <span>
            {active.missing
              ? '文件已在磁盘上被删除。'
              : '文件已在磁盘上被修改，当前草稿不会自动覆盖它。'}
          </span>
          <span className="explorer-disk-actions">
            {!active.missing ? (
              <button type="button" onClick={() => void reloadFromDisk(active, true)}>
                重新加载
              </button>
            ) : null}
            {!active.missing && active.dirty ? (
              <button type="button" className="is-danger" onClick={() => void save(active, true)}>
                用我的内容覆盖
              </button>
            ) : null}
            {active.missing ? (
              <button type="button" onClick={() => void closeExplorerFile(conversationId, active.path, root)}>
                关闭标签
              </button>
            ) : null}
          </span>
        </div>
      ) : null}
      {active.notice ? (
        <div className="explorer-disk-notice" role="status">
          <span>{active.notice}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => updateExplorerTabs(conversationId, (state) => patchedFile(state, active.path, { notice: undefined }))}
          >
            ×
          </button>
        </div>
      ) : null}
      {active.mixedLineEndings && active.editing ? (
        <div className="explorer-mixed-note">
          这个文件混用了 CRLF 和 LF；保存会统一为 {active.lineEnding === 'crlf' ? 'CRLF' : 'LF'}。
        </div>
      ) : null}
      {active.binary ? (
        active.binary.kind === 'media' ? (
          active.binary.mime.startsWith('audio/') ? (
            <audio
              key={active.path}
              className="explorer-media"
              controls
              src={`data:${active.binary.mime};base64,${active.binary.data}`}
            />
          ) : (
            <video
              key={active.path}
              className="explorer-media"
              controls
              preload="metadata"
              src={`data:${active.binary.mime};base64,${active.binary.data}`}
            />
          )
        ) : active.binary.kind === 'document' ? (
          <iframe key={active.path} className="explorer-pdf" sandbox="" srcDoc={active.binary.html} title={fileNameOf(active.path)} />
        ) : active.binary.kind === 'image' ? (
          <img key={active.path} className="explorer-image" src={`data:${active.binary.mime};base64,${active.binary.data}`} alt={fileNameOf(active.path)} />
        ) : active.binary.kind === 'pdf' ? (
          <iframe key={active.path} className="explorer-pdf" src={`data:${active.binary.mime};base64,${active.binary.data}`} title={fileNameOf(active.path)} />
        ) : (
          <div className="explorer-media-unavailable">无法预览这个文件：{active.binary.reason}</div>
        )
      ) : active.editing ? (
        <div
          key={`${active.path}:${active.resetToken ?? 0}`}
          className="explorer-editor-host"
        >
          <Suspense fallback={<div className="explorer-editor-loading">正在准备编辑器…</div>}>
            <CodeEditor
              ref={codeEditor}
              path={active.path}
              text={active.draft}
              wrap={wrap}
              line={active.targetLine ?? null}
              col={active.targetCol ?? null}
              scrollTop={active.scrollTop}
              scrollLeft={active.scrollLeft}
              onChange={(draft) => updateDraft(active.path, draft)}
              onSave={(text) => void save(active, false, text)}
              onLineRevealed={() => clearTarget(active.path)}
              onScroll={(scrollTop, scrollLeft) =>
                updateExplorerTabs(conversationId, (state) =>
                  patchedFile(state, active.path, { scrollTop, scrollLeft })
                )
              }
            />
          </Suspense>
        </div>
      ) : notebook && !active.source ? (
        <NotebookPreview
          key={active.path}
          path={active.path}
          text={active.text}
          onScroll={saveScroll}
        />
      ) : delimited && !active.source ? (
        <DelimitedPreview
          key={active.path}
          path={active.path}
          text={active.text}
          onScroll={saveScroll}
        />
      ) : markdown && !active.source ? (
        <div key={active.path} data-scroll data-doc className="explorer-markdown markdown" onScroll={saveScroll}>
          <Markdown text={active.text} filePath={active.path} />
        </div>
      ) : codeViewer ? (
        <div
          key={`${active.path}:${active.resetToken ?? 0}`}
          className="explorer-editor-host explorer-code-preview"
        >
          <Suspense fallback={<div className="explorer-editor-loading">正在加载预览…</div>}>
            <CodeEditor
              ref={codeEditor}
              readOnly
              path={active.path}
              text={active.text}
              wrap={previewWrap}
              line={active.targetLine ?? null}
              col={active.targetCol ?? null}
              scrollTop={active.scrollTop}
              scrollLeft={active.scrollLeft}
              onChange={NOOP}
              onSave={NOOP}
              onLineRevealed={() => clearTarget(active.path)}
              onScroll={(scrollTop, scrollLeft) =>
                updateExplorerTabs(conversationId, (state) =>
                  patchedFile(state, active.path, { scrollTop, scrollLeft })
                )
              }
            />
          </Suspense>
        </div>
      ) : (
        <pre key={active.path} data-scroll onScroll={saveScroll}>{active.text}</pre>
      )}
    </div>
  )
}
