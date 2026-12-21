import { z } from 'zod'

// Feedback on a finalized assistant reply. It is stored beside the conversation, never sent to the
// model and never used to change the conversation's chat history.

export const FEEDBACK_CATEGORIES = [
  'task-result',
  'instruction-following',
  'product-interaction',
  'service-stability',
  'resource-cost',
  'security-privacy-permission',
  'other'
] as const
export const FeedbackCategory = z.enum(FEEDBACK_CATEGORIES)
export type FeedbackCategory = z.infer<typeof FeedbackCategory>

export const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  'task-result': '任务结果',
  'instruction-following': '指令遵循',
  'product-interaction': '交互体验',
  'service-stability': '服务稳定性',
  'resource-cost': '耗时与成本',
  'security-privacy-permission': '安全、隐私与权限',
  other: '其他'
}

export const FeedbackRating = z.enum(['positive', 'negative'])
export type FeedbackRating = z.infer<typeof FeedbackRating>

export const MessageFeedback = z.object({
  conversationId: z.string().uuid(),
  stageId: z.string().min(1).max(200),
  itemId: z.string().min(1).max(300),
  rating: FeedbackRating,
  category: FeedbackCategory.nullable(),
  note: z.string().max(2000).nullable(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type MessageFeedback = z.infer<typeof MessageFeedback>

export const FeedbackConversationRef = z.object({ conversationId: z.string().uuid() })
export type FeedbackConversationRef = z.infer<typeof FeedbackConversationRef>

export const FeedbackRef = z.object({
  conversationId: z.string().uuid(),
  stageId: z.string().min(1).max(200),
  itemId: z.string().min(1).max(300)
})
export type FeedbackRef = z.infer<typeof FeedbackRef>

export const MessageFeedbackPut = FeedbackRef.extend({
  rating: FeedbackRating,
  category: FeedbackCategory.nullable().optional(),
  note: z.string().trim().max(2000).optional()
})
export type MessageFeedbackPut = z.infer<typeof MessageFeedbackPut>
