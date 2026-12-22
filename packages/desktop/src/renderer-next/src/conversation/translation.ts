import {
  AGENT_KINDS,
  TRANSLATE_LANGUAGES,
  type AgentKind,
  type RpcConnection,
  type TranslateLanguage,
  type Translation
} from '@antumi/protocol'
import { create } from 'zustand'

// 旧壳把回复与计划翻译的偏好存放在 antumi.preferences 下；新壳沿用同一个键，
// 让从旧壳升级的用户不必重新设置目标语言、自动翻译和每个 Agent 的轻量模型。
export const ANTUMI_PREFERENCES_KEY = 'antumi.preferences'

/**
 * 翻译偏好。
 * translateTo：目标语言，默认简体中文。
 * autoTranslate：回复或计划出现在屏幕上时是否自动翻译，默认关闭。
 * quickModels：每个 Agent 做翻译等轻量任务时指定的模型，未指定回退到该 Agent 最便宜的模型。
 */
export type TranslationPreferences = {
  translateTo: TranslateLanguage
  autoTranslate: boolean
  quickModels: Partial<Record<AgentKind, string>>
}

const DEFAULT_PREFERENCES: TranslationPreferences = {
  translateTo: 'zh-CN',
  autoTranslate: false,
  quickModels: {}
}

// 读取 localStorage 中的偏好对象；缺失、损坏或不是对象时按空对象处理，避免一个坏值阻断翻译。
function storedPreferences(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ANTUMI_PREFERENCES_KEY) ?? '{}')
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed))
  } catch {
    return {}
  }
}

function recordOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return Object.fromEntries(Object.entries(value))
}

// 只接受协议里的 Agent 和非空模型 id，旧版本遗留的未知字段直接忽略。
function quickModelsOf(value: unknown): Partial<Record<AgentKind, string>> {
  const stored = recordOf(value)
  if (!stored) return {}
  const result: Partial<Record<AgentKind, string>> = {}
  for (const agent of AGENT_KINDS) {
    const model = stored[agent]
    if (typeof model === 'string' && model.trim()) result[agent] = model.trim()
  }
  return result
}

/** 从旧壳的 antumi.preferences 读取翻译偏好；任一字段非法时只回退该字段。 */
export function readTranslationPreferences(): TranslationPreferences {
  const stored = storedPreferences()
  const translateTo =
    TRANSLATE_LANGUAGES.find((language) => language === stored.translateTo) ?? DEFAULT_PREFERENCES.translateTo
  const autoTranslate = stored.autoTranslate === true
  // 0.15.8 之前轻量任务模型叫 translateModels；旧壳已做迁移，这里也兼容直接读取旧数据。
  const quickModels = quickModelsOf(stored.quickModels ?? stored.translateModels)
  return { translateTo, autoTranslate, quickModels }
}

export const useTranslationPreferences = create<TranslationPreferences>()(() => readTranslationPreferences())

/**
 * 更新翻译偏好并合并写回旧键，保留旧壳维护的其他字段，避免覆盖主题、权限等设置。
 * 存储不可用时只影响本窗口本次会话，不让设置页因配额或权限错误崩溃。
 */
export function setTranslationPreference<K extends keyof TranslationPreferences>(
  key: K,
  value: TranslationPreferences[K]
): void {
  useTranslationPreferences.setState({ [key]: value })
  try {
    const stored = storedPreferences()
    localStorage.setItem(ANTUMI_PREFERENCES_KEY, JSON.stringify({ ...stored, [key]: value }))
  } catch {
    // 存储不可用：当前窗口仍按新值工作。
  }
}

// 另一个窗口（或旧壳）改了同一份 antumi.preferences 时同步过来。
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === ANTUMI_PREFERENCES_KEY) {
      useTranslationPreferences.setState(readTranslationPreferences())
    }
  })
}

// 去掉代码、路径和链接后再统计文字，避免代码里的英文符号被误判为英文回复。
function scripts(text: string): { han: number; kana: number; hangul: number; latin: number } {
  const prose = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(?:~|\.{1,2})?\/[\w./-]+/g, ' ')
  return {
    han: prose.match(/\p{Script=Han}/gu)?.length ?? 0,
    kana: prose.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0,
    hangul: prose.match(/\p{Script=Hangul}/gu)?.length ?? 0,
    latin: prose.match(/[A-Za-z]{2,}/g)?.length ?? 0
  }
}

/** 判断文本是否主要使用的不是目标语言；文字太少或只有代码/路径时不做翻译。 */
export function needsTranslation(text: string, to: TranslateLanguage): boolean {
  const { han, kana, hangul, latin } = scripts(text)
  const total = han + kana + hangul + latin
  if (total < 8) return false
  switch (to) {
    case 'zh-CN':
    case 'zh-TW':
      return (han - kana) / total < 0.5 || kana / total > 0.1
    case 'ja':
      return kana / total < 0.05
    case 'ko':
      return hangul / total < 0.3
    case 'en':
      return latin / total < 0.6
  }
}

export type TranslationState =
  | { state: 'pending' }
  | ({ state: 'done' } & Translation)
  | { state: 'failed'; error: string }

// 译文只保存在当前窗口内存里：原文仍在会话记录中，切换语言或模型会生成新的缓存键。
export const useTranslations = create<{
  results: Record<string, TranslationState>
  original: Record<string, boolean>
}>()(() => ({ results: {}, original: {} }))

// 同一条回复/计划在不同位置展示时共用同一个译文，按会话、条目标识、目标语言和模型区分。
export function translationKey(conversationId: string, itemKey: string, to: TranslateLanguage, model: string): string {
  return `${conversationId}\n${itemKey}\n${to}\n${model}`
}

/** 调用 core 翻译一段文本；已成功或正在翻译的同一键不会重复请求，失败后允许重试。 */
export async function translate(
  rpc: Pick<RpcConnection, 'call'> | null,
  conversationId: string,
  key: string,
  text: string,
  to: TranslateLanguage,
  model: string
): Promise<void> {
  const current = useTranslations.getState().results[key]
  if (current?.state === 'pending' || current?.state === 'done') return
  const set = (state: TranslationState) =>
    useTranslations.setState((all) => ({ results: { ...all.results, [key]: state } }))
  if (!rpc) {
    set({ state: 'failed', error: '还没有连接到 core' })
    return
  }
  set({ state: 'pending' })
  try {
    const result = await rpc.call('conversations.translate', {
      id: conversationId,
      text,
      to,
      ...(model ? { model } : {})
    })
    set({ state: 'done', ...result })
  } catch (error) {
    set({ state: 'failed', error: error instanceof Error ? error.message : String(error) })
  }
}

export function showOriginal(key: string, original: boolean): void {
  useTranslations.setState((all) => ({ original: { ...all.original, [key]: original } }))
}
