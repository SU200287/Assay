import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { effortLabel } from './effort-label'
import { effortDescription, effortEnglish, energyColorVar, energyPercent } from './energy-effort'

/**
 * 推理强度能量卡：拖动或点击轨道切换档位，松手吸附到最近一档。
 *
 * - 轨道渐变与拇指柔光取自能量光谱，只表达推理强弱。
 * - 键盘支持 ←/→、Home/End；角色为 slider，读屏能读出当前档位。
 * - allowDefault 时显示「恢复默认」按钮，对应空字符串档位。
 * - 最右的 ∞ 按钮跳到最后（最强）一档，再点一次回到跳转前的档位。
 */
export function EffortEnergySlider({
  efforts,
  value,
  onChange,
  allowDefault = false,
  ariaLabel = '推理强度'
}: {
  /** 模型提供的档位，按从弱到强排列。空数组时不渲染。 */
  efforts: readonly string[]
  /** 当前档位；空字符串表示使用模型默认值。 */
  value: string
  onChange: (effort: string) => void
  /** 是否提供恢复默认档位的入口（AgentPicker 的“默认”选择）。 */
  allowDefault?: boolean
  ariaLabel?: string
}) {
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const [dragRatio, setDragRatio] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  // 提交可能经过异步 RPC；先用本地目标档位承接视觉，避免松手后先弹回旧档再跳到新档。
  const [pendingValue, setPendingValue] = useState<string | null>(null)
  const pendingFrom = useRef<string | null>(null)
  const trackRef = useRef<HTMLDivElement>(null)

  const effectiveValue = pendingValue ?? value
  const activeIndex = efforts.indexOf(effectiveValue)
  const valueIndex = efforts.indexOf(value)
  // 记住跳到最高档之前的位置，再次点击 ∞ 时能回到原处。
  const lastNonMax = useRef(valueIndex >= 0 && valueIndex < efforts.length - 1 ? valueIndex : 0)

  useEffect(() => {
    if (valueIndex >= 0 && valueIndex < efforts.length - 1) lastNonMax.current = valueIndex
  }, [valueIndex, efforts.length])

  // 外部值追平本地目标后清掉 pending；外部给了别的值也以外部为准，超时兜底清除。
  useEffect(() => {
    if (pendingValue === null) return
    if (value === pendingValue || value !== pendingFrom.current) {
      pendingFrom.current = null
      setPendingValue(null)
      return
    }
    const timer = window.setTimeout(() => {
      pendingFrom.current = null
      setPendingValue(null)
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [pendingValue, value])

  if (!efforts.length) return null

  const shownIndex = previewIndex ?? activeIndex
  const hasValue = shownIndex >= 0
  const shownEffort = hasValue ? (efforts[shownIndex] ?? '') : ''
  const lastIndex = efforts.length - 1
  const percent = dragRatio !== null ? dragRatio * 100 : energyPercent(efforts, activeIndex)
  const thumbColor = hasValue ? energyColorVar(efforts, shownIndex) : 'var(--text-3)'
  const title = hasValue ? effortLabel(shownEffort) : '默认'
  const subtitle = hasValue ? effortEnglish(shownEffort) : 'Default'
  const description = hasValue ? effortDescription(shownEffort) : '使用模型默认的推理强度'
  const atMax = activeIndex === lastIndex && efforts.length > 1

  const ratioFromEvent = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width) return 0
    return Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  }

  const nearestIndex = (ratio: number) => Math.round(ratio * lastIndex)

  const commitValue = (next: string) => {
    if (next === effectiveValue) return
    pendingFrom.current = value
    setPendingValue(next)
    if (next !== value) onChange(next)
  }

  const selectIndex = (index: number) => {
    const clamped = Math.max(0, Math.min(lastIndex, index))
    const next = efforts[clamped]
    if (next) commitValue(next)
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const ratio = ratioFromEvent(event)
    setDragging(true)
    setDragRatio(ratio)
    setPreviewIndex(nearestIndex(ratio))
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.focus({ preventScroll: true })
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    const ratio = ratioFromEvent(event)
    setDragRatio(ratio)
    setPreviewIndex(nearestIndex(ratio))
  }

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const ratio = ratioFromEvent(event)
    const next = efforts[nearestIndex(ratio)]
    setDragRatio(null)
    setPreviewIndex(null)
    if (next) commitValue(next)
  }

  // 指针被系统取消时不改档位，只退回当前值，避免误选到轨道边缘。
  const cancelDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setDragRatio(null)
    setPreviewIndex(null)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const base = activeIndex >= 0 ? activeIndex : 0
    let next: number | null = null
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = activeIndex < 0 ? 0 : base - 1
    else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = activeIndex < 0 ? 0 : base + 1
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = lastIndex
    if (next === null) return
    event.preventDefault()
    event.stopPropagation()
    selectIndex(next)
  }

  const toggleMax = () => {
    if (!efforts.length) return
    if (atMax) {
      const back = Math.max(0, Math.min(lastNonMax.current, lastIndex - 1))
      selectIndex(back)
      return
    }
    selectIndex(lastIndex)
  }

  const trackStyle = {
    '--p': `${percent}%`,
    '--thumb-color': thumbColor
  } as CSSProperties

  return (
    <div className="energy-panel">
      <div className="energy-head">
        <span className={`energy-title${hasValue ? '' : ' is-default'}`}>{title}</span>
        {subtitle ? <span className="energy-title-en">{subtitle}</span> : null}
        {allowDefault && effectiveValue !== '' ? (
          <button
            type="button"
            className="energy-reset"
            title="恢复默认档位"
            aria-label="恢复默认档位"
            onClick={() => commitValue('')}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M13 8a5 5 0 1 1-1.5-3.5" />
              <path d="M13 2.8v2.4h-2.4" />
            </svg>
          </button>
        ) : null}
      </div>

      <div className="energy-slider-row">
        <div
          ref={trackRef}
          className={`energy-track${dragging ? ' is-dragging' : ''}`}
          role="slider"
          tabIndex={0}
          aria-label={ariaLabel}
          aria-valuemin={0}
          aria-valuemax={lastIndex}
          aria-valuenow={shownIndex >= 0 ? shownIndex : 0}
          aria-valuetext={title}
          style={trackStyle}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={cancelDrag}
          onKeyDown={onKeyDown}
        >
          <div className="energy-rail">
            <div className="energy-fill" />
            <span className="energy-ticks" aria-hidden="true">
              {efforts.map((effort, index) =>
                index > 0 && index < lastIndex ? (
                  <i key={effort} style={{ left: `${energyPercent(efforts, index)}%` }} />
                ) : null
              )}
            </span>
          </div>
          <div className="energy-thumb" />
        </div>
        {efforts.length > 1 ? (
          <button
            type="button"
            className="energy-infinity"
            aria-pressed={atMax}
            aria-label="最高推理强度"
            title="最高推理强度"
            onClick={toggleMax}
          >
            ∞
          </button>
        ) : null}
      </div>

      <div className="energy-scale" aria-hidden="true">
        <span>更快 · 更省</span>
        <span>更深 · 更强</span>
      </div>

      <p className="energy-desc">{description}</p>
    </div>
  )
}
