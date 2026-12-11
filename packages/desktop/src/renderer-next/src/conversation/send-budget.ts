// 一次发送必须有上限：core 迟迟不回执时（连接半开、回复丢失），界面不能永远停在“发送中”。
// 与 Orca 的发送预算一致：超时按“结果未知”处理，先查回执，确认没送达才把草稿放回输入框。
export const SEND_BUDGET_MS = 30_000
/** 回执查询本身也要有上限；查不到时按结果未知继续走恢复流程。 */
export const SEND_STATUS_BUDGET_MS = 10_000

/** 包住一次发送或回执查询；只在超时那一刻拒绝，不取消底层请求，避免重发已经写入的消息。 */
export function withinSendBudget<T>(work: Promise<T>, ms = SEND_BUDGET_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('发送请求超时，结果未确认')), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}
