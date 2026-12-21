import { TRANSLATE_LANGUAGES, type RpcConnection, type TranslateLanguage } from '@antumi/protocol'

// Translation of expanded reasoning, kept out of the conversation log and the model context:
// results only live in this window's cache. The original reasoning stays in item.text and can be
// shown again at any time.

const PREFERENCE_KEY = 'assay.reasoningTranslateTo'

export type ReasoningTranslation =
  | { status: 'pending' }
  | { status: 'done'; text: string; model: string | null }
  | { status: 'failed'; error: string }

const results = new Map<string, ReasoningTranslation>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function subscribeReasoningTranslations(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function reasoningTranslationOf(key: string): ReasoningTranslation | undefined {
  return results.get(key)
}

export function reasoningTranslationKey(conversationId: string, itemId: string, to: TranslateLanguage): string {
  return `${conversationId}\n${itemId}\n${to}`
}

export function readReasoningTranslateTo(): TranslateLanguage {
  try {
    const saved = localStorage.getItem(PREFERENCE_KEY)
    if (saved && (TRANSLATE_LANGUAGES as readonly string[]).includes(saved)) return saved as TranslateLanguage
  } catch {
    // Storage unavailable: keep the default below.
  }
  return 'zh-CN'
}

export function writeReasoningTranslateTo(to: TranslateLanguage): void {
  try {
    localStorage.setItem(PREFERENCE_KEY, to)
  } catch {
    // Storage unavailable: the choice still applies to this component until it unmounts.
  }
}

// What a passage is mostly written in, by its letters; code, paths and links say nothing of the
// language and are left out. Same heuristic as the reply translator.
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

export function reasoningNeedsTranslation(text: string, to: TranslateLanguage): boolean {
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

export async function translateReasoning(rpc: RpcConnection | null, conversationId: string, itemId: string, text: string, to: TranslateLanguage): Promise<void> {
  const key = reasoningTranslationKey(conversationId, itemId, to)
  const current = results.get(key)
  if (current?.status === 'pending' || current?.status === 'done') return
  if (!rpc) {
    results.set(key, { status: 'failed', error: '还没有连接到 core' })
    emit()
    return
  }
  if (text.length > 60_000) {
    results.set(key, { status: 'failed', error: '这段思考超过 60000 个字符，无法整段翻译；可以复制到别处翻译。' })
    emit()
    return
  }
  results.set(key, { status: 'pending' })
  emit()
  try {
    const translated = await rpc.call('conversations.translate', { id: conversationId, text, to })
    results.set(key, { status: 'done', text: translated.text, model: translated.model })
  } catch (error) {
    results.set(key, { status: 'failed', error: error instanceof Error ? error.message : String(error) })
  }
  emit()
}
