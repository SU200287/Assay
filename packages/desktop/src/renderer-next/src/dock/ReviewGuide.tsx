import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangedFile, FileDiff, TaskCheck } from '@antumi/protocol'
import './review-guide.css'

// 导览里的文件条目：在 ChangedFile 之上补上所属仓库路径，点击时才能复用 openDiff。
export type ReviewGuideFile = Readonly<ChangedFile & { project: string }>

// 点击 hunk/行时传给 diff 的定位：新增行给 newNo，删除行只有 oldNo。
// 文件级点击不带定位，仍只打开整个文件。
export type ReviewFocus = { newNo: number | null; oldNo: number | null }

type GuideLineTone = 'add' | 'del' | 'ctx'
type GuideLine = { text: string; tone: GuideLineTone; oldNo: number | null; newNo: number | null }
type GuideHunk = { header: string; lines: GuideLine[] }
type DiffState =
  | { status: 'loading' }
  | { status: 'ready'; diff: FileDiff; hunks: GuideHunk[] }
  | { status: 'error' }

const kindLabel: Record<ChangedFile['kind'], string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  renamed: '重命名',
  untracked: '未跟踪'
}

const checkLabel: Record<TaskCheck['status'], string> = {
  passed: '通过',
  failed: '失败',
  stopped: '已停止',
  stale: '已过期'
}

// 进入导览时自动读取的文件数；再多就等用户展开，避免一次并发太多 diff 请求。
const AUTO_HUNK_FILES = 5

// 统一 diff 的每个 hunk 都以 @@ 开头；只解析 hunk 内部的行，文件头不进入导览。
function parseHunks(text: string): GuideHunk[] {
  const hunks: GuideHunk[] = []
  let current: GuideHunk | null = null
  let oldNo = 0
  let newNo = 0
  for (const line of text.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (header) {
      oldNo = Number(header[1]) - 1
      newNo = Number(header[2]) - 1
      current = { header: line, lines: [] }
      hunks.push(current)
      continue
    }
    // hunk 之前是 diff --git / index 等文件级信息，导览已经按文件分组，不再重复。
    if (!current) continue
    // 末尾空行和 “\ No newline at end of file” 不是可阅读的代码行。
    if (line === '' || line.startsWith('\\')) continue
    const prefix = line[0]
    const tone: GuideLineTone = prefix === '+' ? 'add' : prefix === '-' ? 'del' : 'ctx'
    current.lines.push({
      text: line,
      tone,
      oldNo: tone === 'add' ? null : ++oldNo,
      newNo: tone === 'del' ? null : ++newNo
    })
  }
  return hunks
}

