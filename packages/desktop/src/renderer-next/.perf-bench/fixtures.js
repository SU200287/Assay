// Temporary benchmark fixtures. Not part of the application.

const BASE_AT = 1_700_000_000_000

const PARAGRAPH =
  '这里是一段用于基准测试的说明文字，包含 inline `code`、**加粗** 与 [链接](https://example.com)。' +
  '它用来模拟真实 Agent 回复里的 Markdown 结构，确保每个消息都要经过解析与高亮。'

function assistantText(index) {
  return [
    `## 第 ${index + 1} 步`,
    '',
    PARAGRAPH,
    '',
    '```ts',
    `export function step${index}(value: string): string {`,
    `  return value.trim() + '-${index}'`,
    '}',
    '```',
    '',
    '- 读取文件并确认上下文',
    '- 修改实现并补充测试',
    '- 运行检查，确认没有回归',
    '',
    PARAGRAPH
  ].join('\n')
}

function toolOutput(index) {
  const lines = []
  for (let line = 0; line < 60; line++) {
    lines.push(`line ${line + 1}: output of tool ${index} — ${'x'.repeat(60)}`)
  }
  return lines.join('\n')
}

function toolPatch(index) {
  const lines = ['--- a/src/file' + index + '.ts', '+++ b/src/file' + index + '.ts', '@@ -1,4 +1,4 @@']
  for (let line = 0; line < 200; line++) {
    lines.push(line % 7 === 0 ? `+added ${line} for file ${index}` : line % 11 === 0 ? `-removed ${line}` : ` context ${line}`)
  }
  return lines.join('\n')
}

export function threadItems() {
  const items = []
  let at = BASE_AT
  let sequence = 0
  const pair = (index) => {
    const stageId = `stage-${index}`
    items.push({
      kind: 'user',
      id: `u-${index}`,
      stageId,
      revision: 1,
      at: at++,
      text: `请处理第 ${index + 1} 个问题：检查导出逻辑并补一条测试。`,
      images: []
    })
    items.push({
      kind: 'assistant',
      id: `a-${index}`,
      stageId,
      revision: 1,
      at: at++,
      text: assistantText(index),
      streaming: false
    })
    sequence++
  }

  for (let index = 0; index < 175; index++) pair(index)

  for (let index = 0; index < 300; index++) {
    const id = `tool-${index}`
    items.push({
      kind: 'tool',
      id,
      stageId: 'stage-tools',
      revision: 1,
      at: at++,
      name: index % 3 === 0 ? 'Read' : 'Bash',
      title: index % 3 === 0 ? `src/module-${index}.ts` : `pnpm test --filter case-${index}`,
      description: null,
      input: null,
      status: 'done',
      output: toolOutput(index),
      durationMs: 800 + index,
      diffs: index % 10 === 0 ? [{ path: `src/file-${index}.ts`, change: 'update', patch: toolPatch(index) }] : [],
      images: [],
      display: null
    })
  }

  for (let index = 175; index < 350; index++) pair(index)

  // A closing turn item keeps the timeline realistic; it is not part of the 1000 count.
  items.push({
    kind: 'turn',
    id: 'turn-final',
    stageId: 'stage-final',
    revision: 1,
    at: at++,
    state: 'completed',
    error: null,
    durationMs: 4200
  })

  return { items, sequence }
}

export function conversationFixture() {
  return {
    id: 'bench',
    title: '性能基准会话',
    titleLocked: false,
    agent: 'claude',
    workspacePath: 'E:\\bench\\project',
    projectPaths: ['E:\\bench\\project'],
    projectGroupPath: 'E:\\bench\\project',
    managedWorkspace: false,
    sessionId: 'bench-session',
    createdAt: BASE_AT,
    updatedAt: BASE_AT,
    chatOptions: { permissionMode: 'ask', model: null, effort: null },
    chat: { turn: 'idle' },
    lastTurn: null
  }
}

export function diffText(lineCount) {
  const lines = ['diff --git a/src/big.ts b/src/big.ts', 'index 1111111..2222222 100644', '--- a/src/big.ts', '+++ b/src/big.ts']
  let oldNo = 0
  let newNo = 0
  while (lines.length < lineCount) {
    const oldStart = oldNo + 1
    const newStart = newNo + 1
    const body = []
    for (let index = 0; index < 40 && lines.length + body.length < lineCount; index++) {
      if (index % 9 === 0) {
        newNo++
        body.push(`+added line ${newNo} in the benchmark diff with some longer text to exercise wrapping`)
      } else if (index % 13 === 0) {
        oldNo++
        body.push(`-removed line ${oldNo} in the benchmark diff`)
      } else {
        oldNo++
        newNo++
        body.push(` context line ${newNo} — steady content for the unified diff view`)
      }
    }
    lines.push(`@@ -${oldStart},${oldNo - oldStart + 1} +${newStart},${newNo - newStart + 1} @@`, ...body)
  }
  return lines.join('\n')
}

export function longMarkdown() {
  const parts = []
  for (let section = 0; section < 40; section++) {
    parts.push(
      `## 小节 ${section + 1}: 长文性能`,
      '',
      PARAGRAPH.repeat(6),
      '',
      '```ts',
      `export const value${section} = ${section}`,
      '```',
      '',
      '- 第一项说明',
      '- 第二项说明',
      '- 第三项说明',
      '',
      PARAGRAPH.repeat(4)
    )
  }
  return parts.join('\n')
}
