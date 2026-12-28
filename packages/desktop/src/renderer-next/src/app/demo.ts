import type { SourceAutoInfo } from '../core/core'

export type ChatState = 'ok' | 'run' | 'wait' | 'idle'

export type Chat = {
  id: string
  title: string
  projectId: string
  agent: string
  agentKind?: string
  branch?: string
  state: ChatState
  meta: string
  pinned?: boolean
  updatedAt?: number
  autoSource?: SourceAutoInfo
}

export type Project = { id: string; name: string; color: string; chats: Chat[] }

export type ProcessRow = { kind: string; what: string; tag?: string; tone?: 'ok' | 'fail' }
export type Process = { failed: boolean; stats: string[]; time: string; rows: ProcessRow[] }

export type Evidence = {
  files: number
  add: number
  del: number
  check: 'passed' | 'failed'
  checkNote: string
  fingerprint: string
}

export type Turn = {
  id: string
  number: number
  chapter: string
  time: string
  process: Process
  reply?: string[]
  evidence?: Evidence
  live?: boolean
}

export type PlanStep = { title: string; detail: string; files: string[]; time: string; done?: boolean }
export type Plan = {
  title: string
  meta: string
  steps: PlanStep[]
  scope: { files: number; add: number; del: number; check: string }
  risk: string
}

export type QuestionOption = { value: string; label: string; detail: string; recommended?: boolean }
export type Question = {
  key: 'scope' | 'header' | 'template'
  title: string
  question: string
  context?: string[]
  options: QuestionOption[]
}

export type DelegationCard = { agent: string; task: string; state: 'done' | 'live'; time?: string }
export type Delegation = { name: string; meta: string; cards: DelegationCard[] }

export const projects: Project[] = [
  {
    id: 'report',
    name: '横店东磁 · 报表服务',
    color: 'var(--accent)',
    chats: [
      {
        id: 'export',
        title: '修复 CSV 引号与重量单位',
        projectId: 'report',
        agent: 'Claude',
        branch: 'fix/export-csv',
        state: 'ok',
        meta: '检查通过 · 2 分钟前'
      },
      {
        id: 'reconcile',
        title: '供应商对账差异定位',
        projectId: 'report',
        agent: 'Codex',
        state: 'run',
        meta: '正在读取 12 个文件'
      },
      {
        id: 'quality',
        title: '质检报表分页在 1366 下溢出',
        projectId: 'report',
        agent: 'Claude',
        state: 'wait',
        meta: '等待你回答 · 5 分钟前'
      }
    ]
  },
  {
    id: 'workbench',
    name: 'Assay',
    color: 'var(--project-blue, #2878d4)',
    chats: [
      {
        id: 'dock-focus',
        title: '右栏 Dock 的键盘焦点',
        projectId: 'workbench',
        agent: 'Claude',
        state: 'idle',
        meta: '草稿 · 5 天前'
      },
      {
        id: 'turn-model',
        title: '轮次证据的数据结构',
        projectId: 'workbench',
        agent: 'Claude',
        state: 'ok',
        meta: '已完成 · 昨天 18:40'
      }
    ]
  },
  {
    id: 'scripts',
    name: '个人 · 脚本',
    color: 'var(--project-green, #208654)',
    chats: [
      {
        id: 'daily',
        title: '把日报整理成 Markdown',
        projectId: 'scripts',
        agent: 'Claude',
        state: 'idle',
        meta: '3 天前'
      }
    ]
  }
]

export const thread = {
  title: '修复 CSV 引号与重量单位',
  branch: 'fix/export-csv',
  agent: 'Claude · deepseek-flash',
  status: '检查通过',
  chapters: ['定位', '修复', '检查', '复审', '验收'],
  userMessage:
    '导出的 CSV 里，物料名带逗号时列会错位；另外「重量」列现在是 kg，客户要 g。请修复并补测试。项目在 E:\\work\\hd\\report-service。'
}

