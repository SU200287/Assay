import { useEffect, useState } from 'react'
import {
  isSplitChildNeedsYou,
  type ConversationSplitBatch,
  type ConversationSplitChild,
  type ConversationSplitEvent,
  type RpcConnection
} from '@antumi/protocol'
import { useCore } from '../core/core'
import { useShell } from '../app/store'
import { rememberSplitBatches, upsertSplitBatch } from './split-cache'
import './split-panel.css'

function stateLabel(child: ConversationSplitChild): string {
  switch (child.state) {
    case 'done':
      return '已完成'
    case 'failed':
      return '失败'
    case 'sent':
      return '进行中'
    case 'waiting_approval':
      return '等你确认'
    case 'waiting_answer':
      return '等你回答'
    case 'waiting_quota':
      return '等待额度恢复'
    case 'unknown':
      return '状态无法确认'
    case 'pending':
      return child.error ? '发送失败' : child.conversationId ? '启动中' : '创建中'
  }
}

const EVENT_LABELS: Record<ConversationSplitEvent['kind'], string> = {
  created: '创建拆分批次',
  'main-sent': '主会话已发送',
  'main-failed': '主会话发送失败',
  'child-created': '创建子会话',
  'child-sent': '已发送给子会话',
  'child-follow-up': '发送追问',
  'child-waiting': '子会话等待处理',
  'child-done': '子会话完成',
  'child-failed': '子会话失败',
  'child-removed': '子会话已移除',
  retry: '重试未发送的组',
  integrate: '请求主会话整合'
}

function eventTime(at: number): string {
  return new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
}

function needsRetry(batch: ConversationSplitBatch): boolean {
  return (
    batch.children.some((child) => child.state === 'pending' && child.error !== null) ||
    (batch.main.groupId !== null && !batch.main.sent && batch.main.error !== null)
  )
}

/**
 * 主会话里的拆分批次面板：汇总需要你处理的子会话、各子会话状态与摘要、操作记录；
 * 子会话全部结束后 core 会自动整合，失败项可重试，完成后显示整合状态。
 * 数据经 splitList 初始化，由 splitChanged 实时更新。
 */
