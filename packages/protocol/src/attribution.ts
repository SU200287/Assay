import { z } from 'zod'
import { AgentKind } from './task'

// 行级归属只记“这一行的内容曾经由哪个 Agent 在哪一轮写入”。读取时客户端按内容重新计算哈希：
// 当前行内容变了（被人工改过），就匹配不到旧记录，这一行自动回到“你”。不做行号或 CRDT，
// 同一文件里内容完全相同的行会共享同一条归属，这是最小数据层接受的取舍。
export const AttributionLine = z.object({
  // lineHash 的结果：行内容的 64 位摘要，不是行号。
  hash: z.string().min(1).max(64),
  // 写入这一行的 Agent。
  agent: AgentKind,
  // 写入发生在哪一轮（会话 stage）。
  stageId: z.string().min(1).max(200),
  // 最近一次被 Agent 写入的时间，毫秒时间戳。
  at: z.number()
})
export type AttributionLine = z.infer<typeof AttributionLine>

// 一次记录的结果：recorded 是本次真正写入的行数，total 是该文件当前保存的归属行数。
export const AttributionRecord = z.object({
  recorded: z.number().int().nonnegative(),
  total: z.number().int().nonnegative()
})
export type AttributionRecord = z.infer<typeof AttributionRecord>

const MAX_LINE_CHARS = 4_000
const MAX_LINES = 20_000
// 一次提交的总字符上限，避免整文件写入把 core 的内存和 RPC 帧撑爆。
const MAX_TOTAL_CHARS = 1_000_000

// 客户端提交的行内容；每行和总量都有上限，超限按参数错误拒绝。
export const AttributionLines = z
  .array(z.string().max(MAX_LINE_CHARS))
  .max(MAX_LINES)
  .refine((lines) => lines.reduce((total, line) => total + line.length, 0) <= MAX_TOTAL_CHARS)

// 64 位内容摘要：两组不同种子的 FNV-1a 32 位拼起来。协议层和渲染层共用，
// 保证“记录时算的哈希”和“显示时算的哈希”永远一致。
export function lineHash(text: string): string {
  // 统一去掉行尾 \r，diff 与工具输入可能一个用 CRLF 一个用 LF。
  const content = text.endsWith('\r') ? text.slice(0, -1) : text
  return `${fnv1a(content, 0x811c9dc5)}${fnv1a(content, 0x9e3779b9)}`
}

function fnv1a(text: string, seed: number): string {
  let hash = seed >>> 0
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}
