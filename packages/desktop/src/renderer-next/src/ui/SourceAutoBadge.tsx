import type { SourceAutoInfo } from '../core/core'

const glyphOf = (source: SourceAutoInfo): string =>
  source.provider === 'zentao' ? '禅' : Array.from(source.name.trim())[0] ?? '自'

export const sourceAutoLabel = (source: SourceAutoInfo): string =>
  `由${source.name}自动启动${source.key ? ` · ${source.key}` : ''}`

// A compact marker on the conversation title line: 14px high so it never grows the row.
export function SourceAutoBadge({ source }: { source: SourceAutoInfo }) {
  const label = sourceAutoLabel(source)
  return (
    <span className="source-auto-badge" data-provider={source.provider} role="img" aria-label={label} title={label}>
      {glyphOf(source)}
    </span>
  )
}

// The fuller marker beside the open conversation's title, naming the source issue and linking to it.
export function SourceAutoHeader({ source }: { source: SourceAutoInfo }) {
  const label = sourceAutoLabel(source)
  return (
    <span className="source-auto-header" data-provider={source.provider} title={label}>
      <span className="source-auto-badge" role="img" aria-label={label}>{glyphOf(source)}</span>
      <span className="source-auto-header-text">{source.name}自动启动</span>
      {source.key ? source.url
        ? <a className="source-auto-key" href={source.url} target="_blank" rel="noreferrer" title={`打开${source.name}事项 ${source.key}`}>{source.key}</a>
        : <span className="source-auto-key">{source.key}</span>
        : null}
    </span>
  )
}
