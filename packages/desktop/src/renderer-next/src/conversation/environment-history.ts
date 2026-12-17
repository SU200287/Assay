import { z } from 'zod'

/** 复验只记录时间和探测结果，日志、路径与服务地址均不写入历史。 */
const check = z.object({
  at: z.number().int().nonnegative(),
  result: z.enum(['running', 'failed', 'unknown'])
}).strict()
type Check = z.infer<typeof check>
const history = z.array(check).max(10)

export function readChecks(raw: string | null): Check[] {
  try {
    return raw ? history.parse(JSON.parse(raw)) : []
  } catch {
    return []
  }
}

export function addCheck(entries: Check[], at: number, result: Check['result']): Check[] {
  return [{ at, result }, ...entries.slice(0, 9)]
}

export function environmentChecks(id: string): Check[] {
  try {
    return readChecks(localStorage.getItem('assay.environment-checks.' + id))
  } catch {
    return []
  }
}

export function saveEnvironmentCheck(id: string, result: Check['result']) {
  const entries = addCheck(environmentChecks(id), Date.now(), result)
  try {
    localStorage.setItem('assay.environment-checks.' + id, JSON.stringify(entries))
    return { entries, saved: true }
  } catch {
    return { entries, saved: false }
  }
}
