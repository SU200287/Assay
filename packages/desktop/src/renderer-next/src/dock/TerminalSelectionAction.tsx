import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { terminalSelectionPlace, type TerminalSelectionPoint } from './terminal-selection'

/** 选中一段终端文字后，在鼠标附近显示“引用到对话”等操作，并保证不超出终端可视区。 */
export function TerminalSelectionAction({
  at,
  frame,
  children
}: {
  at: TerminalSelectionPoint
  frame: HTMLElement | null
  children: ReactNode
}) {
  const action = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState(at)
  useLayoutEffect(() => {
    const element = action.current
    if (!element || !frame) return
    const position = () =>
      setPlace(
        terminalSelectionPlace({
          at,
          frame: { width: frame.clientWidth, height: frame.clientHeight },
          action: { width: element.offsetWidth, height: element.offsetHeight }
        })
      )
    position()
    const observer = new ResizeObserver(position)
    observer.observe(element)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [at, frame])
  return (
    <div
      ref={action}
      className="real-terminal-selection-action"
      style={{ left: place.x, top: place.y }}
    >
      {children}
    </div>
  )
}
