import type { ReactNode } from 'react'

// 路径在目录分隔符后切成独立的 inline-block 片段：换行优先落在分隔符处，
// 只有单个片段比行宽还长时才在片段内部任意断开；复制出来的文本保持不变。
export function PathText({ children }: { children: ReactNode }) {
  if (typeof children !== 'string' || children.includes('\n') || !/[\\/]/.test(children)) return <>{children}</>
  const parts: ReactNode[] = []
  let start = 0
  for (const match of children.matchAll(/[\\/]+/g)) {
    const end = (match.index ?? 0) + match[0].length
    if (end >= children.length) break
    parts.push(<span className="md-path-segment" key={start}>{children.slice(start, end)}</span>)
    start = end
  }
  if (start === 0) return <>{children}</>
  parts.push(<span className="md-path-segment" key={start}>{children.slice(start)}</span>)
  return <>{parts}</>
}
