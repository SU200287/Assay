import { useEffect, useState } from 'react'
import type { PluginInfo, RpcConnection, SkillRepo } from '@antumi/protocol'
import { CARD_PLUGINS, CARD_SKILLS, CATEGORY_BY_ID, type SettingsSearchDoc } from './settings-search'
import {
  activatedSkillNamesOf,
  pluginPageSummary,
  settingsPluginAnchor,
  settingsSkillAnchor,
  skillActivationSummary,
  skillClonePath,
  skillSourceLabel
} from './settings-extensions'

// 设置搜索里的技能与插件动态行：与扩展卡片读取同一组 RPC / 事件，
// 搜索不依赖用户先打开“扩展”分类，结果跳到卡片里真实渲染的行锚点。

export type ExtensionsSearchList<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'unavailable' }
  | { readonly status: 'ready'; readonly items: readonly T[] }

export type ExtensionsSearchInput = {
  readonly skills: ExtensionsSearchList<SkillRepo>
  readonly plugins: ExtensionsSearchList<PluginInfo>
}

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

function initialInput(rpc: RpcConnection): ExtensionsSearchInput {
  return {
    skills: rpc.features.includes('skills-library') ? { status: 'loading' } : { status: 'unavailable' },
    plugins: rpc.features.includes('plugins') ? { status: 'loading' } : { status: 'unavailable' }
  }
}

// 与插件面板相同的展示名选择：优先插件来源名，其次页面名，最后回退到 ID。
function pluginTitle(plugin: PluginInfo): string {
  const names =
    plugin.sources.length > 0
      ? plugin.sources.map((source) => source.name)
      : plugin.pages.map((page) => page.label)
  return names.join('、') || plugin.id
}

function pluginOrigin(plugin: PluginInfo): string {
  if (plugin.origin.kind === 'bundled') return '内置'
  if (plugin.origin.kind === 'github') return `GitHub · ${plugin.origin.repository}`
  return `本地 · ${plugin.origin.path}`
}

function pluginDescription(plugin: PluginInfo): string {
  const update = plugin.update
  const updateLabel =
    update?.availability === 'available'
      ? `可更新到 ${update.latestVersion ?? '新版本'}`
      : update?.availability === 'error'
        ? '更新检查失败'
        : update?.availability === 'manual'
          ? '需手动更新'
          : ''
  return [
    `v${plugin.version} · ${pluginOrigin(plugin)}`,
    plugin.enabled ? '已启用' : '已停用',
    updateLabel,
    plugin.problem ? `启动失败：${plugin.problem}` : '',
    pluginPageSummary(plugin) ?? ''
  ].filter(Boolean).join(' · ')
}

function skillDescription(repo: SkillRepo): string {
  return [
    repo.url,
    skillActivationSummary(repo),
    `${repo.skills.length} 个技能`,
    skillClonePath(repo.id)
  ].join(' · ')
}

// 动态实例加载失败或是旧 core 不支持时跳过，不留下点不开的死搜索结果。
export function buildExtensionsSearchDocs(input: ExtensionsSearchInput): readonly SettingsSearchDoc[] {
  const docs: SettingsSearchDoc[] = []
  if (input.skills.status === 'ready') {
    for (const repo of input.skills.items) {
      const active = activatedSkillNamesOf(repo)
      docs.push({
        id: `instance-skill-${repo.id}`,
        title: skillSourceLabel(repo),
        description: skillDescription(repo),
        keywords: [
          'skill',
          'skills',
          '技能',
          repo.id,
          repo.url,
          repo.commit,
          ...repo.skills.slice(0, 40).flatMap((skill) => [skill.name, skill.description]),
          ...active,
          active.length > 0 ? '已启用' : '未启用'
        ].filter(Boolean),
        sectionId: 'extensions',
        sectionLabel: CATEGORY_BY_ID.extensions.label,
        cardId: CARD_SKILLS.id,
        cardTitle: CARD_SKILLS.title,
        anchorId: settingsSkillAnchor(repo.id),
        kind: 'row',
        order: docs.length
      })
    }
  }
  if (input.plugins.status === 'ready') {
    for (const plugin of input.plugins.items) {
      docs.push({
        id: `instance-plugin-${plugin.id}`,
        title: pluginTitle(plugin),
        description: pluginDescription(plugin),
        keywords: [
          'plugin',
          'plugins',
          '插件',
          plugin.id,
          plugin.version,
          plugin.enabled ? '已启用' : '已停用',
          ...plugin.sources.flatMap((source) => [source.id, source.name]),
          ...plugin.pages.flatMap((page) => [page.id, page.label]),
          plugin.origin.kind === 'github' ? plugin.origin.repository : plugin.origin.kind === 'local' ? plugin.origin.path : '内置'
        ].filter(Boolean),
        sectionId: 'extensions',
        sectionLabel: CATEGORY_BY_ID.extensions.label,
        cardId: CARD_PLUGINS.id,
        cardTitle: CARD_PLUGINS.title,
        anchorId: settingsPluginAnchor(plugin.id),
        kind: 'row',
        order: docs.length
      })
    }
  }
  return docs
}

// 搜索框下方的非阻塞提示，与 Provider/MCP/账号的提示合并展示。
export function settingsExtensionsSearchNotice(input: ExtensionsSearchInput): string | null {
  const loading: string[] = []
  const failures: string[] = []
  if (input.skills.status === 'loading') loading.push('技能')
  if (input.skills.status === 'error') failures.push(`技能：${input.skills.message}`)
  if (input.plugins.status === 'loading') loading.push('插件')
  if (input.plugins.status === 'error') failures.push(`插件：${input.plugins.message}`)
  const parts: string[] = []
  if (loading.length) parts.push(`正在读取 ${loading.join('、')} 实例…`)
  if (failures.length) parts.push(`部分实例读取失败（${failures.join('；')}），仍可搜索设置项。`)
  return parts.length ? parts.join(' ') : null
}

// 设置页顶层读取：技能 / 插件任一失败只影响自己的动态结果，静态索引照常可用。
export function useExtensionsSearchLists(rpc: RpcConnection): ExtensionsSearchInput {
  const [lists, setLists] = useState<ExtensionsSearchInput>(() => initialInput(rpc))

  useEffect(() => {
    let cancelled = false
    setLists(initialInput(rpc))
    const unsubscribes: Array<() => void> = []
    const setSkills = (next: ExtensionsSearchInput['skills']) => {
      if (!cancelled) setLists((current) => ({ ...current, skills: next }))
    }
    const setPlugins = (next: ExtensionsSearchInput['plugins']) => {
      if (!cancelled) setLists((current) => ({ ...current, plugins: next }))
    }

    if (rpc.features.includes('skills-library')) {
      void rpc.call('skills.list', {}).then(
        (items: SkillRepo[]) => setSkills({ status: 'ready', items }),
        (reason: unknown) => setSkills({ status: 'error', message: errorText(reason) })
      )
      unsubscribes.push(rpc.on('skills.changed', ({ repos }) => setSkills({ status: 'ready', items: repos })))
    }

    if (rpc.features.includes('plugins')) {
      void rpc.call('plugins.list', {}).then(
        (items: PluginInfo[]) => setPlugins({ status: 'ready', items }),
        (reason: unknown) => setPlugins({ status: 'error', message: errorText(reason) })
      )
      unsubscribes.push(rpc.on('plugins.changed', ({ plugins }) => setPlugins({ status: 'ready', items: plugins })))
    }

    return () => {
      cancelled = true
      for (const unsubscribe of unsubscribes) unsubscribe()
    }
  }, [rpc])

  return lists
}
