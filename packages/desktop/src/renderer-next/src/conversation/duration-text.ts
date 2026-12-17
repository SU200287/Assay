// 会话里的用时文案：不足 60 秒保持原来的秒读法，达到 60 秒后统一显示成 “X分Y秒”，
// 避免长时间的步骤/回合显示成 “1385s” 这类难以一眼换算的数字。

/** 把毫秒换算成中文分秒读法（用于达到 60 秒后的显示）；按四舍五入后的总秒数拆分，避免出现 “1分60秒”。 */
export function minutesSecondsLabel(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}分${seconds}秒`
}

/** 步骤标题、工具耗时等通用标签：不足一秒 <1s，不足一分钟 Xs，达到一分钟 X分Y秒。 */
export function durationLabel(ms: number): string {
  const value = Math.max(0, ms)
  if (value < 1000) return '<1s'
  const totalSeconds = Math.round(value / 1000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  return minutesSecondsLabel(value)
}

/**
 * 进行中的工具/思考计时：一分钟内保留十分位，和 Antumi 的计时一致；
 * 达到一分钟就切成中文分秒，不再继续显示大秒数。
 */
export function elapsedLabel(ms: number): string {
  const value = Math.max(0, ms)
  if (value < 60_000 && Math.round(value / 1000) < 60) {
    return `${Math.max(0.1, value / 1000).toFixed(1)}s`
  }
  return minutesSecondsLabel(value)
}

/** 回合统计里的中文用时：一分钟内保留整数秒，达到一分钟显示 “X分Y秒”。 */
export function chineseDurationLabel(ms: number): string {
  const value = Math.max(0, ms)
  if (value < 60_000 && Math.round(value / 1000) < 60) return `${Math.round(value / 1000)}秒`
  return minutesSecondsLabel(value)
}

/** 回合统计里的思考用时：一分钟内保留一位小数秒，达到一分钟显示 “X分Y秒”。 */
export function chineseElapsedLabel(ms: number): string {
  const value = Math.max(0, ms)
  if (value < 60_000 && Math.round(value / 1000) < 60) return `${(value / 1000).toFixed(1)}秒`
  return minutesSecondsLabel(value)
}
