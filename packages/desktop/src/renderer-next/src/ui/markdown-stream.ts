// 流式回复只在稳定块边界处分段：已闭合的块可以缓存，只有最后一块随 delta 重渲染。
// 边界必须同时满足两个条件，宁可少拆也不改变 Markdown 语义：
// - 在围栏外、空行之后；
// - 下一行是顶层标题、围栏或分隔线（列表、引用、缩进代码都可能跨空行继续）。

const MIN_BLOCK_CHARS = 1_200

// Reference definitions and footnotes apply to the whole document, so splitting would change them.
const DOCUMENT_WIDE_SYNTAX = /^ {0,3}(?:<[A-Za-z!?/]|:::)|\[\^|\$\$/m
const REFERENCE_DEFINITION =
  /^[ \t]*(?:(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))[ \t]*)*\[(?:\\[\s\S]|[^[\]\\])+\]:/m
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const BLOCK_START = /^(#{1,6}\s|```|~~~|---+\s*$)/

/**
 * 把流式 Markdown 切成可以独立渲染的块。
 * 返回 null 表示这段文本不适合拆（存在跨块语法），调用方应整段渲染。
 */
export function splitStreamingMarkdown(text: string): string[] | null {
  if (text.length < MIN_BLOCK_CHARS) return [text]
  if (text.startsWith('﻿') || text.includes('\r')) return [text]
  if (DOCUMENT_WIDE_SYNTAX.test(text) || REFERENCE_DEFINITION.test(text)) return null
  const lines = text.split('\n')
  const blocks: string[] = []
  let start = 0
  let length = 0
  let fence: { char: string; size: number; indent: number } | null = null
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? ''
    const opener = FENCE.exec(line)
    if (fence) {
      // 关闭围栏必须同字符、不短于开栏，且后面只有空白；带 info 的行仍是代码内容。
      if (
        opener &&
        opener[1]![0] === fence.char &&
        opener[1]!.length >= fence.size &&
        (opener[2] ?? '').trim() === ''
      ) {
        const topLevel = fence.indent === 0
        fence = null
        length += line.length + 1
        // 0 缩进的围栏一定是顶层块；闭合后立即可拆，长代码块不用每个 delta 重新解析。
        if (topLevel && index + 1 < lines.length && length >= MIN_BLOCK_CHARS) {
          blocks.push(`${lines.slice(start, index + 1).join('\n')}\n`)
          start = index + 1
          length = 0
        }
        continue
      }
      length += line.length + 1
      continue
    }
    if (opener && (opener[1]![0] === '~' || !(opener[2] ?? '').includes('`'))) {
      fence = {
        char: opener[1]![0]!,
        size: opener[1]!.length,
        indent: line.length - line.trimStart().length
      }
      length += line.length + 1
      continue
    }
    if (line.trim() === '' && length >= MIN_BLOCK_CHARS) {
      const next = nextContentLine(lines, index + 1)
      if (next !== null && BLOCK_START.test(next)) {
        // 空行和它后面的换行留在上一块，保证 join('') 与原文本完全一致。
        blocks.push(`${lines.slice(start, index + 1).join('\n')}\n`)
        start = index + 1
        length = 0
        continue
      }
    }
    length += line.length + 1
  }
  if (!blocks.length) return [text]
  blocks.push(lines.slice(start).join('\n'))
  return blocks
}

function nextContentLine(lines: readonly string[], from: number): string | null {
  for (let index = from; index < lines.length; index++) {
    const line = lines[index] ?? ''
    if (line.trim() !== '') return line
  }
  return null
}
