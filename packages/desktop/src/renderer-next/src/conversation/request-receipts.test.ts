import { describe, expect, it } from 'vitest'
import { ALLOW_SITE_ALWAYS, type ChatItem } from '@antumi/protocol'
import {
  approvalOptions,
  approvalReceipt,
  planReceipt,
  questionReceiptRows,
  type ApprovalItem,
  type QuestionItem
} from './RequestDock'

const approval: ApprovalItem = {
  id: 'approval-1',
  stageId: 'stage-1',
  revision: 1,
  at: 1,
  kind: 'approval',
  requestId: 'request-1',
  tool: 'Bash',
  title: 'rm -rf build',
  detail: '清理构建产物',
  toolItemId: null,
  decisions: ['allow', 'allowForSession', 'deny'],
  choices: [
    {
      id: 'allow-session',
      decision: 'allowForSession',
      grants: [{ kind: 'command', values: ['rm'], scope: 'project', behavior: 'allow' }]
    },
    {
      id: 'allow-once',
      label: '允许这一次',
      decision: 'allow',
      grants: []
    },
    { id: 'deny', decision: 'deny', grants: [] }
  ],
  reason: '需要清理构建目录',
  resolution: null
}

const question: QuestionItem = {
  id: 'question-1',
  stageId: 'stage-1',
  revision: 1,
  at: 2,
  kind: 'question',
  requestId: 'request-2',
  questions: [
    {
      id: 'scope',
      header: '范围',
      question: '这次改哪些文件？',
      options: [
        { id: 'repo', label: '只改当前仓库', description: null },
        { label: '前后端一起改', description: null }
      ],
      multiSelect: false
    },
    {
      id: 'notes',
      header: '补充',
      question: '还有什么要告诉 Agent？',
      options: [],
      multiSelect: false,
      freeTextField: 'notes-free'
    }
  ],
  answers: {
    scope: ['前后端一起改'],
    notes: [],
    'notes-free': ['先跑测试再改']
  },
  resolution: 'answered'
}

describe('approval requests', () => {
  it('puts the agent choices first and the plain deny last', () => {
    const options = approvalOptions(approval)
    expect(options.map((option) => option.key)).toEqual(['allow-session', 'allow-once', 'deny'])
    expect(options.at(-1)?.denies).toBe(true)
    expect(options[0]?.label).toBe('本会话允许')
  })

  it('labels the site-approval choices by their scope instead of repeating the conversation option', () => {
    const site = { kind: 'host' as const, values: ['www.speedtest.cn'], behavior: 'allow' as const }
    const host: ApprovalItem = {
      ...approval,
      tool: 'browser_host',
      title: 'www.speedtest.cn',
      detail: 'https://www.speedtest.cn/',
      choices: [
        { id: 'allow', decision: 'allow', grants: [] },
        { id: 'allowForSession', decision: 'allowForSession', grants: [{ ...site, scope: 'run' }] },
        { id: ALLOW_SITE_ALWAYS, decision: 'allowForSession', grants: [{ ...site, scope: 'user' }] },
        { id: 'deny', decision: 'deny', grants: [] }
      ]
    }
    expect(approvalOptions(host).map((option) => option.label)).toEqual([
      '允许一次',
      '本会话允许',
      '始终允许这个网站',
      '拒绝'
    ])
    expect(approvalReceipt({ ...host, resolution: 'allowedForSession', chosen: ALLOW_SITE_ALWAYS })).toEqual({
      tone: 'ok',
      label: '已允许 · 始终允许这个网站'
    })
  })

  it('falls back to protocol decisions when the agent offers no choices', () => {
    const options = approvalOptions({ ...approval, choices: undefined })
    expect(options.map((option) => option.decision)).toEqual(['allow', 'allowForSession', 'deny'])
  })

  it('names the chosen option in the receipt', () => {
    expect(approvalReceipt({ ...approval, resolution: 'allowed', chosen: 'allow-once' })).toEqual({
      tone: 'ok',
      label: '已允许 · 允许这一次'
    })
    expect(approvalReceipt({ ...approval, resolution: 'denied', chosen: 'deny' })).toEqual({
      tone: 'bad',
      label: '已拒绝'
    })
    expect(approvalReceipt({ ...approval, resolution: 'cancelled', chosen: null })).toEqual({
      tone: 'neutral',
      label: '未处理 · 已中断'
    })
  })
})

describe('plan receipts', () => {
  it('reports the mode the plan was carried out in', () => {
    const plan: ApprovalItem = {
      ...approval,
      tool: 'ExitPlanMode',
      detail: '# 迁移导出\n\n1. 改接口\n2. 补测试',
      resolution: 'allowed'
    }
    expect(planReceipt({ ...plan, mode: 'auto' }, 'claude')).toEqual({
      tone: 'ok',
      label: '已批准执行 · 自动判断'
    })
    expect(planReceipt({ ...plan, resolution: 'denied' }, 'claude')).toEqual({
      tone: 'neutral',
      label: '已退回讨论'
    })
    expect(planReceipt({ ...plan, resolution: 'cancelled' }, 'claude')).toEqual({
      tone: 'neutral',
      label: '计划未执行'
    })
  })
})

describe('question receipts', () => {
  it('resolves option labels and marks free text as typed', () => {
    const rows = questionReceiptRows(question)
    expect(rows[0]?.answers).toEqual([{ text: '前后端一起改', typed: false }])
    expect(rows[1]?.answers).toEqual([{ text: '先跑测试再改', typed: true }])
  })

  it('keeps a typed answer that matches no option', () => {
    const rows = questionReceiptRows({
      ...question,
      answers: { scope: ['先按最小范围改'], notes: [], 'notes-free': [] }
    })
    expect(rows[0]?.answers).toEqual([{ text: '先按最小范围改', typed: true }])
  })

  it('shows no answers when the question was skipped', () => {
    const rows = questionReceiptRows({ ...question, answers: null, resolution: 'cancelled' })
    expect(rows.every((row) => row.answers.length === 0)).toBe(true)
  })
})

// 保证测试数据始终符合协议，而不是只符合本地手工推断。
const _typecheck: ChatItem[] = [approval, question]
void _typecheck
