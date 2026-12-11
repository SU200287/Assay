import { useEffect, useMemo, useRef, useState } from 'react'
import { RpcError, type VisualizationReference } from '@antumi/protocol'
import { useCore } from '../core/core'
import { confirmAction } from '../ui/confirm'
import { Icon } from '../ui/Icon'
import {
  VisualizationMessage,
  visualizationState,
  type VisualizationPanel
} from '../ui/visualization-bridge'
import './chat-visualization.css'

export type VisualizationScope = { conversationId: string; stageId: string }

const OUTSIDE = 'visualization-outside-workspace'

function restored(key: string): unknown {
  try {
    return visualizationState(JSON.parse(localStorage.getItem(key) ?? 'null'))
  } catch {
    return null
  }
}

function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path
}

/**
 * 回复里的 Codex 内联可视化。
 *
 * 文件由 core 读取，在独立 sandbox iframe 里通过预加载注册的协议运行；页面不接触宿主 DOM。
 * 消息、state、控制面板都按 bridge id 校验来源，主题变化时只 postMessage 给 iframe。
 */
export function ChatVisualization({
  scope,
  reference
}: {
  scope: VisualizationScope
  reference: VisualizationReference
}) {
  const rpc = useCore((state) => state.rpc)
  const frame = useRef<HTMLIFrameElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const [generation, setGeneration] = useState(0)
  const [src, setSrc] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [outside, setOutside] = useState(false)
  const [height, setHeight] = useState(280)
  const [panels, setPanels] = useState<VisualizationPanel[]>([])
  const [controls, setControls] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [awake, setAwake] = useState(false)
  const bridge = useMemo(
    () => crypto.randomUUID(),
    [scope.conversationId, scope.stageId, reference.path, generation]
  )
  const key = `antumi.visualization:${scope.conversationId}:${scope.stageId}:${reference.path}`
  const supported = Boolean(
    rpc?.features.includes('inline-visualizations') && window.antumi?.visualizationCreate
  )
  const canAuthorize = rpc?.features.includes('scoped-agent-previews') ?? false
  const title = reference.title ?? fileName(reference.path)

  useEffect(() => {
    if (!expanded) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [expanded])

  useEffect(() => {
    if (!rpc || !supported || !container.current) return
    let canceled = false
    let pageUrl: string | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    setSrc(null)
    setError(null)
    setOutside(false)
    setPanels([])
    void rpc
      .call('visualizations.read', { ...scope, path: reference.path })
      .then(async (file) => {
        if (canceled || !container.current) return
        if (!file) {
          setError('可视化文件不可用')
          return
        }
        const { visualizationDocument, visualizationTheme } = await import(
          '../ui/visualization-document'
        )
        if (canceled || !container.current) return
        const document = visualizationDocument(
          file.contents,
          bridge,
          visualizationTheme(container.current),
          restored(key)
        )
        const url = await window.antumi?.visualizationCreate?.(document)
        if (typeof url !== 'string' || !/^antumi-visualization:\/\/document\/[a-f0-9-]+$/.test(url)) {
          throw new Error('可视化宿主不可用')
        }
        if (canceled) {
          void window.antumi?.visualizationRemove?.(url)
          return
        }
        pageUrl = url
        setSrc(url)
        timer = setTimeout(() => {
          if (!canceled) setError('可视化加载超时')
        }, 30_000)
      })
      .catch((reason) => {
        if (canceled) return
        if (
          canAuthorize &&
          reason instanceof RpcError &&
          reason.reason === OUTSIDE
        ) {
          setOutside(true)
        } else {
          setError('可视化文件不可用')
        }
      })
    const post = (data: object) =>
      frame.current?.contentWindow?.postMessage({ antumiVisualization: bridge, ...data }, '*')
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.source !== frame.current?.contentWindow) return
      // 先限制不可信 state 的大小，再交给递归 schema。
      try {
        if (JSON.stringify(event.data).length > 32_768) return
      } catch {
        return
      }
      const parsed = VisualizationMessage.safeParse(event.data)
      if (!parsed.success || parsed.data.antumiVisualization !== bridge) return
      const message = parsed.data
      if (message.kind === 'ready') {
        clearTimeout(timer)
        return
      }
      if (message.kind === 'height') {
        setHeight(Math.max(120, Math.ceil(message.height)))
        return
      }
      if (message.kind === 'controls') {
        setPanels(message.panels)
        return
      }
      if (message.kind === 'error') {
        clearTimeout(timer)
        setError('可视化运行出错')
        return
      }
      if (message.kind === 'display') {
        setExpanded(message.mode === 'fullscreen')
        post({ kind: 'response', id: message.id, result: { mode: message.mode } })
        return
      }
      if (message.kind === 'state') {
        const state = visualizationState(message.state)
        if (message.state !== null && state === null) {
          post({ kind: 'response', id: message.id, error: '可视化状态无效' })
          return
        }
        try {
          localStorage.setItem(key, JSON.stringify(state))
          post({ kind: 'response', id: message.id, result: {} })
        } catch {
          post({ kind: 'response', id: message.id, error: '可视化状态无法保存' })
        }
        return
      }
      if (message.kind === 'followup') {
        void (async () => {
          const accepted = await confirmAction({
            title: '把追问发回对话',
            description: message.prompt,
            confirmLabel: '发送'
          })
          if (canceled) return
          if (!accepted) {
            post({ kind: 'response', id: message.id, error: '已取消' })
            return
          }
          try {
            await rpc.call('conversations.send', {
              id: scope.conversationId,
              text: message.prompt
            })
            if (!canceled) post({ kind: 'response', id: message.id, result: {} })
          } catch {
            if (!canceled) post({ kind: 'response', id: message.id, error: '追问发送失败' })
          }
        })()
      }
    }
    window.addEventListener('message', onMessage)
    const updateTheme = () => {
      void import('../ui/visualization-document').then(({ visualizationTheme }) => {
        if (!canceled && container.current) {
          post({ kind: 'theme', theme: visualizationTheme(container.current) })
        }
      })
    }
    const observer = new MutationObserver(updateTheme)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette', 'style']
    })
    const appearance = window.matchMedia('(prefers-color-scheme: dark)')
    appearance.addEventListener('change', updateTheme)
    return () => {
      canceled = true
      clearTimeout(timer)
      window.removeEventListener('message', onMessage)
      observer.disconnect()
      appearance.removeEventListener('change', updateTheme)
      if (pageUrl) void window.antumi?.visualizationRemove?.(pageUrl)
    }
  }, [rpc, supported, canAuthorize, scope.conversationId, scope.stageId, reference.path, generation, bridge, key])

  const change = (panel: string, control: string, value: string | number | boolean) =>
    frame.current?.contentWindow?.postMessage(
      { antumiVisualization: bridge, kind: 'control', panel, control, value },
      '*'
    )

  const authorize = async () => {
    if (!rpc) return
    const accepted = await confirmAction({
      title: '允许读取项目外的可视化',
      description: reference.path,
      confirmLabel: '允许'
    })
    if (!accepted) return
    try {
      await rpc.call('previews.grant', {
        conversationId: scope.conversationId,
        path: reference.path
      })
      setGeneration((value) => value + 1)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  return (
    <div
      ref={container}
      className="chat-visualization"
      data-wide={reference.mode === 'wide' || undefined}
      data-expanded={expanded || undefined}
      onPointerEnter={() => setAwake(true)}
    >
      <div className="chat-visualization-head">
        <span className="chat-visualization-title">{title}</span>
        <span className="chat-visualization-actions">
          {panels.length > 0 ? (
            <button type="button" className="chat-visualization-link" aria-expanded={controls} onClick={() => setControls(!controls)}>
              调整
            </button>
          ) : null}
          <button type="button" className="chat-visualization-link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? '收起' : '放大'}
          </button>
          <button
            type="button"
            className="chat-visualization-icon"
            aria-label="重新加载可视化"
            title="重新加载"
            onClick={() => setGeneration((value) => value + 1)}
          >
            <Icon name="refresh" size={12} />
          </button>
        </span>
      </div>
      {!supported ? (
        <p className="chat-visualization-note">当前版本不支持内联可视化</p>
      ) : (
        <>
          {error ? <div className="chat-visualization-note" role="status">{error}</div> : null}
          {outside ? (
            <p className="chat-visualization-note">
              文件在工作区外。
              <button type="button" className="chat-visualization-link" onClick={() => void authorize()}>
                允许读取
              </button>
            </p>
          ) : !src && !error ? (
            <p className="chat-visualization-note">正在准备可视化…</p>
          ) : null}
          {src ? (
            <iframe
              ref={frame}
              key={generation}
              title={title}
              className="chat-visualization-frame"
              src={src}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              {...(expanded ? {} : { style: { height: Math.min(800, height) } })}
              inert={!awake && !expanded}
            />
          ) : null}
          {controls && panels.length > 0 ? (
            <div className="chat-visualization-controls">
              {panels.map((panel) => (
                <fieldset key={panel.id}>
                  <legend>{panel.label || title}</legend>
                  {panel.controls.map((control) => (
                    <label key={control.id}>
                      <span>
                        {control.label}
                        {control.type === 'range' ? (
                          <span className="chat-visualization-control-value" aria-hidden="true">
                            {String(control.value)}
                            {control.unit}
                          </span>
                        ) : null}
                      </span>
                      {control.type === 'select' ? (
                        <select
                          className="chat-visualization-control"
                          value={String(control.value)}
                          onChange={(event) => change(panel.id, control.id, event.target.value)}
                        >
                          {control.options.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      ) : control.type === 'toggle' ? (
                        <input
                          type="checkbox"
                          checked={control.value === true}
                          onChange={(event) => change(panel.id, control.id, event.target.checked)}
                        />
                      ) : (
                        <input
                          className="chat-visualization-control"
                          type={control.type}
                          value={String(control.value)}
                          min={control.type === 'range' ? control.min : undefined}
                          max={control.type === 'range' ? control.max : undefined}
                          step={control.type === 'range' ? control.step ?? 1 : undefined}
                          onChange={(event) =>
                            change(
                              panel.id,
                              control.id,
                              control.type === 'range' ? Number(event.target.value) : event.target.value
                            )
                          }
                        />
                      )}
                    </label>
                  ))}
                </fieldset>
              ))}
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}
