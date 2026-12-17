import { z } from 'zod'

/** 标注只保存在本机当前会话中，不保存网页地址、页面内容或图片。 */
const noteSchema = z.object({
  id: z.string(),
  label: z.string(),
  createdAt: z.number(),
  verifiedBy: z.string().nullable()
})
export type ReviewNote = z.infer<typeof noteSchema>
export const reviewChanged = 'assay:review-notes-changed'

function storageKey(id: string): string {
  return 'assay.review-notes.v1.' + id
}

export function readReviewNotes(id: string): ReviewNote[] | null {
  try {
    return z.array(noteSchema).parse(JSON.parse(localStorage.getItem(storageKey(id)) ?? '[]'))
  } catch {
    return null
  }
}

/** 每次操作重新取值，避免旧卡片覆盖后加的标注。损坏的记录不自动清空。 */
export function updateReviewNotes(id: string, update: (notes: ReviewNote[]) => ReviewNote[]): boolean {
  const notes = readReviewNotes(id)
  if (!notes) return false
  try {
    localStorage.setItem(storageKey(id), JSON.stringify(update(notes)))
    window.dispatchEvent(new Event(reviewChanged))
    return true
  } catch {
    return false
  }
}
