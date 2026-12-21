import { describe, expect, it } from 'vitest'
import type { ChatCommand } from '@antumi/protocol'
import { commandMenuGroups } from './command-menu'

const command = (name: string, kind?: ChatCommand['kind'], description = ''): ChatCommand => ({
  name,
  description,
  argumentHint: null,
  ...(kind ? { kind } : {})
})

describe('commandMenuGroups', () => {
  it('returns nothing while the menu is closed', () => {
    expect(commandMenuGroups({ query: null, pinned: [], commands: [command('compact')], recent: [] })).toEqual({
      groups: [],
      items: []
    })
  })

  it('groups the full list into commands and skills below pinned and recent entries', () => {
    const result = commandMenuGroups({
      query: '',
      pinned: [command('mine', undefined, '我的命令')],
      commands: [
        command('zeta'),
        command('alpha', 'skill'),
        command('beta'),
        command('mine', undefined, '同名 Agent 命令')
      ],
      recent: ['alpha', 'mine']
    })
    expect(result.groups.map((group) => [group.title, group.items.map((item) => item.name)])).toEqual([
      ['置顶命令', ['mine']],
      ['最近使用', ['alpha']],
      ['命令', ['beta', 'zeta']]
    ])
    expect(result.items.map((item) => item.name)).toEqual(['mine', 'alpha', 'beta', 'zeta'])
  })

  it('keeps commands and skills in separate groups while searching', () => {
    const result = commandMenuGroups({
      query: 'rev',
      pinned: [],
      commands: [
        command('review', 'command', 'Review a diff'),
        command('review-pr', 'skill', 'Review a pull request'),
        command('security-review', 'skill', 'Security review'),
        command('deploy', 'command', 'Ship a release')
      ],
      recent: []
    })
    expect(result.groups.map((group) => [group.title, group.items.map((item) => item.name)])).toEqual([
      ['命令', ['review']],
      ['技能', ['review-pr', 'security-review']]
    ])
    expect(result.items.map((item) => item.name)).toEqual(['review', 'review-pr', 'security-review'])
  })

  it('keeps a skill only in the skills group even when its description matches', () => {
    const result = commandMenuGroups({
      query: 'chart',
      pinned: [],
      commands: [command('dataviz', 'skill', 'Make a chart'), command('compact', 'command', 'Free context')],
      recent: []
    })
    expect(result.groups.map((group) => [group.title, group.items.map((item) => item.name)])).toEqual([
      ['技能', ['dataviz']]
    ])
  })
})
