import { useEffect } from 'react'

// The browser page is a native WebContentsView above the renderer. Any modal drawn under it would
// be invisible, so main takes the view down while a dialog is up. Centralising the check means a
// new dialog cannot forget the hook; only dialog-like nodes are observed so streamed chat text
// never triggers a layout query.
const DIALOG_SELECTOR = '[role="dialog"], dialog'
const COVERING_SELECTOR = '[role="dialog"], dialog[open]'

let applied: boolean | null = null

function apply(next: boolean): void {
  if (applied === next) return
  applied = next
  void window.antumi?.browserOccluded?.(next).catch(() => {})
}

function visible(element: HTMLElement): boolean {
  if (element.hidden || element.getAttribute('aria-hidden') === 'true') return false
  if (element.closest('[hidden], [aria-hidden="true"]')) return false
  const check = (element as HTMLElement & {
    checkVisibility?: (options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean
  }).checkVisibility
  if (check && !check.call(element, { checkOpacity: true, checkVisibilityCSS: true })) return false
  const style = getComputedStyle(element)
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
  return element.getClientRects().length > 0
}

/** Whether a visible dialog currently covers the workspace. Exported for a focused unit check. */
export function hasCoveringDialog(root: ParentNode): boolean {
  for (const element of root.querySelectorAll<HTMLElement>(COVERING_SELECTOR)) {
    if (visible(element)) return true
  }
  return false
}

function touchesDialog(node: Node): boolean {
  if (!(node instanceof Element)) return false
  return node.matches(DIALOG_SELECTOR) || node.querySelector(DIALOG_SELECTOR) !== null
}

function mutationTouchesDialog(record: MutationRecord): boolean {
  if (record.type === 'attributes') return touchesDialog(record.target)
  for (const node of [...record.addedNodes, ...record.removedNodes]) {
    if (touchesDialog(node)) return true
  }
  return false
}

export function useBrowserOcclusionObserver(): void {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const sync = () => apply(hasCoveringDialog(document))
    let frame = 0
    let settle = 0
    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        sync()
      })
      // A dialog that animates in may have no box on the first frame; check once it settles.
      window.clearTimeout(settle)
      settle = window.setTimeout(sync, 180)
    }
    const observer = new MutationObserver((records) => {
      if (records.some(mutationTouchesDialog)) schedule()
    })
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['role', 'open', 'hidden', 'aria-hidden', 'class', 'style']
    })
    window.addEventListener('resize', schedule)
    sync()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      if (frame) cancelAnimationFrame(frame)
      window.clearTimeout(settle)
      apply(false)
    }
  }, [])
}