export function ConversationSplitPanel({ rpc, conversationId }: { rpc: RpcConnection; conversationId: string }) {
  const notify = useShell((state) => state.notify)
  const [batches, setBatches] = useState<ConversationSplitBatch[]>([])
  const [integrating, setIntegrating] = useState<string | null>(null)
  const [retrying, setRetrying] = useState<string | null>(null)
  const [events, setEvents] = useState<Record<string, ConversationSplitEvent[] | 'loading'>>({})
  const [openEvents, setOpenEvents] = useState<Record<string, boolean>>({})

  const refreshBatches = async () => {
    try {
      const list = await rpc.call('conversations.splitList', { id: conversationId })
      setBatches(list)
      rememberSplitBatches(conversationId, list)
    } catch {
      // 主会话刚建好或旧 core 不支持时不必打扰用户；面板自然为空。
    }
  }

  useEffect(() => {
    if (!rpc.features.includes('conversation-split')) {
      setBatches([])
      return
    }
    let cancelled = false
    setBatches([])
    void rpc
      .call('conversations.splitList', { id: conversationId })
      .then((list) => {
        if (cancelled) return
        setBatches(list)
        rememberSplitBatches(conversationId, list)
      })
      .catch(() => {})
    const off = rpc.on('conversations.splitChanged', ({ parentConversationId, batch }) => {
      if (parentConversationId !== conversationId) return
      upsertSplitBatch(batch)
      setBatches((current) => {
        const exists = current.some((each) => each.id === batch.id)
        return exists ? current.map((each) => (each.id === batch.id ? batch : each)) : [batch, ...current]
      })
    })
    return () => {
      cancelled = true
      off()
    }
  }, [rpc, conversationId])

  const loadEvents = async (batchId: string) => {
    setEvents((current) => ({ ...current, [batchId]: 'loading' }))
    try {
      const list = await rpc.call('conversations.splitEvents', { batchId })
      setEvents((current) => ({ ...current, [batchId]: list }))
    } catch (error) {
      setEvents((current) => {
        const next = { ...current }
        delete next[batchId]
        return next
      })
      notify(`读取操作记录失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const integrate = async (batch: ConversationSplitBatch) => {
    if (integrating) return
    setIntegrating(batch.id)
    try {
      await rpc.call('conversations.splitIntegrate', {
        id: conversationId,
        batchId: batch.id,
        expectedVersion: batch.version
      })
      notify('已让主会话整合子会话结论')
    } catch (error) {
      notify(`整合失败：${error instanceof Error ? error.message : String(error)}`)
      void refreshBatches()
    } finally {
      setIntegrating(null)
    }
  }

  const retryBatch = async (batch: ConversationSplitBatch) => {
    if (retrying) return
    setRetrying(batch.ref)
    try {
      const updated = await rpc.call('conversations.splitRetry', {
        ref: batch.ref,
        expectedVersion: batch.version
      })
      upsertSplitBatch(updated)
      setBatches((current) => current.map((each) => (each.id === updated.id ? updated : each)))
      notify('已开始重试未发送的会话')
    } catch (error) {
      notify(`重试失败：${error instanceof Error ? error.message : String(error)}`)
      void refreshBatches()
    } finally {
      setRetrying(null)
    }
  }

  const openChild = (id: string) => {
    useShell.getState().openChat(id)
    void useCore.getState().select(id).catch(() => {})
  }

  const visible = batches.filter(
    (batch) => batch.children.length > 0 || (batch.main.groupId !== null && !batch.main.sent)
  )
  const needsYou = visible.flatMap((batch) =>
    batch.children
      .filter((child) => isSplitChildNeedsYou(child.state))
      .map((child) => ({ batch, child }))
  )
  if (visible.length === 0 && needsYou.length === 0) return null

  return (
    <div className="split-panel" aria-label="拆分会话">
      {needsYou.length > 0 ? (
        <section className="split-needs-you" aria-label="需要你处理">
          <header>
            <strong>需要你处理</strong>
            <span>{needsYou.length}</span>
          </header>
          <ul>
            {needsYou.map(({ batch, child }) => {
              const childConversationId = child.conversationId
              return (
              <li key={`${batch.id}:${child.id}`}>
                <span className="split-needs-you-kind">
                  {child.state === 'waiting_approval' ? '审批' : '回答'}
                </span>
                <span className="split-needs-you-text" title={child.pendingRequest?.title ?? child.title}>
                  {child.title}
                  {child.pendingRequest ? ` · ${child.pendingRequest.title}` : ''}
                </span>
                {childConversationId ? (
                  <button
                    type="button"
                    className="split-panel-link"
                    onClick={() => openChild(childConversationId)}
                  >
                    打开处理
                  </button>
                ) : null}
              </li>
              )
            })}
          </ul>
        </section>
      ) : null}

      {visible.map((batch) => {
        const done = batch.children.filter((child) => child.state === 'done').length
        const total = batch.children.length
        const canIntegrate = batch.children.some((child) => child.state === 'done' && child.summary)
        const allSettled =
          total > 0 && batch.children.every((child) => child.state === 'done' || child.state === 'failed')
        const integrated = allSettled && batch.integration !== null
        const showIntegrateButton = canIntegrate && !integrated
        const retry = needsRetry(batch)
        const batchEvents = events[batch.id]
        return (
          <section className="split-batch" key={batch.id}>
            <header className="split-batch-head">
              <strong>拆分会话</strong>
              <span className="split-batch-progress">
                {total > 0
                  ? `${done} / ${total} 已完成 · v${batch.version}`
                  : `${batch.main.sent ? '主会话已发送' : '主会话发送中'} · v${batch.version}`}
              </span>
            </header>
            <ul className="split-child-list">
              {batch.children.map((child) => {
                const childId = child.conversationId
                return (
                  <li className={`split-child ${child.state}`} key={child.id}>
                    <div className="split-child-main">
                      <span className={`split-child-state ${child.state}`}>{stateLabel(child)}</span>
                      <span className="split-child-title" title={child.title}>
                        {child.title}
                      </span>
                      {childId ? (
                        <button type="button" className="split-panel-link" onClick={() => openChild(childId)}>
                          打开
                        </button>
                      ) : null}
                    </div>
                    {child.pendingRequest ? (
                      <p className="split-child-request">
                        需要你{child.pendingRequest.kind === 'approval' ? '审批' : '回答'}：
                        {child.pendingRequest.title}
                      </p>
                    ) : null}
                    {child.waitReason ? <p className="split-child-wait">{child.waitReason}</p> : null}
                    {child.summary && child.state === 'done' ? (
                      <p className="split-child-summary">{child.summary}</p>
                    ) : null}
                    {child.error ? <p className="split-child-error">{child.error}</p> : null}
                  </li>
                )
              })}
            </ul>
            {batch.main.groupId && !batch.main.sent && batch.main.error ? (
              <p className="split-child-error">主会话发送失败：{batch.main.error}</p>
            ) : null}
            {integrated || showIntegrateButton || retry ? (
              <div className="split-batch-actions">
                {integrated ? (
                  <span className="split-batch-integrated">
                    {batch.integration?.auto ? '已自动整合到主会话' : '已整合到主会话'}
                  </span>
                ) : null}
                {retry ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={retrying !== null}
                    onClick={() => void retryBatch(batch)}
                  >
                    {retrying === batch.ref ? '正在重试…' : '重试未发送的会话'}
                  </button>
                ) : null}
                {showIntegrateButton ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={integrating !== null}
                    onClick={() => void integrate(batch)}
                  >
                    {integrating === batch.id ? '正在发送…' : '让主会话整合'}
                  </button>
                ) : null}
              </div>
            ) : null}
            <details
              className="split-batch-events"
              open={openEvents[batch.id] ?? false}
              onToggle={(event) => {
                const open = event.currentTarget.open
                setOpenEvents((current) => ({ ...current, [batch.id]: open }))
                if (open) void loadEvents(batch.id)
              }}
            >
              <summary>操作记录</summary>
              {batchEvents === 'loading' ? (
                <p className="split-event-empty">加载中…</p>
              ) : batchEvents?.length ? (
                <ul>
                  {batchEvents.map((item) => (
                    <li key={item.id}>
                      <time>{eventTime(item.at)}</time>
                      <span>{EVENT_LABELS[item.kind] ?? item.kind}</span>
                      <small>{item.actor === 'user' ? '用户' : '系统'}</small>
                      {item.detail ? <span className="split-event-detail">{item.detail}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : batchEvents ? (
                <p className="split-event-empty">暂无记录</p>
              ) : null}
            </details>
          </section>
        )
      })}
    </div>
  )
}
