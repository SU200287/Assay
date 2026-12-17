import { useMemo, type UIEvent } from 'react'
import { delimitedKind, parseDelimited } from './delimited'

/**
 * CSV / TSV 只读表格预览。
 *
 * 文件按文本读取后在前端解析；行、列、单元格都有上限，避免一个几万行的导出把 Dock 卡住。
 * 预览里的单元格全部按纯文本渲染，不执行文件里的 HTML。
 */
export function DelimitedPreview({
  path,
  text,
  onScroll
}: {
  path: string
  text: string
  onScroll?: (event: UIEvent<HTMLDivElement>) => void
}) {
  const kind = delimitedKind(path)
  const table = useMemo(
    () => (kind ? parseDelimited(text, kind.delimiter) : null),
    [path, text]
  )
  if (!kind || !table) return null
  if (!table.rows.length) {
    return <div className="explorer-delimited-empty">{kind.label} 文件没有可预览的行</div>
  }
  const columns = Math.min(50, Math.max(...table.rows.map((row) => row.length)))
  const [head, ...body] = table.rows
  return (
    <div className="explorer-delimited-wrap" data-scroll onScroll={onScroll}>
      <table className="explorer-delimited">
        <thead>
          <tr>
            {Array.from({ length: columns }, (_, index) => (
              <th key={index} title={head?.[index] ?? ''}>
                {head?.[index] ?? ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {Array.from({ length: columns }, (_, index) => (
                <td key={index} title={row[index] ?? ''}>
                  {row[index] ?? ''}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {table.truncated ? (
        <div className="explorer-delimited-note">
          文件较大，仅显示前 500 行、50 列；切换“原文”可查看完整内容。
        </div>
      ) : null}
    </div>
  )
}
