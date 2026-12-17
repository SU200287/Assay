import { describe, expect, it } from 'vitest'
import {
  AGENT_CALL_NOT_STARTED,
  AgentCall,
  MAX_AGENT_CALL_RESUMES,
  type ChatItem,
  type RpcConnection
} from '@antumi/protocol'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DelegationDetailSheet, SubagentDetailSheet, subagentStopControl } from './DelegationDetail'
import {
  callElapsed,
  cancelGate,
  childConversationOpenable,
  formatDuration,
  resumeBlockerReason,
  resumeGate,
  selectedCall,
  selectedSubagent,
  timestampLabel
} from './delegation-detail'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

const AT = 1_700_000_000_000

// 浏览器测试类型里没有 node:crypto；固定前缀加序号即可得到稳定的 uuid。
let sequence = 0
function uuid(): string {
  sequence += 1
  return `10000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`
}

function makeCall(overrides: Record<string, unknown> = {}): AgentCall {
  return AgentCall.parse({
    id: uuid(),
    parentId: uuid(),
    conversationId: uuid(),
    profile: {
      id: uuid(),
      name: '复审 Agent',
      agent: 'claude',
      archivedAt: null,
      createdAt: AT,
      updatedAt: AT
    },
    instruction: '检查这次改动并报告风险',
    permissionMode: 'default',
    readOnly: false,
    state: 'failed',
    result: null,
    error: '测试失败',
    delivered: false,
    createdAt: AT,
    updatedAt: AT + 12_000,
    ...overrides
  })
}

const tool: ToolItem = {
  kind: 'tool',
  id: 'tool:subagent-1',
  stageId: 'stage-1',
  revision: 1,
  at: AT,
  name: 'Task',
  title: 'Explore the codebase',
  description: 'Explore',
  input: JSON.stringify({ subagent_type: 'Explore', prompt: '找到所有调用点' }),
  status: 'done',
  output: '调用点在 src/a.ts 与 src/b.ts。',
  diffs: [],
  durationMs: 21_000,
  metrics: { tools: 3, tokens: 4200, durationMs: 21_000 }
}

// 详情组件只在交互回调里用 RPC；静态渲染不会触发这些调用。
const rpc = {
  call: () => Promise.reject(new Error('unused')),
  on: () => () => {},
  receive: () => {},
  failAll: () => {},
  close: () => {},
  closed: Promise.resolve(),
  features: []
} satisfies RpcConnection

function render(element: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(element)
}

describe('delegation detail selection', () => {
  it('finds the latest record by id and closes when it is gone', () => {
    const call = makeCall()
    expect(selectedCall([call], call.id)?.id).toBe(call.id)
    expect(selectedCall([call], 'missing')).toBeNull()
    expect(selectedCall([call], null)).toBeNull()
  })

  it('finds a native subagent tool and ignores an unknown id', () => {
    expect(selectedSubagent([tool], tool.id)?.title).toBe(tool.title)
    expect(selectedSubagent([tool], 'missing')).toBeNull()
    expect(selectedSubagent([tool], null)).toBeNull()
  })
})

describe('resume capability gating', () => {
  it('is unsupported on a core without agent-call-resume', () => {
    const gate = resumeGate(makeCall(), [])
    expect(gate.kind).toBe('unsupported')
    expect(gate.kind === 'unsupported' ? gate.reason : '').toContain('core')
  })

  it('is ready for a failed call on a supporting core', () => {
    expect(resumeGate(makeCall({ attempt: 0 }), ['agent-call-resume'])).toEqual({ kind: 'ready' })
  })

  it('does not offer resume for a worktree call, which core rejects', () => {
    const gate = resumeGate(makeCall({ workspace: 'worktree' }), ['agent-call-resume'])
    expect(gate.kind).toBe('blocked')
    expect(gate.kind === 'blocked' ? gate.blocker : '').toBe('worktree')
    expect(gate.kind === 'blocked' ? gate.reason : '').toContain('worktree')
  })

  it('blocks an open call and a completed one', () => {
    const open = resumeGate(makeCall({ state: 'running', error: null }), ['agent-call-resume'])
    expect(open.kind === 'blocked' ? open.blocker : '').toBe('open')
    const done = resumeGate(makeCall({ state: 'completed' }), ['agent-call-resume'])
    expect(done.kind === 'blocked' ? done.blocker : '').toBe('completed')
  })

  it('blocks a call whose member never started', () => {
    const gate = resumeGate(makeCall({ error: AGENT_CALL_NOT_STARTED }), ['agent-call-resume'])
    expect(gate.kind === 'blocked' ? gate.blocker : '').toBe('not-started')
  })

  it('writes the server-side blockers in words', () => {
    expect(resumeBlockerReason('quota')).toContain('额度')
    expect(resumeBlockerReason('gone')).toContain('子会话')
    expect(resumeBlockerReason('read-only')).toContain('只读')
  })

  it('enforces the resume limit and discounts user redirects', () => {
    const limit = resumeGate(makeCall({ attempt: MAX_AGENT_CALL_RESUMES }), ['agent-call-resume'])
    expect(limit.kind === 'blocked' ? limit.blocker : '').toBe('limit')
    expect(limit.kind === 'blocked' ? limit.reason : '').toContain('上限')
    const redirected = resumeGate(
      makeCall({ attempt: MAX_AGENT_CALL_RESUMES, redirects: 1 }),
      ['agent-call-resume']
    )
    expect(redirected).toEqual({ kind: 'ready' })
  })
})

