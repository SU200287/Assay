import { expect, it } from 'vitest'
import { handoffHistory } from './conversation-handoff'

it('单条要求未超总预算时不做节选，极小预算也不会溢出', () => {
  const message = {
    sequence: 1,
    role: 'user' as const,
    agent: 'codex' as const,
    complete: true,
    text: '请保留这段完整内容'.repeat(100)
  }
  expect(handoffHistory([message], 1200)).toContain(message.text)
  expect(handoffHistory([message], 15).length).toBeLessThanOrEqual(15)
})

it('短交接完整保留，长交接优先首条要求、未完成和最近对话并按序回查', () => {
  const messages = Array.from({ length: 100 }, (_, i) => ({
    sequence: i + 1,
    role: i === 0 ? 'user' as const : 'assistant' as const,
    agent: 'codex' as const,
    complete: i !== 25,
    text: '正文'.repeat(100)
  }))
  expect(handoffHistory(messages.slice(0, 2))).toContain(messages[0]!.text)
  const history = handoffHistory(messages, 1800)
  expect(history.length).toBeLessThanOrEqual(1800)
  expect(history).toContain('#1 user')
  expect(history).toContain('#26 assistant')
  expect(history).toContain('#100 assistant')
  expect(history).toContain('省略')
  expect(history.indexOf('#26 assistant')).toBeLessThan(history.indexOf('#100 assistant'))
})