export const approvedPlan: Plan = {
  title: 'CSV 转义与重量单位',
  meta: '3 步 · 4 个文件 · 约 7 分钟',
  steps: [
    {
      title: '修转义',
      detail: '值里出现逗号、双引号或换行时整体加引号，内部引号重复一次。',
      files: ['src/export/csv.ts', 'test/export.test.ts'],
      time: '2m',
      done: true
    },
    {
      title: '改单位',
      detail: '重量按克输出，保留三位小数，表头标注 g。',
      files: ['src/export/columns.ts', 'columns.test.ts'],
      time: '3m',
      done: true
    },
    {
      title: '跑检查',
      detail: '失败就把输出带回这一步，修完重跑。',
      files: ['pnpm vitest run src/export'],
      time: '2m',
      done: true
    }
  ],
  scope: { files: 4, add: 63, del: 14, check: 'pnpm vitest run src/export' },
  risk: '其他两个报表也引用 columns.ts，可能仍按 kg 显示。'
}

export const nextPlan: Plan = {
  title: '统一三个报表的重量单位',
  meta: '3 步 · 6 个文件 · 约 11 分钟',
  steps: [
    {
      title: '抽出格式化',
      detail: '把克与三位小数收敛到 formatWeight，三个报表共用。',
      files: ['src/export/columns.ts'],
      time: '4m'
    },
    {
      title: '三个报表改 g',
      detail: '账单、供应商对账、质检日报的列定义与表头一起调整。',
      files: ['billing.ts', 'reconciliation.ts', 'quality.ts'],
      time: '4m'
    },
    {
      title: '回归测试',
      detail: '补 3 个报表的快照用例，跑全量导出检查。',
      files: ['pnpm vitest run src/export'],
      time: '3m'
    }
  ],
  scope: { files: 6, add: 71, del: 23, check: 'pnpm vitest run src/export' },
  risk: '质检日报的表头会变，客户模板可能需要同步。'
}

export const turns: Turn[] = [
  {
    id: 'turn-1',
    number: 1,
    chapter: '定位',
    time: '12:04',
    process: {
      failed: true,
      stats: ['读取 2', '运行 2', '1 次失败'],
      time: '18.4s',
      rows: [
        { kind: '读取', what: 'src/export/csv.ts · columns.ts' },
        { kind: '运行', what: 'pnpm vitest run src/export', tag: 'exit 1', tone: 'fail' },
        { kind: '思考', what: '转义与列定义的边界', tag: '4.1s' }
      ]
    },
    reply: [
      '问题在 csvCell：只判断了逗号，没有处理双引号本身，也没有把换行包进引号。重量列的格式化写在 columns.ts，默认单位是 kg。',
      '我会先修转义，再把单位改成 g 保留三位小数，补两个用例：物料名含引号、含 CRLF。'
    ],
    evidence: {
      files: 2,
      add: 18,
      del: 6,
      check: 'failed',
      checkNote: '检查失败 · 2 项',
      fingerprint: '3d1e…'
    }
  },
  {
    id: 'turn-2',
    number: 2,
    chapter: '修复',
    time: '12:11',
    process: {
      failed: false,
      stats: ['修改 2', '运行 1', '通过'],
      time: '1m 42s',
      rows: [
        { kind: '修改', what: 'src/export/csv.ts · test/export.test.ts' },
        { kind: '运行', what: 'pnpm vitest run src/export', tag: 'exit 0', tone: 'ok' }
      ]
    },
    reply: ['转义改为：值里出现逗号、双引号或换行时整体加引号，内部的双引号重复一次。两个新用例都通过。'],
    evidence: {
      files: 2,
      add: 17,
      del: 4,
      check: 'passed',
      checkNote: '检查通过 · 1m 42s',
      fingerprint: '7c02…'
    }
  },
  {
    id: 'turn-3',
    number: 3,
    chapter: '检查',
    time: '12:26',
    process: {
      failed: false,
      stats: ['修改 3', '运行 1', '通过'],
      time: '2m 14s',
      rows: [
        { kind: '修改', what: 'src/export/columns.ts · export.test.ts · columns.test.ts' },
        { kind: '运行', what: 'pnpm vitest run src/export', tag: 'exit 0', tone: 'ok' },
        { kind: '思考', what: '单位换算对另外两个报表的影响', tag: '2.8s' }
      ]
    },
    reply: ['重量统一按克输出，保留三位小数；表头改为「重量 (g)」。另外把 formatWeight 抽出来，避免两个报表各写一份。'],
    evidence: {
      files: 3,
      add: 48,
      del: 12,
      check: 'passed',
      checkNote: '检查通过 · 2m 14s',
      fingerprint: '91c4…'
    }
  }
]

export const delegation: Delegation = {
  name: '主 Agent',
  meta: '复审 · 3 个只读',
  cards: [
    { agent: 'Explore', task: '导出边界', state: 'done' },
    { agent: 'Explore', task: '单位换算', state: 'done' },
    { agent: 'Explore', task: '回归影响', state: 'live', time: '12.4s' }
  ]
}