describe('cancel and child conversation gating', () => {
  it('offers cancel only while the call is open', () => {
    expect(cancelGate(makeCall({ state: 'running' }))).toEqual({ kind: 'ready' })
    const done = cancelGate(makeCall({ state: 'completed' }))
    expect(done.kind).toBe('blocked')
    expect(done.kind === 'blocked' ? done.reason : '').toContain('结束')
  })

  it('opens the child conversation only once the member has started', () => {
    expect(childConversationOpenable(makeCall({ state: 'queued', error: null }))).toBe(false)
    expect(childConversationOpenable(makeCall({ state: 'starting', error: null }))).toBe(false)
    expect(childConversationOpenable(makeCall({ error: AGENT_CALL_NOT_STARTED }))).toBe(false)
    expect(childConversationOpenable(makeCall({ state: 'completed', error: null }))).toBe(true)
  })
})

describe('time labels', () => {
  it('reads short and long durations without guessing', () => {
    expect(formatDuration(500)).toBe('<1s')
    expect(formatDuration(12_000)).toBe('12s')
    expect(formatDuration(65_000)).toBe('1分5秒')
    expect(formatDuration(120_000)).toBe('2分0秒')
  })

  it('uses endedAt when the call is over and now while it runs', () => {
    const call = makeCall({ createdAt: AT, endedAt: AT + 12_000 })
    expect(callElapsed(call, AT + 60_000)).toBe('12s')
    expect(callElapsed(makeCall({ createdAt: AT, endedAt: null }), AT + 5_000)).toBe('5s')
    expect(timestampLabel(AT)).toContain('月')
  })
})

describe('detail sheet capability rendering', () => {
  it('shows the full AgentCall record and hides resume when the core cannot resume', () => {
    const call = makeCall({
      state: 'completed',
      error: null,
      result: '两个文件需要补测试',
      attempt: 2,
      resumedFrom: {
        state: 'failed',
        error: '上一个错误',
        endedAt: AT + 8_000,
        turnsSince: 1,
        note: '继续前补测试'
      }
    })
    const html = render(
      createElement(DelegationDetailSheet, {
        call,
        features: [],
        rpc,
        now: AT + 20_000,
        onClose: () => {},
        onOpenConversation: () => Promise.resolve()
      })
    )
    expect(html).toContain('检查这次改动并报告风险')
    expect(html).toContain('两个文件需要补测试')
    expect(html).toContain('第 3 次')
    expect(html).toContain('尝试历史')
    expect(html).toContain('打开子会话')
    // 已完成且 core 无继续能力：不渲染停止/继续按钮。
    expect(html).not.toContain('停止委派')
    expect(html).not.toContain('继续执行</button>')
  })

  it('offers cancel for a running call but no resume entry', () => {
    const html = render(
      createElement(DelegationDetailSheet, {
        call: makeCall({ state: 'running', error: null }),
        features: ['agent-call-resume'],
        rpc,
        now: AT + 5_000,
        onClose: () => {},
        onOpenConversation: () => Promise.resolve()
      })
    )
    expect(html).toContain('停止委派')
    expect(html).toContain('执行中')
    expect(html).not.toContain('继续执行</button>')
  })

  it('explains why a failed call cannot resume', () => {
    const html = render(
      createElement(DelegationDetailSheet, {
        call: makeCall({ workspace: 'worktree' }),
        features: ['agent-call-resume'],
        rpc,
        now: AT + 5_000,
        onClose: () => {},
        onOpenConversation: () => Promise.resolve()
      })
    )
    expect(html).toContain('worktree 委派不支持续跑')
    expect(html).not.toContain('继续执行</button>')
  })

  it('checks the core before showing the resume action, and explains an unsupported core', () => {
    const checking = render(
      createElement(DelegationDetailSheet, {
        call: makeCall(),
        features: ['agent-call-resume'],
        rpc,
        now: AT + 5_000,
        onClose: () => {},
        onOpenConversation: () => Promise.resolve()
      })
    )
    expect(checking).toContain('正在检查继续条件')
    expect(checking).not.toContain('继续执行</button>')

    const unsupported = render(
      createElement(DelegationDetailSheet, {
        call: makeCall(),
        features: [],
        rpc,
        now: AT + 5_000,
        onClose: () => {},
        onOpenConversation: () => Promise.resolve()
      })
    )
    expect(unsupported).toContain('当前 core 不支持继续执行委派')
    expect(unsupported).not.toContain('继续执行</button>')
  })

  it('keeps a finished native subagent read-only, with no fake cancel or resume controls', () => {
    const html = render(createElement(SubagentDetailSheet, { tool, elapsed: '21s', onClose: () => {} }))
    expect(html).toContain('找到所有调用点')
    expect(html).toContain('调用点在 src/a.ts')
    expect(html).toContain('Explore')
    expect(html).toContain('这个子 Agent 已经结束，不能停止')
    expect(html).toContain('没有单条继续接口')
    expect(html).toContain('当前协议没有提供可打开的子会话或独立转写')
    // 只有顶部与底部的“关闭”，不存在停止/继续入口。
    expect(html.match(/<button/g)?.length).toBe(2)
    expect(html).not.toContain('停止委派')
    expect(html).not.toContain('继续执行</button>')
  })
})

