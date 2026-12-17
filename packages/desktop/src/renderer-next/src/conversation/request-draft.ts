import { z } from 'zod'

/** 只保存回答内容，审批决定和权限模式始终由用户重新选择。 */
const answer = z.object({
  step: z.number().int().nonnegative().default(0),
  picked: z.record(z.string(), z.array(z.string())).default({}),
  typed: z.record(z.string(), z.string()).default({}),
  typing: z.record(z.string(), z.boolean()).default({}),
  note: z.string().default('')
})
type Answer = z.infer<typeof answer>

export function answerKey(id: string, item: { stageId: string; id: string; requestId: string }): string {
  return 'assay.answer.' + JSON.stringify([id, item.stageId, item.id, item.requestId])
}

export function readAnswer(key: string): Answer {
  try {
    return answer.parse(JSON.parse(localStorage.getItem(key) ?? '{}'))
  } catch {
    return answer.parse({})
  }
}

export function saveAnswer(key: string, draft: Answer): boolean {
  try {
    if (draft.step || draft.note || Object.keys(draft.picked).length || Object.keys(draft.typed).length ||
        Object.keys(draft.typing).length) {
      localStorage.setItem(key, JSON.stringify(draft))
    } else {
      localStorage.removeItem(key)
    }
    return true
  } catch {
    return false
  }
}

export function clearAnswer(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    // 存储被禁用时，已成功提交的回答不应被当作失败再次发送。
  }
}
