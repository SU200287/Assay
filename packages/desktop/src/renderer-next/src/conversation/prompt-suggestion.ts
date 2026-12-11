// Agent 预测的下一条提示只在“空、闲、无附件、无请求”的输入框里以 ghost placeholder 出现。
// 用户按 Esc 关掉后，同一条建议不再出现；建议内容变化时会重新出现。
export function promptSuggestionFor(input: {
  suggestion: string | null | undefined
  dismissed: string | null
  text: string
  imageCount: number
  reply: boolean
  pending: boolean
  idle: boolean
  sending: boolean
  triggerOpen: boolean
}): string | null {
  if (!input.idle || input.sending || input.pending || input.triggerOpen) return null
  if (input.text !== '' || input.imageCount > 0 || input.reply) return null
  const suggestion = input.suggestion?.trim()
  if (!suggestion || suggestion === input.dismissed) return null
  return suggestion
}
