import { validChatReferences, type ChatReference, type ChatItem } from '@antumi/protocol'

type TurnTiming = { ttftMs: number | null; decodeMs: number | null; toolMs: number | null }

// An item as a driver writes it; the book stamps the stage, revision and first-seen time.
export type ChatItemBody = ChatItem extends infer Item
  ? Item extends ChatItem
    ? Omit<Item, 'stageId' | 'revision' | 'at'>
    : never
  : never

export type ChatChanges = { items: ChatItem[]; deltas: Array<{ itemId: string; append: string }> }

// A turn that failed because the account's usage limit was reached, as either agent says so:
// its words, and when the limit lifts if it said.
export type UsageLimitHit = { message: string | null; resetsAt: number | null }

const MAX_TEXT = 20_000

// Keeps a tool's output or input readable in the list without holding a whole log in memory.
export function clip(text: string, max = MAX_TEXT): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…（已截断，共 ${text.length} 字）`
}

// One stage's items in the order they first appeared.
export class ChatItems {
  private readonly items = new Map<string, ChatItem>()
  private readonly order: string[] = []
  private readonly changed = new Set<string>()
  private deltas = new Map<string, string>()
  private notices = 0
  private readonly references = new Map<string, ChatReference[]>()
  private readonly deliveries = new Map<string, 'submitted' | 'undelivered' | 'uncertain'>()

  beginDelivery(ref: string): void {
    this.deliveries.set(`u:${ref}`, 'uncertain')
  }

  rememberDelivery(ref: string, delivery: 'submitted' | 'undelivered', at: number): void {
    const id = `u:${ref}`
    if (this.deliveries.get(id) === 'submitted') return
    this.deliveries.set(id, delivery)
    const item = this.items.get(id)
    if (item?.kind === 'user') this.put({ ...item, delivery }, at)
  }

  delivery(ref: string): 'submitted' | 'undelivered' | 'uncertain' | undefined {
    return this.deliveries.get(`u:${ref}`)
  }

  rememberReferences(ref: string, references: ChatReference[]): void {
    this.references.set(`u:${ref}`, references)
  }

  constructor(private readonly stageId: string, private readonly now: () => number = () => Date.now()) {}

  // Stream timing for the turn under way: the first delta and every streamed item's span. Each
  // turn's timings are consumed by the turn item written at its end.
  private streamFirstAt: number | null = null
  private readonly streamSpans = new Map<string, { first: number; last: number }>()

  private takeTiming(turnEndAt: number, durationMs: number | null): TurnTiming | null {
    const turnStart = durationMs !== null ? turnEndAt - durationMs : null
    const spans = [...this.streamSpans.values()].filter((span) => turnStart === null || span.first >= turnStart)
    const decodeTotal = spans.reduce((total, span) => total + Math.max(0, span.last - span.first), 0)
    const firstAt = this.streamFirstAt
    const ttftMs = turnStart !== null && firstAt !== null && firstAt >= turnStart ? firstAt - turnStart : null
    let toolMs: number | null = null
    if (turnStart !== null) {
      let total = 0
      let any = false
      for (const item of this.items.values()) {
        if (item.kind !== 'tool' || item.status === 'running' || item.durationMs === undefined) continue
        if (item.at < turnStart) continue
        total += item.durationMs
        any = true
      }
      toolMs = any ? total : null
    }
    this.streamFirstAt = null
    this.streamSpans.clear()
    if (ttftMs === null && decodeTotal === 0 && toolMs === null) return null
    return { ttftMs, decodeMs: decodeTotal > 0 ? decodeTotal : null, toolMs }
  }

  get(id: string): ChatItem | undefined {
    return this.items.get(id)
  }

  put(body: ChatItemBody, at: number): ChatItem {
    if (body.kind === 'user') {
      const delivery = this.deliveries.get(body.id)
      if (delivery && delivery !== 'uncertain') body = { ...body, delivery }
      const references = body.references ?? this.references.get(body.id)
      if (references) body = { ...body, references: validChatReferences(body.text, references) }
    }
    const previous = this.items.get(body.id)
    if (body.kind === 'turn' && body.timing === undefined) {
      if (previous?.kind === 'turn' && previous.timing !== undefined) {
        body = { ...body, timing: previous.timing }
      } else {
        const timing = this.takeTiming(at, body.durationMs ?? null)
        if (timing !== null) body = { ...body, timing }
      }
    }
    const item: ChatItem = { ...body, stageId: this.stageId, revision: (previous?.revision ?? 0) + 1, at: previous?.at ?? at }
    if (!previous) {
      this.order.push(body.id)
    }
    this.items.set(body.id, item)
    this.changed.add(body.id)
    return item
  }

  // An imported snapshot already owns its revision, including after an atomic rewrite.
  restore(item: ChatItem): void {
    const previous = this.items.get(item.id)
    if (previous && previous.revision > item.revision) return
    if (!previous) this.order.push(item.id)
    const restored = item.kind === 'user' && item.references
      ? { ...item, stageId: this.stageId, references: validChatReferences(item.text, item.references) }
      : { ...item, stageId: this.stageId }
    this.items.set(item.id, restored)
    this.changed.add(item.id)
  }

  // Streamed text: sent on as a delta unless the whole item goes out in the same batch anyway.
  append(id: string, text: string, at: number = this.now()): void {
    const item = this.items.get(id)
    if (!text || !item || (item.kind !== 'assistant' && item.kind !== 'reasoning')) {
      return
    }
    this.items.set(id, { ...item, text: item.text + text })
    this.deltas.set(id, (this.deltas.get(id) ?? '') + text)
    if (this.streamFirstAt === null || at < this.streamFirstAt) this.streamFirstAt = at
    const span = this.streamSpans.get(id)
    if (span) span.last = Math.max(span.last, at)
    else this.streamSpans.set(id, { first: at, last: at })
  }

  // Calls still running when their turn ends never finish: the turn stopped under them.
  // keepBackground: a turn ending leaves what the agent runs in the background running; only the
  // agent's own exit takes those with it.
  settleTools(status: 'interrupted' | 'failed', at: number, keepBackground = false): void {
    for (const item of this.list()) {
      if (item.kind === 'tool' && item.status === 'running' && !(keepBackground && item.background)) this.put({ ...item, status }, at)
    }
  }

  // One of the user's MCP servers the agent could not start or reach: once per server, however
  // often the agent says so.
  mcpUnreachable(name: string, at: number): void {
    this.notice('warning', `MCP 服务器 ${name} 没连上，这个会话用不了它的工具。可以在 设置 → MCP 里测试连接看原因。`, at, { id: `mcp:${name}` })
  }

  notice(
    level: 'info' | 'warning' | 'error',
    text: string,
    at: number,
    options: { id?: string; action?: { kind: 'retryTurn'; userItemId: string; stop?: boolean } | null } = {}
  ): void {
    this.put({ id: options.id ?? `n:${++this.notices}`, kind: 'notice', level, text, ...(options.action !== undefined ? { action: options.action } : {}) }, at)
  }

  // Follows a turn that failed on the account's usage limit: limit:<ref> after turn:<ref>. What is
  // done about it is core's to say; until it does, the limit only waits.
  usageLimit(turnId: string, hit: UsageLimitHit, at: number): void {
    const id = `limit:${turnId.replace(/^turn:/, '')}`
    this.put({ id, kind: 'usageLimit', message: hit.message, resetsAt: hit.resetsAt, autoContinue: false, status: 'waiting', continueAt: null, continuedAt: null, error: null }, at)
  }

  list(): ChatItem[] {
    return this.order.flatMap((id) => {
      const item = this.items.get(id)
      return item ? [item] : []
    })
  }

  // What changed since the last drain. A changed item goes out whole, so its deltas are dropped:
  // the snapshot already holds their text.
  drain(): ChatChanges {
    const items = [...this.changed].flatMap((id) => {
      const item = this.items.get(id)
      return item ? [item] : []
    })
    const deltas = [...this.deltas].flatMap(([itemId, append]) => (this.changed.has(itemId) ? [] : [{ itemId, append }]))
    this.changed.clear()
    this.deltas = new Map()
    return { items, deltas }
  }
}
