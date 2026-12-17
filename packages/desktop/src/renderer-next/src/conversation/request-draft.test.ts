import { afterEach, expect, it, vi } from 'vitest'
import { answerKey, readAnswer, saveAnswer, clearAnswer } from './request-draft'
import { historyEntry, historyItems, recalledPrompt, turnStatus, environmentAdvice, environmentFixPrompt } from './thread-actions'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('回答按请求隔离，成功后清理，不信任损坏的草稿', () => {
  const records = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => records.set(key, value),
    removeItem: (key: string) => records.delete(key)
  })
  const item = { stageId: 's', id: 'i', requestId: 'r' }
  const key = answerKey('a', item)
  const draft = { ...readAnswer(key), step: 1, typed: { a: '补充' }, picked: { b: ['1', '2'] } }
  expect(saveAnswer(key, draft)).toBe(true)
  expect(readAnswer(key)).toEqual(draft)
  expect(readAnswer(answerKey('b', item)).typed).toEqual({})
  expect(readAnswer(answerKey('a', { ...item, requestId: 'next' })).step).toBe(0)
  clearAnswer(key)
  expect(readAnswer(key).typed).toEqual({})
  records.set(key, '{"step":-2,"picked":null}')
  expect(readAnswer(key).step).toBe(0)
})

it('跳过未送达和带图片的消息，不覆盖输入或跨会话召回', () => {
  const sent = { kind: 'user' as const, id: 'a', text: '引用原文', images: [] }
  const items = [sent, { ...sent, id: 'b', delivery: 'undelivered' as const }, { ...sent, id: 'c', images: [{}] }]
  expect(historyEntry(items, null, '', -1)).toBe(sent)
  expect(historyEntry(items, null, '草稿', -1)).toBeUndefined()
  expect(historyEntry(items, 'a', '已修改', 1)).toBeUndefined()
  expect(historyEntry(items, 'other', sent.text, 1)).toBeUndefined()
  expect(historyEntry(items, 'a', sent.text, 1)).toBeNull()
})

it('召回内容还原引用块并平移引用偏移', () => {
  const text = '> Claude：上一轮结论\n\n> 你：另一个问题\n\n看看 src/a.ts'
  const recalled = recalledPrompt({
    text,
    references: [{ start: text.indexOf('src/a.ts'), end: text.length, target: { kind: 'file' as const, path: '/repo/src/a.ts', relative: 'src/a.ts' } }]
  })
  expect(recalled.text).toBe('看看 src/a.ts')
  expect(recalled.quotes).toEqual([
    { author: 'Claude', text: '上一轮结论' },
    { author: '你', text: '另一个问题' }
  ])
  expect(recalled.references).toEqual([
    { start: 3, end: 11, target: { kind: 'file', path: '/repo/src/a.ts', relative: 'src/a.ts' } }
  ])
})

it('合并 core 完整用户消息与本地条目，按时间排序并用本地新版本覆盖', () => {
  const user = (id: string, text: string, at: number) => ({
    kind: 'user' as const, id, stageId: 's', revision: 1, text, images: [], at
  })
  const remote = [user('u:1', '旧', 1), user('u:2', '远端', 2)]
  const local = [user('u:2', '本地更新', 2), user('u:3', '最新', 3)]
  expect(historyItems(remote, local).map((item) => item.kind === 'user' && item.text)).toEqual(['旧', '本地更新', '最新'])
  expect(historyItems(null, local)).toHaveLength(2)
})

it('回合状态按停止、等待用户、后台和运行中优先级归纳', () => {
  expect(turnStatus({ chatTurn: 'running', running: true, stopPhase: 'slow', pendingApprovals: 1, pendingQuestions: 0 })).toMatchObject({
    kind: 'stopping', label: '正在停止'
  })
  expect(turnStatus({ chatTurn: 'awaiting', running: true, pendingApprovals: 0, pendingQuestions: 1 })).toMatchObject({
    kind: 'answer', label: '等待你回答'
  })
  expect(turnStatus({ chatTurn: 'awaiting', running: true, pendingApprovals: 1, pendingQuestions: 0 })).toMatchObject({
    kind: 'approval', label: '等待你批准'
  })
  expect(turnStatus({ chatTurn: 'running', running: true, betweenTurns: true, pendingApprovals: 0, pendingQuestions: 0 })).toMatchObject({
    kind: 'background'
  })
  expect(turnStatus({ chatTurn: 'running', running: true, pendingApprovals: 0, pendingQuestions: 0, doing: { tool: 'Bash', title: 'pnpm test' } })).toMatchObject({
    kind: 'running', label: '正在执行 Bash', detail: 'pnpm test'
  })
  expect(turnStatus({ chatTurn: 'running', running: true, pendingApprovals: 0, pendingQuestions: 0 })).toMatchObject({
    kind: 'thinking', label: '思考中'
  })
  expect(turnStatus({ chatTurn: 'idle', running: false, pendingApprovals: 0, pendingQuestions: 0 })).toBeNull()
})

it('诊断按错误类别给建议，原始地址和日志不能进入提示词', () => {
  expect(environmentAdvice('EADDRINUSE http://private/?key=example')).toContain('端口占用')
  expect(environmentAdvice('访问失败 http://private/?key=example')).not.toContain('private')
  const prompt = environmentFixPrompt(environmentAdvice('EADDRINUSE http://private/?key=example'))
  expect(prompt).toContain('端口占用')
  expect(prompt).not.toContain('private')
  expect(prompt).toContain('最小修复')
})
