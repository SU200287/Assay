export type QueueControl = {
  /** 按下后是否会真正执行；禁用时 reason 说明原因，直接放进按钮 title。 */
  disabled: boolean
  reason: string | null
}

export type QueueControlsState = {
  paused: boolean
  /** 展示用原因：core 自动暂停时的说明，没有就用“队列已暂停”。 */
  pauseReason: string | null
  pause: QueueControl
  resume: QueueControl
  clear: QueueControl
}

const UNSUPPORTED = '当前 core 不支持暂停队列'
const BUSY = '正在处理上一条队列操作'
const EMPTY = '没有排队消息'

/**
 * 派生暂停 / 继续 / 清空的可用状态。纯函数让按钮的禁用原因只在一处决定，
 * 避免出现“看起来能点、点了却没反应”的死控件。
 */
export function queueControlsState(input: {
  supported: boolean
  paused: boolean
  pauseReason?: string | null
  queueLength: number
  busy: boolean
}): QueueControlsState {
  const pause: QueueControl = {
    disabled: !input.supported || input.paused || input.busy || input.queueLength === 0,
    reason: !input.supported
      ? UNSUPPORTED
      : input.paused
        ? '队列已暂停'
        : input.busy
          ? BUSY
          : input.queueLength === 0
            ? EMPTY
            : null
  }
  const resume: QueueControl = {
    disabled: !input.supported || !input.paused || input.busy,
    reason: !input.supported
      ? UNSUPPORTED
      : !input.paused
        ? '队列没有暂停'
        : input.busy
          ? BUSY
          : null
  }
  const clear: QueueControl = {
    disabled: !input.supported || input.queueLength === 0 || input.busy,
    reason: !input.supported
      ? UNSUPPORTED
      : input.queueLength === 0
        ? EMPTY
        : input.busy
          ? BUSY
          : null
  }
  return {
    paused: input.paused,
    pauseReason: input.paused ? (input.pauseReason?.trim() || '队列已暂停') : null,
    pause,
    resume,
    clear
  }
}

/**
 * 异步队列操作的同步闸门。setState 要到下一次渲染才生效，连点两下时按钮的 disabled
 * 还来不及更新；这个 Set 在事件处理函数里同步拦截，保证同一个动作只发一次请求。
 * key 以会话 id 开头，切换会话后旧会话的请求不会挡住新会话。
 */
export type QueueActionGuard = {
  begin(key: string): boolean
  end(key: string): void
  holds(key: string): boolean
  busy(prefix?: string): boolean
}

export function createQueueActionGuard(): QueueActionGuard {
  const inFlight = new Set<string>()
  return {
    begin(key) {
      if (inFlight.has(key)) return false
      inFlight.add(key)
      return true
    },
    end(key) {
      inFlight.delete(key)
    },
    holds(key) {
      return inFlight.has(key)
    },
    busy(prefix = '') {
      if (!prefix) return inFlight.size > 0
      for (const key of inFlight) {
        if (key.startsWith(prefix)) return true
      }
      return false
    }
  }
}

/**
 * “全部发送”只处理按下那一刻的队列。快照避免等待第一条发送时新入队的消息被误带进这一批，
 * 也避免 core 推送的新数组让循环边界在中途变化。
 */
export function queueBatchSnapshot(queue: readonly { ref: string }[]): string[] {
  return queue.map((message) => message.ref)
}
