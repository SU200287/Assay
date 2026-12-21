// Advisory detector for consecutive identical MCP tool calls. It never blocks a call; when the
// same tool with canonically identical arguments is called 3 / 5 / 8 times in a row, the result
// gains one extra text block asking the model to inspect the previous result and change approach.
// The chain resets on any call with different arguments or another tool, and state is per MCP
// server process (one per conversation's agent).

export const REPEAT_REMINDER_THRESHOLDS = [3, 5, 8] as const

type TextBlock = { type: 'text'; text: string }
type ImageBlock = { type: 'image'; data: string; mimeType: string }
type ResultLike = { content: Array<TextBlock | ImageBlock>; isError: boolean }

const GENTLE_REMINDER =
  '注意：你正在用完全相同的参数连续调用同一个工具。先仔细看上一次的结果再决定是否继续：如果任务还没完成，换一种方法或不同的参数，不要原样重复调用。'

function detailedReminder(toolName: string, count: number, preview: string): string {
  return [
    '重复工具调用提醒：',
    `- 工具：${toolName}`,
    `- 连续相同调用：${count} 次`,
    `- 参数：${preview}`,
    '这些重复调用没有带来进展。不要再用这些完全相同的参数调用这个工具；先检查最新结果，换一种做法或参数，或者在证据已经足够时结束任务。'
  ].join('\n')
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) sorted[key] = sortValue(source[key])
    return sorted
  }
  return value
}

export function canonicalArguments(args: unknown): string {
  try {
    return JSON.stringify(sortValue(args ?? {})) ?? '{}'
  } catch {
    return String(args)
  }
}

export function previewArguments(canonical: string, cap = 500): string {
  return canonical.length <= cap ? canonical : `${canonical.slice(0, cap)}…（还有 ${canonical.length - cap} 个字符）`
}

export type RepeatReminder = <T extends ResultLike>(toolName: string, args: unknown, result: T) => T

export function createRepeatReminder(thresholds: readonly number[] = REPEAT_REMINDER_THRESHOLDS): RepeatReminder {
  const sorted = [...thresholds].filter((value) => Number.isInteger(value) && value >= 2).sort((a, b) => a - b)
  let lastSignature: string | null = null
  let consecutive = 0

  return (toolName, args, result) => {
    const canonical = canonicalArguments(args)
    const signature = `${toolName}\u0000${canonical}`
    if (signature === lastSignature) {
      consecutive += 1
    } else {
      lastSignature = signature
      consecutive = 1
    }
    if (sorted.length === 0 || !sorted.includes(consecutive)) return result
    const detailed = consecutive > sorted[0]!
    const reminder = detailed ? detailedReminder(toolName, consecutive, previewArguments(canonical)) : GENTLE_REMINDER
    return {
      ...result,
      content: [...result.content, { type: 'text' as const, text: reminder }]
    }
  }
}
