import { useLayoutEffect, useRef, type TextareaHTMLAttributes } from 'react'

// A controlled textarea that grows with its lines up to maxHeight, then scrolls. Commit and
// check-in messages are often several lines; a fixed two-row box hides them.
export function AutoGrowTextarea({ maxHeight = 200, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { maxHeight?: number }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, maxHeight)}px`
    element.style.overflowY = element.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }, [props.value, maxHeight])
  return <textarea ref={ref} {...props} />
}
