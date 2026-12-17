import { useEffect, useRef, useState } from 'react'
import type { SearchAddon } from '@xterm/addon-search'

type SearchOptions = NonNullable<Parameters<SearchAddon['findNext']>[1]>

function countLabelOf(
  invalid: boolean,
  query: string,
  results: { index: number; count: number }
): string {
  if (invalid) return '正则无效'
  if (!query.trim()) return ''
  if (results.count) return `${results.index + 1}/${results.count}`
  return '无结果'
}

// 终端内的查找条：SearchAddon 负责匹配和滚动，这里只管输入、大小写/正则和结果计数。
export function TerminalSearch({
  addon,
  open,
  focusToken,
  onClose
}: {
  addon: SearchAddon | null
  open: boolean
  focusToken: number
  onClose: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [regex, setRegex] = useState(false)
  const [results, setResults] = useState({ index: -1, count: 0 })
  const [invalid, setInvalid] = useState(false)

  useEffect(() => {
    if (!addon) return
    const disposable = addon.onDidChangeResults((result) => {
      setResults({ index: result.resultIndex, count: result.resultCount })
    })
    return () => disposable.dispose()
  }, [addon])

  useEffect(() => {
    if (!open) return
    input.current?.focus()
    input.current?.select()
  }, [open, focusToken])

  useEffect(() => {
    if (!addon) return
    if (!open || !query.trim()) {
      addon.clearDecorations()
      try {
        addon.findNext('')
      } catch {
        // 某些 xterm 版本不接受空查询；清掉装饰即可。
      }
      setResults({ index: -1, count: 0 })
      setInvalid(false)
      return
    }
    try {
      const options: SearchOptions = { caseSensitive, regex, incremental: true }
      addon.findNext(query, options)
      setInvalid(false)
    } catch {
      // 未闭合的分组等无效正则不能让查找条把终端一起弄崩。
      addon.clearDecorations()
      setInvalid(true)
      setResults({ index: -1, count: 0 })
    }
  }, [addon, open, query, caseSensitive, regex])

  const step = (direction: 'next' | 'previous') => {
    if (!addon || !query.trim()) return
    const options: SearchOptions = { caseSensitive, regex, incremental: false }
    try {
      if (direction === 'next') addon.findNext(query, options)
      else addon.findPrevious(query, options)
      setInvalid(false)
    } catch {
      setInvalid(true)
    }
  }

  const countLabel = countLabelOf(invalid, query, results)

  if (!open) return null
  return (
    <div className="real-terminal-find" role="search" aria-label="查找终端输出">
      <input
        ref={input}
        className="real-terminal-find-input"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          } else if (event.key === 'Enter') {
            event.preventDefault()
            step(event.shiftKey ? 'previous' : 'next')
          }
        }}
        placeholder="查找终端输出"
        aria-label="查找终端输出"
        spellCheck={false}
      />
      <span className="real-terminal-find-count" aria-live="polite">
        {countLabel}
      </span>
      <button
        type="button"
        className="real-terminal-find-toggle"
        aria-pressed={caseSensitive}
        title="区分大小写"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setCaseSensitive((value) => !value)}
      >
        Aa
      </button>
      <button
        type="button"
        className="real-terminal-find-toggle"
        aria-pressed={regex}
        title="使用正则表达式"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setRegex((value) => !value)}
      >
        .*
      </button>
      <button
        type="button"
        className="real-terminal-find-step"
        title="上一个"
        aria-label="上一个匹配"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => step('previous')}
      >
        ↑
      </button>
      <button
        type="button"
        className="real-terminal-find-step"
        title="下一个"
        aria-label="下一个匹配"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => step('next')}
      >
        ↓
      </button>
      <button
        type="button"
        className="real-terminal-find-close"
        title="关闭查找"
        aria-label="关闭查找"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClose}
      >
        ×
      </button>
    </div>
  )
}
