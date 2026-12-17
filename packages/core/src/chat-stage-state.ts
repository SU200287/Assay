import type { ChatContextUse, ChatItem, ChatModel, ChatTodo } from '@antumi/protocol'
import type { ChatItems } from './chat-items'

type StateItem = Extract<ChatItem, { kind: 'state' }>
export type StageStateFields = Omit<StateItem, 'id' | 'kind' | 'stageId' | 'revision' | 'at'>

const INITIAL: StageStateFields = {
  permissionMode: null,
  permissionModes: [],
  model: null,
  models: [],
  effort: null,
  context: null,
  todos: [],
  activity: null,
  turnUsage: null,
  queued: null,
  queue: [],
  // ChatHost fills these from the queue's pause records; drivers keep the initial values.
  queuePaused: false,
  queuePauseReason: null,
  steerable: false,
  commands: []
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// A stage's options, progress and queue as one item the composer reads. Drivers change fields as
// frames come in and publish once per record, so a burst of frames sends one update.
// How many checklist changes one turn keeps for grouping its activity, and how many turns keep
// their history: enough for a long job, bounded for a long session.
const MAX_TODO_HISTORY = 500
const MAX_TODO_TURNS = 20

export class StageState {
  private fields: StageStateFields = INITIAL
  private published: StageStateFields | null = null
  private readonly todoHistory = new Map<string, Array<{ at: number; todos: ChatTodo[] }>>()
  // The turn whose checklist item holds the plan on show. A later turn that only advances the
  // same steps keeps that item instead of putting a second copy under the user's new message.
  private todoOwner: string | null = null

  constructor(private readonly items: ChatItems) {}

  get current(): StageStateFields {
    return this.fields
  }

  set(patch: Partial<StageStateFields>): void {
    this.fields = { ...this.fields, ...patch }
  }

  setModels(models: ChatModel[]): void {
    this.set({ models })
  }

  setContext(context: ChatContextUse): void {
    // 新读数落地，旧的一次清空（/clear、没有剩余量的压缩）不再算数。
    this.set({ context, contextCleared: false })
  }

  // The agent wiped the conversation: what the last request read no longer fills this one.
  // Null with the flag, so a client shows nothing rather than the figure from before.
  clearContext(): void {
    this.set({ context: null, contextCleared: true })
  }

  // The checklist changed during the turn `ref`: the stage's state and that turn's todos item follow.
  setTodos(todos: ChatTodo[], ref: string | null, at: number): void {
    if (same(todos, this.fields.todos)) return
    // A turn that reports no steps of its own (an agent relisting its plan) says nothing new: keep
    // the checklist and its state rather than emptying them under the user's next message.
    if (!todos.length && this.fields.todos.length && ref !== null && ref !== this.todoOwner) return
    const previous = this.fields.todos
    this.set({ todos })
    if (ref === null) return
    if (this.todoOwner === null) this.todoOwner = ref
    else if (this.todoOwner !== ref) {
      // Same steps in the same order, with statuses advanced: this is the plan already on show,
      // not a new one, so its item stays on the turn that introduced it.
      const carried = previous.length === todos.length &&
        todos.every((todo, index) => todo.content === previous[index]?.content)
      if (!carried) this.todoOwner = ref
    }
    const owner = this.todoOwner
    const history = [...(this.todoHistory.get(owner) ?? []), { at, todos }].slice(-MAX_TODO_HISTORY)
    this.todoHistory.set(owner, history)
    if (this.todoHistory.size > MAX_TODO_TURNS) {
      const oldest = this.todoHistory.keys().next().value
      if (oldest !== undefined && oldest !== owner) this.todoHistory.delete(oldest)
    }
    this.items.put({ id: `todos:${owner}`, kind: 'todos', todos, history }, at)
  }

  endTurn(): void {
    this.set({ activity: null })
  }

  publish(at: number): void {
    if (this.published && same(this.published, this.fields)) return
    this.published = this.fields
    this.items.put({ id: 'state', kind: 'state', ...this.fields }, at)
  }
}