describe('native subagent stop capability', () => {
  const running = (overrides: Partial<ToolItem> = {}): ToolItem => ({
    ...tool,
    status: 'running',
    output: null,
    durationMs: undefined,
    ...overrides
  })

  it('offers per-subagent stop only when core marks the call stoppable', () => {
    expect(subagentStopControl(running({ background: true, stoppable: true }), true)).toMatchObject({
      kind: 'subagent',
      label: '停止这个子 Agent'
    })
    // Claude 只标记后台 Task/Agent；前台调用没有 task_id，不能被单独停止。
    expect(subagentStopControl(running({ background: false }), true).kind).toBe('parent')
    // 旧 core 不认识 stoppable 时不能凭 Agent 名字猜出单独停止能力。
    expect(subagentStopControl(running(), true).kind).toBe('parent')
  })

  it('falls back to a parent-turn stop and states that all children stop', () => {
    const control = subagentStopControl(running({ background: false }), true)
    expect(control.kind).toBe('parent')
    expect(control.kind === 'parent' ? control.label : '').toBe('停止父回合')
    expect(control.kind === 'parent' ? control.detail : '').toContain('停止父回合会停止全部子 Agent')
  })

  it('does not offer a stop once the parent turn has ended and the call has no own stop', () => {
    const control = subagentStopControl(running({ stoppable: false }), false)
    expect(control.kind).toBe('none')
    expect(control.kind === 'none' ? control.reason : '').toContain('父回合已结束')
  })

  it('does not pretend a parent-turn stop ends a background subagent', () => {
    // Claude 明确让后台子 Agent 跨过父回合继续；没有 stoppable 时不能提供“停止父回合”当替代。
    const control = subagentStopControl(running({ background: true, stoppable: false }), true)
    expect(control.kind).toBe('none')
    expect(control.kind === 'none' ? control.reason : '').toContain('停止父回合也不会结束它')
  })

  it('does not offer a stop for a finished subagent', () => {
    const control = subagentStopControl({ status: 'done', stoppable: true }, true)
    expect(control.kind).toBe('none')
    expect(control.kind === 'none' ? control.reason : '').toContain('已经结束')
  })

  it('renders a real per-subagent stop only when the core supports it', () => {
    const html = render(
      createElement(SubagentDetailSheet, {
        tool: running({ background: true, stoppable: true }),
        elapsed: '5s',
        turnLive: true,
        onStopSubagent: () => Promise.resolve(),
        onStopTurn: () => Promise.resolve(),
        onClose: () => {}
      })
    )
    expect(html).toContain('只停止这个子 Agent；父回合和其他子 Agent 会继续')
    expect(html).toContain('停止这个子 Agent')
    expect(html).not.toContain('停止父回合')
    expect(html.match(/<button/g)?.length).toBe(3)
  })

  it('renders the parent-turn fallback with explicit all-children wording', () => {
    const html = render(
      createElement(SubagentDetailSheet, {
        tool: running({ background: false }),
        elapsed: '5s',
        turnLive: true,
        onStopTurn: () => Promise.resolve(),
        onClose: () => {}
      })
    )
    expect(html).toContain('停止父回合会停止全部子 Agent（包括这个）')
    expect(html).toContain('停止父回合')
    expect(html).not.toContain('停止这个子 Agent')
    expect(html.match(/<button/g)?.length).toBe(3)
  })

  it('explains an unsupported provider state without a fake button', () => {
    const html = render(
      createElement(SubagentDetailSheet, {
        tool: running({ background: false, stoppable: false }),
        elapsed: '5s',
        turnLive: false,
        onStopTurn: () => Promise.resolve(),
        onClose: () => {}
      })
    )
    expect(html).toContain('父回合已结束，无法从这里停止它')
    expect(html).toContain('没有单条继续接口')
    expect(html).not.toContain('停止父回合')
    expect(html.match(/<button/g)?.length).toBe(2)
  })
})
