// CSV/TSV 预览只读、有限：最多 500 行、50 列，单元格过长时截断。
// 解析支持双引号包裹、引号内换行和 "" 转义；不猜测分隔符，按扩展名决定。
export type DelimitedTable = {
  rows: string[][]
  delimiter: string
  truncated: boolean
}

const MAX_ROWS = 500
const MAX_COLUMNS = 50
const MAX_CELL_CHARS = 2_000

export function delimitedKind(path: string): { delimiter: string; label: string } | null {
  if (/\.csv$/i.test(path)) return { delimiter: ',', label: 'CSV' }
  if (/\.tsv$/i.test(path)) return { delimiter: '\t', label: 'TSV' }
  return null
}

export function parseDelimited(text: string, delimiter: string): DelimitedTable {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let truncated = false

  const pushCell = () => {
    if (row.length < MAX_COLUMNS) {
      row.push(cell.length > MAX_CELL_CHARS ? `${cell.slice(0, MAX_CELL_CHARS)}…` : cell)
    } else {
      truncated = true
    }
    cell = ''
  }
  const pushRow = () => {
    pushCell()
    if (rows.length < MAX_ROWS) rows.push(row)
    else truncated = true
    row = []
  }

  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"'
          index++
        } else {
          quoted = false
        }
      } else {
        cell += char
      }
      continue
    }
    if (char === '"' && cell === '') {
      quoted = true
    } else if (char === delimiter) {
      pushCell()
    } else if (char === '\n') {
      pushRow()
    } else if (char !== '\r') {
      cell += char
    }
  }
  if (cell || row.length) pushRow()
  // 末尾空行不占一行。
  while (rows.length && rows[rows.length - 1]!.every((value) => value === '')) rows.pop()

  return { rows, delimiter, truncated }
}
