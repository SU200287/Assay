import { describe, expect, it } from 'vitest'
import {
  ANNOTATION_CLIP_PADDING,
  annotationClip,
  annotationPick,
  clampRect,
  isUsableRect,
  normalizeRect,
  unionRects
} from './browser-annotation'

describe('normalizeRect', () => {
  it('turns a drag in any direction into a positive rectangle', () => {
    expect(normalizeRect(30, 40, 10, 20)).toEqual({ x: 10, y: 20, width: 20, height: 20 })
    expect(normalizeRect(10, 20, 30, 40)).toEqual({ x: 10, y: 20, width: 20, height: 20 })
  })

  it('never returns a negative size', () => {
    const rect = normalizeRect(5, 5, 5, 5)
    expect(rect).toEqual({ x: 5, y: 5, width: 0, height: 0 })
    expect(isUsableRect(rect)).toBe(false)
    expect(isUsableRect(normalizeRect(0, 0, 3, 3))).toBe(true)
  })
})

describe('clampRect', () => {
  const viewport = { width: 1280, height: 800 }

  it('keeps a rectangle wholly in the viewport unchanged', () => {
    expect(clampRect({ x: 10, y: 20, width: 100, height: 50 }, viewport)).toEqual({ x: 10, y: 20, width: 100, height: 50 })
  })

  it('trims the part of an element that hangs off each edge', () => {
    expect(clampRect({ x: -20, y: -10, width: 100, height: 60 }, viewport)).toEqual({ x: 0, y: 0, width: 80, height: 50 })
    expect(clampRect({ x: 1240, y: 780, width: 100, height: 60 }, viewport)).toEqual({ x: 1240, y: 780, width: 40, height: 20 })
  })

  it('drops a rectangle entirely outside the viewport', () => {
    const rect = clampRect({ x: 2000, y: 900, width: 100, height: 50 }, viewport)
    expect(rect.width).toBe(0)
    expect(rect.height).toBe(0)
    expect(isUsableRect(rect)).toBe(false)
  })
})

describe('unionRects', () => {
  it('covers every rectangle', () => {
    expect(unionRects([{ x: 10, y: 10, width: 20, height: 20 }, { x: 50, y: 5, width: 10, height: 40 }]))
      .toEqual({ x: 10, y: 5, width: 50, height: 40 })
  })

  it('returns null when there is nothing to cover', () => {
    expect(unionRects([])).toBeNull()
  })
})

describe('annotationClip', () => {
  const viewport = { width: 1280, height: 800 }

  it('adds padding around the marks but not past the viewport edge', () => {
    const clip = annotationClip([{ x: 100, y: 100, width: 200, height: 100 }], viewport)
    expect(clip).toEqual({ x: 100 - ANNOTATION_CLIP_PADDING, y: 100 - ANNOTATION_CLIP_PADDING, width: 200 + ANNOTATION_CLIP_PADDING * 2, height: 100 + ANNOTATION_CLIP_PADDING * 2 })
    expect(annotationClip([{ x: 0, y: 0, width: 100, height: 100 }], viewport)).toEqual({ x: 0, y: 0, width: 108, height: 108 })
  })

  it('maps an offscreen element back to the visible part before cropping', () => {
    expect(annotationClip([{ x: -40, y: 20, width: 60, height: 40 }], viewport)).toEqual({ x: 0, y: 12, width: 28, height: 56 })
  })

  it('refuses a screenshot with no usable mark', () => {
    expect(annotationClip([], viewport)).toBeNull()
    expect(annotationClip([{ x: 10, y: 10, width: 2, height: 2 }], viewport)).toBeNull()
    expect(annotationClip([{ x: 2000, y: 900, width: 10, height: 10 }], viewport)).toBeNull()
    expect(annotationClip([{ x: 10, y: 10, width: 10, height: 10 }], { width: 0, height: 0 })).toBeNull()
    expect(annotationClip([{ x: Number.NaN, y: 10, width: 10, height: 10 }], viewport)).toBeNull()
  })

  it('merges several marks into one crop', () => {
    const clip = annotationClip([{ x: 10, y: 10, width: 10, height: 10 }, { x: 90, y: 40, width: 20, height: 20 }], viewport)
    expect(clip).toEqual({ x: 2, y: 2, width: 116, height: 66 })
  })
})

describe('annotationPick', () => {
  const context = { url: 'https://example.com', title: 'Example', text: '', selector: null, html: '', styles: {}, note: '按钮位置不对' }

  it('reads the page script result and drops malformed marks', () => {
    const picked = annotationPick({
      context,
      marks: [{ x: 1, y: 2, width: 3, height: 4 }, { x: '1', y: 2, width: 3, height: 4 }],
      viewport: { width: 800, height: 600 }
    })
    expect(picked?.marks).toEqual([{ x: 1, y: 2, width: 3, height: 4 }])
    expect(picked?.viewport).toEqual({ width: 800, height: 600 })
  })

  it('rejects a result without a usable viewport or context', () => {
    expect(annotationPick(null)).toBeNull()
    expect(annotationPick({ context, marks: [], viewport: { width: 0, height: 600 } })).toBeNull()
    expect(annotationPick({ context: null, marks: [], viewport: { width: 800, height: 600 } })).toBeNull()
    expect(annotationPick({ context, marks: 'no', viewport: { width: 800, height: 600 } })).toBeNull()
  })
})
