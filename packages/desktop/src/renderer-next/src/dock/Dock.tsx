import { useState } from 'react'
import { acceptance, changedFiles, checkOutput, delegation, diffLines, thread } from '../app/demo'
import { useShell, type DockTab } from '../app/store'
import { Icon } from '../ui/Icon'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'

const tabs: { id: DockTab; label: string; badge?: string; warn?: boolean }[] = [
  { id: 'turn', label: '本轮' },
  { id: 'accept', label: '验收', badge: '待', warn: true },
  { id: 'files', label: '文件' },
  { id: 'git', label: 'Git' },
  { id: 'check', label: '检查', badge: '1' },
  { id: 'terminal', label: '终端' },
  { id: 'browser', label: '浏览器' },
  { id: 'agents', label: '子执行' }
]

function Facts() {
  return (
    <div className="facts">
      <div className="fact">
        <span className="k">改动</span>
        <span className="v">3 个文件</span>
      </div>
      <div className="fact">
        <span className="k">增删</span>
        <span className="v">
          <span className="add">+48</span> <span className="del">−12</span>
        </span>
      </div>
      <div className="fact">
        <span className="k">检查</span>
        <span className="v ok">通过 · 2m 14s</span>
      </div>
      <div className="fact">
        <span className="k">指纹</span>
        <span className="v">91c4b2</span>
      </div>
    </div>
  )
}

function ChangedFiles() {
  return (
    <div>
      <div className="section-label">
        本轮改动的文件 <span className="right">按路径</span>
      </div>
      {changedFiles.map((file) => (
        <div key={file.path} className="file-row">
          <Icon name="file" size={13} />
          <span className="f">{file.path}</span>
          <span className="stat">
            <span className="add">+{file.add}</span>
            <span className="del">−{file.del}</span>
          </span>
        </div>
      ))}
    </div>
  )
}

function CheckRecord() {
  return (
    <div className="record">
      <div className="rhead">
        <Icon name="check" size={13} className="ok" />
        <span>通过</span>
        <span className="right">
          <span className="status ok">未过期</span>
        </span>
      </div>
      <dl>
        <dt>命令</dt>
        <dd>pnpm vitest run src/export</dd>
        <dt>退出码</dt>
        <dd>0</dd>
        <dt>耗时</dt>
        <dd>2m 14s</dd>
        <dt>HEAD</dt>
        <dd>{acceptance.head}</dd>
        <dt>diff</dt>
        <dd>{acceptance.fingerprint}</dd>
      </dl>
    </div>
  )
}

function TurnPanel() {
  const setView = useShell((state) => state.setView)
  const acceptTurn = useShell((state) => state.acceptTurn)
  const acceptedTurn = useShell((state) => state.acceptedTurn)
  return (
    <>
      <Facts />
      <ChangedFiles />
      <div>
        <div className="section-label">检查记录</div>
        <CheckRecord />
      </div>
      <div className="dock-actions">
        <button type="button" className="btn" onClick={() => setView('accept')}>
          查看证据
        </button>
        <button type="button" className="btn primary" disabled={acceptedTurn} onClick={acceptTurn}>
          {acceptedTurn ? '已接受' : '接受本轮'}
        </button>
      </div>
      <div className="note">同一工作区只有一个写租约。Agent 运行期间，暂存、提交与推送会禁用。</div>
    </>
  )
}