// 阅读顺序是确定性的：先源码，再看配置、文档、测试，删除的文件最后；同类中改动量大的先看。
function readingRank(file: ReviewGuideFile): number {
  if (file.kind === 'deleted') return 5
  if (/(^|\/)(__tests__|tests?|spec)\//i.test(file.path) || /\.(test|spec)\.[^/]+$/i.test(file.path)) return 4
  if (/\.(md|mdx|rst|txt)$/i.test(file.path) || /(^|\/)docs?\//i.test(file.path)) return 3
  if (/(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|tsconfig[^/]*\.json|[^/]+\.config\.[^/]+)$/i.test(file.path)) return 2
  return 1
}

function fileKey(file: ReviewGuideFile): string {
  return `${file.project}\u0000${file.path}`
}

function changeSize(file: ReviewGuideFile): number {
  return (file.additions ?? 0) + (file.deletions ?? 0)
}

// hunk 头部没有自己的行号，取第一个真实改动行；纯上下文 hunk 退回第一行。
function hunkFocus(hunk: GuideHunk): ReviewFocus | undefined {
  const line = hunk.lines.find((each) => each.tone !== 'ctx') ?? hunk.lines[0]
  if (!line || (line.newNo === null && line.oldNo === null)) return undefined
  return { newNo: line.newNo, oldNo: line.oldNo }
}

export function ReviewGuide({
  taskId,
  files,
  checks,
  loading,
  loadDiff,
  onOpen
}: {
  taskId: string | null
  files: readonly ReviewGuideFile[]
  checks: readonly TaskCheck[] | null
  loading: boolean
  loadDiff: (project: string, file: string) => Promise<FileDiff | null>
  onOpen: (project: string, file: string, focus?: ReviewFocus) => void
}) {
  const [diffStates, setDiffStates] = useState<Record<string, DiffState>>({})
  const inFlight = useRef<Set<string>>(new Set())
  const generation = useRef(0)

  const ordered = useMemo(() => {
    return [...files].sort((a, b) => {
      const rank = readingRank(a) - readingRank(b)
      if (rank !== 0) return rank
      const size = changeSize(b) - changeSize(a)
      if (size !== 0) return size
      return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
    })
  }, [files])

  // 改动集合刷新时丢掉旧 hunk，避免把上一轮的代码当成这一轮的证据。
  useEffect(() => {
    generation.current++
    setDiffStates({})
    inFlight.current.clear()
  }, [files])

  const loadFile = useCallback(
    async (file: ReviewGuideFile) => {
      const key = fileKey(file)
      if (inFlight.current.has(key)) return
      inFlight.current.add(key)
      const run = generation.current
      const loadingState: DiffState = { status: 'loading' }
      setDiffStates((current) => ({ ...current, [key]: loadingState }))
      try {
        const result = await loadDiff(file.project, file.path)
        if (run !== generation.current) return
        const next: DiffState = result
          ? { status: 'ready', diff: result, hunks: parseHunks(result.diff) }
          : { status: 'error' }
        setDiffStates((current) => ({ ...current, [key]: next }))
      } catch {
        if (run !== generation.current) return
        const failed: DiffState = { status: 'error' }
        setDiffStates((current) => ({ ...current, [key]: failed }))
      } finally {
        if (run === generation.current) inFlight.current.delete(key)
      }
    },
    [loadDiff]
  )

  // 自动展开阅读顺序里的前几个文件，避免一屏改动就打出几十个 diff 请求；其余按需加载。
  useEffect(() => {
    if (loading) return
    for (const file of ordered.slice(0, AUTO_HUNK_FILES)) {
      const key = fileKey(file)
      if (diffStates[key] || inFlight.current.has(key)) continue
      void loadFile(file)
    }
  }, [ordered, loading, diffStates, loadFile])

  const checkSummary = useMemo(() => {
    const list = checks ?? []
    const passed = list.filter((check) => check.status === 'passed').length
    const blocking = list.filter((check) => check.status === 'failed' || check.status === 'stale').length
    const heads = [...new Set(list.flatMap((check) => (check.head ? [check.head] : [])))]
    const latest = list[0] ?? null
    return { passed, blocking, heads, latest }
  }, [checks])

  if (!taskId) {
    return (
      <div className="panel" data-active="true">
        <div className="note dock-empty">导览只属于任务会话：任务产生改动后，这里会按文件列出可点击的 diff 行。</div>
      </div>
    )
  }

  if (!files.length) {
    return (
      <div className="panel" data-active="true">
        <div className="note dock-empty">
          {loading ? '正在读取改动…' : '本轮还没有可导览的改动。Agent 写入文件后，导览会按文件列出 hunk。'}
        </div>
      </div>
    )
  }

  return (
    <div className="panel review-guide" data-active="true">
      <div className="review-guide-evidence">
        <div className="review-guide-metrics">
          <div>
            <b>{files.length}</b>
            <span>改动文件</span>
          </div>
          <div>
            <b>{checkSummary.passed}</b>
            <span>检查通过</span>
          </div>
          <div>
            <b className={checkSummary.blocking ? 'bad' : undefined}>{checkSummary.blocking}</b>
            <span>失败/过期</span>
          </div>
        </div>
        <div className="review-guide-row">
          <span>HEAD</span>
          <code>{checkSummary.heads.join(', ') || '未记录'}</code>
        </div>
        <div className="review-guide-row">
          <span>检查</span>
          <code>
            {checkSummary.latest
              ? `${checkLabel[checkSummary.latest.status] ?? checkSummary.latest.status} · ${checkSummary.latest.command}${
                  checkSummary.latest.exitCode === null ? '' : ` · exit ${checkSummary.latest.exitCode}`
                }`
              : '还没有检查结果'}
          </code>
        </div>
      </div>

      <div>
        <div className="section-label">
          阅读顺序
          <span className="right">源码 → 配置 → 文档 → 测试 → 删除</span>
        </div>
        <ol className="review-guide-order">
          {ordered.map((file, index) => (
            <li key={fileKey(file)}>
              <button type="button" onClick={() => onOpen(file.project, file.path)} title="在 diff 中打开">
                <span className="review-guide-order-no">{index + 1}</span>
                <span className="mono review-guide-order-path">{file.path}</span>
                <span className={`review-guide-kind kind-${file.kind}`}>{kindLabel[file.kind] ?? file.kind}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>

      <div>
        <div className="section-label">
          逐文件 hunk
          <button
            type="button"
            className="btn ghost review-guide-expand"
            onClick={() => ordered.forEach((file) => void loadFile(file))}
          >
            展开全部
          </button>
        </div>
        <div className="review-guide-files">
          {ordered.map((file, index) => {
            const key = fileKey(file)
            const state = diffStates[key]
            const hunks = state?.status === 'ready' ? state.hunks : []
            return (
              <div className="review-guide-file" key={key}>
                <div className="review-guide-file-head">
                  <span className="review-guide-order-no">{index + 1}</span>
                  <button
                    type="button"
                    className="review-guide-path mono"
                    onClick={() => onOpen(file.project, file.path)}
                    title="在 diff 中打开"
                  >
                    {file.path}
                  </button>
                  <span className={`review-guide-kind kind-${file.kind}`}>{kindLabel[file.kind] ?? file.kind}</span>
                  <span className="review-guide-size">
                    {file.additions !== null ? `+${file.additions}` : ''}
                    {file.deletions !== null ? ` −${file.deletions}` : ''}
                  </span>
                </div>
                {file.oldPath ? <div className="note review-guide-old">原路径：{file.oldPath}</div> : null}
                {state?.status === 'loading' ? <div className="note review-guide-note">正在读取 diff…</div> : null}
                {state?.status === 'error' ? (
                  <div className="review-guide-note">
                    <span className="note">未能读取这个文件的 diff。</span>
                    <button type="button" className="btn ghost" onClick={() => void loadFile(file)}>
                      重试
                    </button>
                  </div>
                ) : null}
                {state?.status === 'ready' ? (
                  <>
                    {state.diff.truncated ? (
                      <div className="note">差异过大，只显示前面部分；点击任意行到完整预览。</div>
                    ) : null}
                    {hunks.length ? (
                      hunks.map((hunk, hunkIndex) => (
                        <div className="review-guide-hunk" key={`${hunkIndex}:${hunk.header}`}>
                          <button
                            type="button"
                            className="review-guide-hunk-head mono"
                            onClick={() => onOpen(file.project, file.path, hunkFocus(hunk))}
                            title="在 diff 中查看这个 hunk"
                          >
                            {hunk.header}
                          </button>
                          <div className="review-guide-lines">
                            {hunk.lines.map((line, lineIndex) => (
                              <button
                                type="button"
                                key={lineIndex}
                                className={`review-guide-line ${line.tone}`}
                                onClick={() => onOpen(file.project, file.path, { newNo: line.newNo, oldNo: line.oldNo })}
                                title="在 diff 中查看这一行"
                              >
                                <span className="review-guide-no">{line.oldNo ?? ''}</span>
                                <span className="review-guide-no">{line.newNo ?? ''}</span>
                                <span className="review-guide-sign">
                                  {line.tone === 'add' ? '+' : line.tone === 'del' ? '−' : ' '}
                                </span>
                                <span className="review-guide-code">{line.text.slice(1) || ' '}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="note review-guide-note">这个文件没有行级差异（可能是二进制、重命名或仅权限变化）。</div>
                    )}
                  </>
                ) : null}
                {!state ? (
                  <button type="button" className="btn ghost review-guide-load" onClick={() => void loadFile(file)}>
                    展开 hunk
                  </button>
                ) : null}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
