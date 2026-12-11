// 下拉浮层的定位只做纯数学，便于在 node 环境单测；DOM 测量与状态留在 FieldSelect。

export type FieldSelectAnchor = {
  readonly top: number
  readonly bottom: number
  readonly left: number
  readonly width: number
}

export type FieldSelectViewport = {
  readonly width: number
  readonly height: number
}

export type FieldSelectPlacement = {
  /** 向下打开时使用的视口坐标；向上打开时为 null。 */
  readonly top: number | null
  /** 向上打开时使用的视口底部距离；向下打开时为 null。 */
  readonly bottom: number | null
  readonly left: number
  readonly width: number
  readonly maxHeight: number
}

export type FieldSelectPlacementOptions = {
  readonly gap?: number
  readonly margin?: number
  readonly minWidth?: number
  readonly maxWidth?: number
  readonly preferredMaxHeight?: number
}

const DEFAULTS = {
  gap: 4,
  margin: 8,
  // 菜单比触发器略宽，保证「文件编辑直接执行，其他操作仍确认」这类说明能单行放下。
  minWidth: 240,
  maxWidth: 320,
  preferredMaxHeight: 280
} as const

// 下方空间足够（或比上方更宽裕）就向下，否则向上翻转；宽度与 left 都夹在视口内，
// maxHeight 不为负，菜单放不下时自己在内部滚动。
export function placeFieldSelectMenu(
  anchor: FieldSelectAnchor,
  viewport: FieldSelectViewport,
  options: FieldSelectPlacementOptions = {}
): FieldSelectPlacement {
  const gap = options.gap ?? DEFAULTS.gap
  const margin = options.margin ?? DEFAULTS.margin
  const minWidth = options.minWidth ?? DEFAULTS.minWidth
  const maxWidth = options.maxWidth ?? DEFAULTS.maxWidth
  const preferredMaxHeight = options.preferredMaxHeight ?? DEFAULTS.preferredMaxHeight

  const availableWidth = Math.max(0, viewport.width - margin * 2)
  const width = Math.max(0, Math.min(Math.max(anchor.width, minWidth), maxWidth, availableWidth))
  const maxLeft = Math.max(margin, viewport.width - margin - width)
  const left = Math.min(Math.max(anchor.left, margin), maxLeft)

  const spaceBelow = viewport.height - margin - (anchor.bottom + gap)
  const spaceAbove = anchor.top - gap - margin
  // 下方能完整放下时向下；否则选空间更大的一侧，避免靠近窗口底部时开出一个要滚动的矮菜单。
  const openDown = spaceBelow >= preferredMaxHeight || spaceBelow >= spaceAbove

  if (openDown) {
    return {
      top: anchor.bottom + gap,
      bottom: null,
      left,
      width,
      maxHeight: Math.max(0, Math.min(preferredMaxHeight, spaceBelow))
    }
  }

  return {
    top: null,
    bottom: viewport.height - anchor.top + gap,
    left,
    width,
    maxHeight: Math.max(0, Math.min(preferredMaxHeight, spaceAbove))
  }
}