function AcceptPanel() {
  const acceptedTask = useShell((state) => state.acceptedTask)
  const acceptTask = useShell((state) => state.acceptTask)
  const returnOpen = useShell((state) => state.returnOpen)
  const openReturn = useShell((state) => state.openReturn)
  const closeReturn = useShell((state) => state.closeReturn)
  const submitReturn = useShell((state) => state.submitReturn)
  const returnSent = useShell((state) => state.returnSent)
  const [reason, setReason] = useState('')

  return (
    <>
      <div className="accept-head">
        <div className="accept-top">
          <span className={`status ${acceptedTask ? 'ok' : 'warn'}`}>{acceptedTask ? '已完成' : acceptance.status}</span>
          <span className="mono dim">任务 {acceptance.task}</span>
          <span className="dim" style={{ marginLeft: 'auto', fontSize: 10.5 }}>
            来自聊天
          </span>
        </div>
        <h2 className="accept-title">{acceptance.title}</h2>
        <div className="accept-chips">
          <span className="chip" style={{ height: 20 }}>
            <Icon name="branch" size={10} />
            <span className="mono">{thread.branch}</span>
          </span>
          <span className="chip" style={{ height: 20 }}>
            worktree <span className="mono">tasks/142</span>
          </span>
        </div>
      </div>

      <div className="facts">
        <div className="fact">
          <span className="k">轮次</span>
          <span className="v">3</span>
        </div>
        <div className="fact">
          <span className="k">检查</span>
          <span className="v" style={{ fontSize: 11 }}>
            2 通过 · 1 失败
          </span>
        </div>
        <div className="fact">
          <span className="k">改动</span>
          <span className="v">
            <span className="add">+72</span> <span className="del">−16</span>
          </span>
        </div>
        <div className="fact">
          <span className="k">可机器验证</span>
          <span className="v">3 / 4</span>
        </div>
      </div>

      <div>
        <div className="section-label">
          记录指纹{' '}
          <span className="right">
            <span className="status ok">当前有效</span>
          </span>
        </div>
        <div className="fingerprint" style={{ marginTop: 6 }}>
          HEAD {acceptance.head} · diff {acceptance.fingerprint} · check 12:28
        </div>
      </div>

      <section>
        <div className="section-label">
          验收条件 <span className="right">3 项可机器验证</span>
        </div>
        <div className="criteria compact">
          {acceptance.criteria.map((criterion) => (
            <div key={criterion.text} className="criterion">
              <span className={`c-ico${criterion.verified ? '' : ' manual'}`}>
                <Icon name={criterion.verified ? 'check' : 'dots'} size={14} />
              </span>
              <div className="c-body">
                <span className="c-text">{criterion.text}</span>
                <span className="c-meta">{criterion.meta}</span>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section>
        <div className="section-label">
          证据账本 <span className="right">指纹不符即过期</span>
        </div>
        <div className="ledger" style={{ marginTop: 8 }}>
          {acceptance.ledger.map((row) => (
            <div key={row.round} className={`ledger-row ${row.stale ? 'stale' : row.state === 'passed' ? 'ok' : ''}`}>
              <div className="ledger-mark">
                <Icon name={row.state === 'passed' ? 'check' : 'stop'} size={11} />
              </div>
              <div className="ledger-body">
                <div className="ledger-title">
                  {row.round}{' '}
                  <span className={`status ${row.state === 'passed' ? 'ok' : 'bad'}`}>
                    {row.state === 'passed' ? '检查通过' : '检查失败'}
                  </span>{' '}
                  <span className={`status ${row.stale ? 'neutral' : 'ok'}`}>{row.stale ? '已过期' : '当前有效'}</span>
                </div>
                <div className="ledger-meta">
                  <span>{row.time}</span>
                  <span>{row.files}</span>
                  <span>{row.fp}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="accept-actions">
        <button type="button" className="btn primary" disabled={acceptedTask} onClick={acceptTask}>
          {acceptedTask ? '已接受' : '接受并完成任务'}
        </button>
        <button type="button" className="btn" onClick={openReturn}>
          退回给 Agent
        </button>
      </div>

      {returnOpen ? (
        <div className="return-box">
          <label htmlFor="return-note" className="section-label">
            退回原因
          </label>
          <AutoGrowTextarea
            id="return-note"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="例如：其他导出格式的回归还没看，先补一次全量导出对比。"
          />
          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
            <button type="button" className="btn ghost small" onClick={closeReturn}>
              取消
            </button>
            <button type="button" className="btn primary small" onClick={() => submitReturn(reason)}>
              退回并附上证据
            </button>
          </div>
        </div>
      ) : null}

      {returnSent ? <div className="note">已退回；检查输出与本轮 diff 已附回聊天。</div> : null}
      <div className="note">接受后写入验收记录，不改工作区，也不自动提交或推送。</div>
    </>
  )
}

function FilesPanel() {
  const setView = useShell((state) => state.setView)
  const annotationSent = useShell((state) => state.annotationSent)
  const sendAnnotation = useShell((state) => state.sendAnnotation)
  const [note, setNote] = useState('CRLF 已经包进引号了，但测试里只有 LF 的用例。补一个 `\\r\\n` 的断言。')

  return (
    <>
      <div className="diff-head">
        <Icon name="file" size={13} />
        <span className="diff-file">src/export/csv.ts</span>
        <span className="diff-nav">1 / 3</span>
      </div>
      <div className="diff">
        {diffLines.map((line, index) => (
          <div key={`${line.kind}:${line.line}:${index}`} className={`diff-line ${line.kind}`}>
            <span className="ln">{line.line}</span>
            <span className="sign">{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}</span>
            <span className="src">{line.text}</span>
          </div>
        ))}
      </div>

      <div className="annotation">
        <div className="who">
          <Icon name="dots" size={12} />
          你的批注 · 第 20 行
        </div>
        <AutoGrowTextarea value={note} onChange={(event) => setNote(event.target.value)} aria-label="行内批注" />
        <div className="send-row">
          <span className="dim" style={{ marginRight: 'auto', fontSize: 10 }}>
            {annotationSent ? '已发送到聊天' : '批注会作为上下文发回聊天'}
          </span>
          <button type="button" className="btn small" disabled={annotationSent} onClick={sendAnnotation}>
            {annotationSent ? '已发送' : '发送到聊天'}
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" className="btn small" onClick={() => setView('dock')}>
          在文件中打开
        </button>
        <button type="button" className="btn small ghost">
          复制路径
        </button>
      </div>
    </>
  )
}

function GitPanel() {
  const committed = useShell((state) => state.committed)
  const commit = useShell((state) => state.commit)
  const [message, setMessage] = useState(
    'fix: CSV 引号转义与重量单位\n\n- 值中出现引号或换行时整体加引号\n- 重量统一按克输出，保留三位小数'
  )
  return (
    <>
      <div className="record">
        <div className="rhead">
          <Icon name="branch" size={13} />
          <span className="mono">{thread.branch}</span>
          <span className="right dim" style={{ fontSize: 10.5 }}>
            ahead 2 · behind 0
          </span>
        </div>
        <dl>
          <dt>远程</dt>
          <dd>origin</dd>
          <dt>基线</dt>
          <dd>main · {acceptance.base}</dd>
          <dt>工作区</dt>
          <dd>{committed ? '干净' : '3 个改动 · 0 已暂存'}</dd>
        </dl>
      </div>
      <section>
        <div className="section-label">
          变更 <span className="right">{committed ? 0 : 3}</span>
        </div>
        {committed
          ? null
          : changedFiles.map((file) => (
              <div key={file.path} className="file-row">
                <span className="mono" style={{ color: 'var(--warn)' }}>
                  M
                </span>
                <span className="f">{file.path}</span>
                <span className="stat">
                  <span className="add">+{file.add}</span>
                  <span className="del">−{file.del}</span>
                </span>
              </div>
            ))}
      </section>
      <label className="commit-box">
        <span className="section-label">提交信息</span>
        <AutoGrowTextarea value={message} onChange={(event) => setMessage(event.target.value)} />
      </label>
      <div className="dock-actions">
        <button type="button" className="btn" disabled={committed}>
          暂存全部
        </button>
        <button type="button" className="btn primary" disabled={committed} onClick={commit}>
          {committed ? '已提交' : '提交'}
        </button>
      </div>
      <div className="note">提交只写入本地分支；推送需你确认。Agent 运行中时暂存、提交与推送会禁用。</div>
    </>
  )
}

function CheckPanel() {
  return (
    <>
      <CheckRecord />
      <div>
        <div className="section-label">输出末尾</div>
        <pre className="check-output">{checkOutput}</pre>
      </div>
      <div className="note">HEAD 或工作区一旦变化，这条记录会标为过期，不能用于接受。</div>
    </>
  )
}

function TerminalPanel() {
  return (
    <pre className="check-output">{`$ pnpm test src/export
✓ 3 files · 20 tests passed
$ git status --short
 M src/export/csv.ts
 M src/export/columns.ts
 M test/export.test.ts`}</pre>
  )
}

function BrowserPanel() {
  return (
    <>
      <div className="note">Agent 打开的页面与你的标签页共用这个面板；点「接管」后 Agent 暂停操作。</div>
      <div className="browser-card">
        <span className="chip">localhost:5173</span>
        <div className="browser-title">报表预览 · 重量单位</div>
        <div className="dim" style={{ fontSize: 11 }}>
          页面加载完成 · 无控制台错误 · 12:27
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn small">
            接管
          </button>
          <button type="button" className="btn small ghost">
            截图到聊天
          </button>
        </div>
      </div>
    </>
  )
}

function AgentsPanel() {
  return (
    <>
      <div className="record">
        <div className="rhead">
          <span className="state-dot run" aria-hidden="true" />
          <span>审查 Agent · 只读</span>
          <span className="right">
            <span className="status neutral">运行中</span>
          </span>
        </div>
        <div className="note">{delegation.cards.map((card) => card.task).join(' · ')}</div>
      </div>
      <div className="note">子执行在独立工作区运行；它的权限不会超过当前聊天。</div>
    </>
  )
}

export function Dock() {
  const dockTab = useShell((state) => state.dockTab)
  const setDockTab = useShell((state) => state.setDockTab)

  return (
    <aside className="dock" aria-label="工作台">
      <div className="dock-tabs" role="tablist" aria-label="右栏">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            className="dock-tab"
            aria-selected={dockTab === tab.id}
            onClick={() => setDockTab(tab.id)}
          >
            {tab.label}
            {tab.badge ? <span className={`badge${tab.warn ? ' warn' : ''}`}>{tab.badge}</span> : null}
          </button>
        ))}
      </div>
      <div className="dock-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="chip accent" style={{ height: 20 }}>
            <span className="mono">{thread.branch}</span>
          </span>
          <span className="dim" style={{ fontSize: 11 }}>
            报表服务
          </span>
        </div>
        <div className="dock-path">
          <Icon name="folder" size={11} />
          <span>.workbench/tasks/142</span>
        </div>
        <div className="dock-follow">
          <span className="state-dot ok" aria-hidden="true" />
          跟随当前聊天 · Agent 空闲
        </div>
      </div>
      <div className="dock-body">
        <div className="panel" data-active={dockTab === 'turn'}>
          <TurnPanel />
        </div>
        <div className="panel" data-active={dockTab === 'accept'}>
          <AcceptPanel />
        </div>
        <div className="panel" data-active={dockTab === 'files'}>
          <FilesPanel />
        </div>
        <div className="panel" data-active={dockTab === 'git'}>
          <GitPanel />
        </div>
        <div className="panel" data-active={dockTab === 'check'}>
          <CheckPanel />
        </div>
        <div className="panel" data-active={dockTab === 'terminal'}>
          <TerminalPanel />
        </div>
        <div className="panel" data-active={dockTab === 'browser'}>
          <BrowserPanel />
        </div>
        <div className="panel" data-active={dockTab === 'agents'}>
          <AgentsPanel />
        </div>
      </div>
    </aside>
  )
}