export const questions: Question[] = [
  {
    key: 'scope',
    title: '改动范围',
    question: '复审发现「供应商对账」和「质检日报」也把重量写成 kg。要一并改成 g 吗？',
    context: ['影响 2 个报表', '+18 −9', '需要补回归测试'],
    options: [
      { value: 'all', label: '一并修改', detail: '三个报表统一为 g，补回归测试', recommended: true },
      { value: 'only', label: '只改账单导出', detail: '其他报表保持 kg，另开聊天处理' },
      { value: 'list', label: '先看影响清单', detail: '列出所有调用方后再决定' }
    ]
  },
  {
    key: 'header',
    title: '表头',
    question: '表头也要从「重量 (kg)」改成「重量 (g)」吗？',
    options: [
      { value: 'sync', label: '同步改表头', detail: '数据与表头一致，客户一眼看懂单位', recommended: true },
      { value: 'keep', label: '保持原表头', detail: '只改数据，旧模板仍能用；单位会不一致' },
      { value: 'template', label: '由模板决定', detail: '先读客户当前模板，再决定是否改' }
    ]
  },
  {
    key: 'template',
    title: '客户模板',
    question: '需要生成一份新的 CSV 模板给客户吗？',
    options: [
      { value: 'new', label: '生成新模板', detail: '表头、单位、示例行一起更新', recommended: true },
      { value: 'old', label: '沿用旧模板', detail: '不改模板，只改导出代码' },
      { value: 'none', label: '暂不处理', detail: '先把代码改完，模板下一轮再说' }
    ]
  }
]

export const changedFiles = [
  { path: 'src/export/csv.ts', add: 32, del: 8 },
  { path: 'src/export/columns.ts', add: 11, del: 4 },
  { path: 'test/export.test.ts', add: 5, del: 0 }
]

export const diffLines = [
  { kind: 'ctx' as const, line: 18, text: 'export function csvCell(value: string): string {' },
  { kind: 'del' as const, line: 19, text: "  return value.includes(',') ? `\"${value}\"` : value" },
  { kind: 'add' as const, line: 19, text: "  if (!/[\",\\n\\r]/.test(value)) return value" },
  { kind: 'add' as const, line: 20, text: "  return `\"${value.replaceAll('\"', '\"\"')}\"`" },
  { kind: 'ctx' as const, line: 21, text: '}' },
  { kind: 'ctx' as const, line: 22, text: '' },
  { kind: 'ctx' as const, line: 23, text: 'export function csvRows(columns: Column[], rows: Row[]): string {' }
]

export const checkOutput = [
  '✓ src/export/csv.test.ts (6 tests) 412ms',
  '✓ src/export/columns.test.ts (5 tests) 188ms',
  '✓ test/export.test.ts (9 tests) 1.2s',
  '',
  'Test Files  3 passed (3)',
  '     Tests  20 passed (20)',
  '  Duration  2.14s'
].join('\n')

export const acceptance = {
  task: '#142',
  title: '账单导出：CSV 引号与重量单位',
  status: '待验收',
  head: '4c81e0d',
  base: '7f2a1c9',
  fingerprint: '91c4b2e8…',
  criteria: [
    { text: '物料名含逗号、双引号、换行时，导出的列不错位', meta: 'csv.test.ts · 3 个用例', verified: true },
    { text: '重量列以克输出，保留三位小数，表头标注单位', meta: 'columns.test.ts · 2 个用例', verified: true },
    { text: 'pnpm vitest run src/export 全部通过', meta: '最近一次：第 3 轮 · 2m 14s · 指纹 91c4b2', verified: true },
    { text: '其他导出格式不受影响', meta: '没有自动检查覆盖，需要人工确认', verified: false }
  ],
  ledger: [
    { round: '第 1 轮 · 定位问题', state: 'failed', stale: true, time: '12:04', files: '2 文件 +18 −6', fp: '3d1e…' },
    { round: '第 2 轮 · 修复转义', state: 'passed', stale: true, time: '12:11', files: '2 文件 +17 −4', fp: '7c02…' },
    { round: '第 3 轮 · 单位与格式化', state: 'passed', stale: false, time: '12:26', files: '3 文件 +48 −12', fp: '91c4b2…' }
  ]
}
