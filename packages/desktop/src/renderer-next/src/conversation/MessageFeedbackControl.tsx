import { useEffect, useState } from 'react'
import { FEEDBACK_CATEGORIES, FEEDBACK_CATEGORY_LABELS, type FeedbackCategory, type FeedbackRating, type RpcConnection } from '@antumi/protocol'
import {
  ensureConversationFeedback,
  feedbackKey,
  removeMessageFeedback,
  saveMessageFeedback,
  useConversationFeedback
} from './message-feedback'
import './message-feedback.css'

// Thumbs up / down on a finalized assistant reply. Negative feedback can carry a category and a
// free-form note; everything is stored with the conversation and never sent to the model. Clicking
// the active thumb again removes the feedback.
export function MessageFeedbackControl({
  rpc,
  conversationId,
  stageId,
  itemId
}: {
  rpc: RpcConnection
  conversationId: string
  stageId: string
  itemId: string
}) {
  const state = useConversationFeedback(conversationId)
  const feedback = state.items.get(feedbackKey(stageId, itemId))
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [category, setCategory] = useState<FeedbackCategory | ''>('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void ensureConversationFeedback(rpc, conversationId)
  }, [rpc, conversationId])

  const storedUpdatedAt = feedback?.updatedAt ?? 0
  useEffect(() => {
    if (!feedback) {
      setCategory('')
      setNote('')
      return
    }
    setCategory(feedback.category ?? '')
    setNote(feedback.note ?? '')
  }, [storedUpdatedAt])

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  const rate = (rating: FeedbackRating) => {
    if (feedback?.rating === rating) {
      void run(async () => {
        await removeMessageFeedback(rpc, { conversationId, stageId, itemId })
        setDetailsOpen(false)
      })
      return
    }
    void run(async () => {
      await saveMessageFeedback(rpc, { conversationId, stageId, itemId, rating })
      setDetailsOpen(rating === 'negative')
    })
  }

  const saveDetails = () => {
    void run(async () => {
      await saveMessageFeedback(rpc, {
        conversationId,
        stageId,
        itemId,
        rating: 'negative',
        category: category === '' ? null : category,
        note: note.trim()
      })
      setDetailsOpen(false)
    })
  }

  return (
    <span className="message-feedback">
      <button
        type="button"
        className="message-action message-feedback-button"
        data-active={feedback?.rating === 'positive' || undefined}
        title={feedback?.rating === 'positive' ? '取消“有帮助”' : '有帮助'}
        aria-pressed={feedback?.rating === 'positive'}
        disabled={busy}
        onClick={() => rate('positive')}
      >
        👍
      </button>
      <button
        type="button"
        className="message-action message-feedback-button"
        data-active={feedback?.rating === 'negative' || undefined}
        title={feedback?.rating === 'negative' && !detailsOpen ? '取消“没帮助”' : '没帮助'}
        aria-pressed={feedback?.rating === 'negative'}
        disabled={busy}
        onClick={() => rate('negative')}
      >
        👎
      </button>
      {feedback?.rating === 'negative' && !detailsOpen ? (
        <button type="button" className="message-action" disabled={busy} onClick={() => setDetailsOpen(true)}>
          {feedback.category || feedback.note ? '改原因' : '补充原因'}
        </button>
      ) : null}
      {feedback?.rating === 'negative' && !detailsOpen && feedback.category ? (
        <span className="message-feedback-summary">{FEEDBACK_CATEGORY_LABELS[feedback.category]}</span>
      ) : null}
      {detailsOpen && feedback?.rating === 'negative' ? (
        <div className="message-feedback-popover" role="dialog" aria-label="反馈原因">
          <select
            className="message-feedback-select"
            aria-label="反馈分类"
            value={category}
            onChange={(event) => setCategory(event.target.value as FeedbackCategory | '')}
          >
            <option value="">不选分类</option>
            {FEEDBACK_CATEGORIES.map((value) => (
              <option key={value} value={value}>{FEEDBACK_CATEGORY_LABELS[value]}</option>
            ))}
          </select>
          <textarea
            className="message-feedback-note"
            rows={2}
            value={note}
            placeholder="可选：具体哪里不对，或你期望的结果"
            onChange={(event) => setNote(event.target.value)}
          />
          <div className="message-feedback-popover-actions">
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setDetailsOpen(false)}>取消</button>
            <button type="button" className="btn primary" disabled={busy} onClick={saveDetails}>保存</button>
          </div>
        </div>
      ) : null}
      {error ? <span className="message-feedback-error" role="alert">{error}</span> : null}
    </span>
  )
}
