// 定时发送的时间换算：与 <input type="datetime-local"> 一样，全部按本地时间读写，
// 不让时区偏移在“明天 01:00”这种默认值上偷偷改变用户的选择。
const NIGHT_HOUR = 1

const pad = (value: number) => String(value).padStart(2, '0')

/** 下一次本地时间 01:00；已经过了就是明天的 01:00。 */
export function nextNight(now: number): number {
  const at = new Date(now)
  at.setHours(NIGHT_HOUR, 0, 0, 0)
  if (at.getTime() <= now) at.setDate(at.getDate() + 1)
  return at.getTime()
}

/** 给 datetime-local 的本地时间字符串。 */
export function toLocalInput(ms: number): string {
  const at = new Date(ms)
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/** 解析 datetime-local；空值、缺分钟或非法日期都返回 null，交给界面禁用提交。 */
export function fromLocalInput(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null
  const ms = new Date(value).getTime()
  return Number.isNaN(ms) ? null : ms
}

/** 定时确认文案：配额恢复不写时间，指定时间写到分钟。 */
export function scheduleLabel(ms: number | null): string {
  if (ms === null) return '配额恢复后自动发送'
  const at = new Date(ms)
  return `定时到 ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}
