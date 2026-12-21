import type { ChatCommand } from '@antumi/protocol'

/** 斜杠菜单的一个分组；items 的顺序就是 ↑↓ 键盘选择的顺序。 */
export type CommandMenuGroup = { title: string; items: ChatCommand[] }

/** 搜索时按命中质量排序：名字完全匹配、前缀匹配、名字包含、描述包含；-1 表示不匹配。 */
export function commandMatchRank(command: ChatCommand, query: string): number {
  if (!query) return 0
  const name = command.name.toLowerCase()
  if (name === query) return 0
  if (name.startsWith(query)) return 1
  if (name.includes(query)) return 2
  if (command.description.toLowerCase().includes(query)) return 3
  return -1
}

/**
 * 生成斜杠命令菜单的分组与扁平选择列表。
 * - query 为 null：菜单关闭，返回空列表。
 * - query 非空（含空字符串）：按名称/描述匹配并排序；搜索时仍分开“命令”和“技能”两组，
 *   避免技能混在命令里。空查询额外保留“置顶命令”“最近使用”两个便利分组。
 * - pinned 是用户保存并置顶的命令，与 Agent 命令同名时以置顶项为准，不重复出现。
 */
export function commandMenuGroups(input: {
  query: string | null
  pinned: readonly ChatCommand[]
  commands: readonly ChatCommand[]
  recent: readonly string[]
}): { groups: CommandMenuGroup[]; items: ChatCommand[] } {
  const { query, pinned, commands, recent } = input
  if (query === null) return { groups: [], items: [] }
  const pinnedNames = new Set(pinned.map((command) => command.name))
  const all = [...pinned, ...commands.filter((command) => !pinnedNames.has(command.name))]
  const matching = all
    .map((command) => ({ command, rank: commandMatchRank(command, query) }))
    .filter((entry) => entry.rank >= 0)
    .sort((left, right) => left.rank - right.rank || left.command.name.localeCompare(right.command.name))
    .map((entry) => entry.command)

  const groups: CommandMenuGroup[] = []
  if (query) {
    const plain = matching.filter((command) => command.kind !== 'skill')
    const skills = matching.filter((command) => command.kind === 'skill')
    if (plain.length) groups.push({ title: '命令', items: plain })
    if (skills.length) groups.push({ title: '技能', items: skills })
  } else {
    if (pinned.length) groups.push({ title: '置顶命令', items: [...pinned] })
    const recentItems = recent
      .map((name) => commands.find((command) => command.name === name))
      .filter((command): command is ChatCommand => command !== undefined && !pinnedNames.has(command.name))
    const recentNames = new Set(recentItems.map((command) => command.name))
    const remaining = matching.filter(
      (command) => !recentNames.has(command.name) && !pinnedNames.has(command.name)
    )
    if (recentItems.length) groups.push({ title: '最近使用', items: recentItems })
    const plain = remaining.filter((command) => command.kind !== 'skill')
    const skills = remaining.filter((command) => command.kind === 'skill')
    if (plain.length) groups.push({ title: '命令', items: plain })
    if (skills.length) groups.push({ title: '技能', items: skills })
  }
  return { groups, items: groups.flatMap((group) => group.items) }
}
