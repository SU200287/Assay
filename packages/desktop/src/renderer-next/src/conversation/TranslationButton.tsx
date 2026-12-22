import { useEffect, useMemo, type RefObject } from 'react'
import { useCore } from '../core/core'
import {
  needsTranslation,
  showOriginal,
  translate as requestTranslation,
  translationKey,
  useTranslations,
  useTranslationPreferences,
  type TranslationState
} from './translation'
import './translation.css'

export type Translated = {
  /** 原文不是目标语言，存在可翻译的内容。 */
  foreign: boolean
  result: TranslationState | undefined
  /** 用户是否主动切回了原文。 */
  original: boolean
  /** 当前应显示的文本：有译文且未切回原文时显示译文，否则显示原文。 */
  shown: string
  translate: () => void
  toggle: () => void
}

/**
 * 把一段回复或计划翻译成用户设置的语言。
 * 译文按 conversation + key + 语言 + 模型缓存，并在开启自动翻译且元素进入视口时触发一次请求；
 * 原文始终保留在会话记录里，切换原文不会改动原始条目。
 */
export function useTranslated(
  conversationId: string | null,
  key: string,
  text: string,
  ready: boolean,
  box: RefObject<HTMLElement | null>
): Translated {
  const rpc = useCore((state) => state.rpc)
  const agent = useCore((state) =>
    conversationId ? state.conversations.find((conversation) => conversation.id === conversationId)?.agent : undefined
  )
  const translateTo = useTranslationPreferences((state) => state.translateTo)
  const autoTranslate = useTranslationPreferences((state) => state.autoTranslate)
  const model = useTranslationPreferences((state) => (agent ? state.quickModels[agent] ?? '' : ''))
  const supported = rpc?.features.includes('translate') ?? false
  const foreign = useMemo(
    () => conversationId !== null && supported && ready && text !== '' && needsTranslation(text, translateTo),
    [conversationId, supported, ready, text, translateTo]
  )
  const id = conversationId ? translationKey(conversationId, key, translateTo, model) : ''
  const result = useTranslations((state) => (id ? state.results[id] : undefined))
  const original = useTranslations((state) => (id ? (state.original[id] ?? false) : false))

  // 开启自动翻译后，只翻译真正出现在屏幕上的内容；长会话不会一次把全部历史都翻一遍。
  useEffect(() => {
    const element = box.current
    if (!foreign || !autoTranslate || result || !element || !conversationId) return
    if (typeof IntersectionObserver === 'undefined') {
      void requestTranslation(rpc, conversationId, id, text, translateTo, model)
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer.disconnect()
      void requestTranslation(rpc, conversationId, id, text, translateTo, model)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [foreign, autoTranslate, result, conversationId, id, text, translateTo, model, rpc, box])

  return {
    foreign,
    result,
    original,
    shown: result?.state === 'done' && !original ? result.text : text,
    translate: () => {
      if (!conversationId) return
      showOriginal(id, false)
      void requestTranslation(rpc, conversationId, id, text, translateTo, model)
    },
    toggle: () => showOriginal(id, !original)
  }
}

/**
 * 回复和计划旁的翻译按钮：
 * 未翻译时显示「翻译」，进行中显示「翻译中…」，完成后在「原文」与「翻译」之间切换，失败时可重试。
 */
export function TranslateButton({
  translated,
  what,
  className = 'message-action'
}: {
  translated: Translated
  /** 用于提示文字的翻译对象名称，例如「这条回复」「这份计划」。 */
  what: string
  className?: string
}) {
  const { result: state, original } = translated
  if (state?.state === 'pending') {
    return (
      <span className={`${className} translate-pending`} role="status">
        翻译中…
      </span>
    )
  }
  if (state?.state === 'done') {
    const by = state.model ? `由 ${state.model} 翻译；原文保留在会话记录里` : '原文保留在会话记录里'
    return (
      <button
        type="button"
        className={className}
        title={original ? `查看译文（${by}）` : `查看原文（${by}）`}
        onClick={translated.toggle}
      >
        {original ? '翻译' : '原文'}
      </button>
    )
  }
  return (
    <button
      type="button"
      className={className}
      data-failed={state?.state === 'failed' || undefined}
      title={state?.state === 'failed' ? `翻译失败：${state.error}；点击重试` : `把${what}翻译成所选语言，原文不会改变`}
      onClick={translated.translate}
    >
      {state?.state === 'failed' ? '翻译失败，重试' : '翻译'}
    </button>
  )
}
