import { useCore } from '../core/core'
import { confirmAction } from '../ui/confirm'
import { closedFile, fileNameOf, openedFile, patchedFile, updateExplorerTabs, useExplorerTabs, type ExplorerFileTab } from './file-tabs'
import { readFileFormat } from './file-format'
import {
  forgetFileDraft,
  loadFileDraft
} from './explorer-drafts'
import { rememberClosedView } from './closed-views'

// 文件树和动态文件页签共用的文件读取/关闭流程：
// 把异步读写从面板组件里拿出来，页签切换或面板卸载时请求仍能写回会话的标签状态。

export type OpenFileTarget = { line?: number; col?: number }
export type OpenFileRestore = {
  scrollTop: number
  scrollLeft: number
  source: boolean
}

export type OpenFileResult = { ok: true } | { ok: false; error: string }

// Keep in sync with core's media list; used only to decide whether files.media is worth a try.
const MEDIA_PATH = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|mp4|m4v|webm|ogv|mov)$/i

function mediaUnavailableText(reason: 'not-found' | 'unsupported' | 'too-large' | 'unreadable'): string {
  switch (reason) {
    case 'too-large':
      return '文件超过 24 MiB，无法预览'
    case 'not-found':
      return '文件不存在'
    case 'unreadable':
      return '文件无法读取'
    case 'unsupported':
      return '不支持预览'
  }
}

function validTarget(target?: OpenFileTarget): { line: number; col?: number } | null {
  // 只接受正整数行号；0 或 NaN 当作“只打开文件”，免得滚到错误位置。
  if (target?.line === undefined || !Number.isInteger(target.line) || target.line <= 0) return null
  return {
    line: target.line,
    ...(target.col !== undefined && Number.isInteger(target.col) && target.col > 0 ? { col: target.col } : {})
  }
}

// 打开一个文件到会话的标签状态。只负责读盘和落库，切换右栏页签由调用方决定。
export async function openExplorerFile(
  conversationId: string,
  path: string,
  target?: OpenFileTarget,
  restore?: OpenFileRestore
): Promise<OpenFileResult> {
  const rpc = useCore.getState().rpc
  if (!rpc || !conversationId) return { ok: false, error: '尚未连接 core，无法打开文件。' }
  const wanted = validTarget(target)
  const targetPatch: Partial<ExplorerFileTab> = {
    targetLine: wanted?.line,
    targetCol: wanted?.col
  }
  // 已打开的文件只切过去，避免重新读取覆盖尚未保存的草稿；同时记下要定位的行。
  if (useExplorerTabs.getState()[conversationId]?.tabs.some((tab) => tab.path === path)) {
    updateExplorerTabs(conversationId, (state) => {
      const patched = patchedFile(
        state,
        path,
        restore
          ? {
              ...targetPatch,
              scrollTop: restore.scrollTop,
              scrollLeft: restore.scrollLeft,
              source: restore.source
            }
          : targetPatch
      )
      return { ...patched, active: path }
    })
    return { ok: true }
  }
  try {
    const read = await rpc.call('files.read', { conversationId, path })
    if (read.kind === 'text') {
      const formatted = readFileFormat(read.text, read)
      const mtimeMs = read.mtimeMs ?? null
      // 上次崩溃/退出留下的未保存草稿：文本仍不同才恢复；已经和磁盘一致就删掉。
      const savedDraft = await loadFileDraft(conversationId, path)
      const restored = savedDraft && savedDraft.text !== formatted.text ? savedDraft : null
      if (savedDraft && !restored) forgetFileDraft(conversationId, path)
      const diskChanged = restored
        ? restored.base !== formatted.text ||
          (restored.mtimeMs !== null && mtimeMs !== null && restored.mtimeMs !== mtimeMs)
        : false
      updateExplorerTabs(conversationId, (state) =>
        openedFile(state, {
          path,
          text: formatted.text,
          draft: restored?.text ?? formatted.text,
          mtimeMs,
          dirty: Boolean(restored),
          editing: Boolean(restored),
          binary: null,
          source: restore?.source ?? false,
          scrollTop: restore?.scrollTop ?? 0,
          scrollLeft: restore?.scrollLeft ?? 0,
          bom: formatted.bom,
          lineEnding: formatted.lineEnding,
          mixedLineEndings: formatted.mixedLineEndings,
          diskChanged,
          missing: false,
          ...targetPatch,
          ...(restored ? { notice: '已恢复上次未保存的草稿', baseText: restored.base, baseMtimeMs: restored.mtimeMs } : {})
        })
      )
      return { ok: true }
    }
    try {
      const preview = await rpc.call('files.preview', { conversationId, path })
      updateExplorerTabs(conversationId, (state) =>
        openedFile(state, {
          path,
          text: '',
          draft: '',
          mtimeMs: null,
          dirty: false,
          editing: false,
          binary: preview,
          source: false,
          scrollTop: restore?.scrollTop ?? 0,
          scrollLeft: restore?.scrollLeft ?? 0,
          ...targetPatch
        })
      )
      return { ok: true }
    } catch {
      // 图片/PDF/Office 之外再试音频和视频；旧 core 没有这个 RPC 时保持原来的错误。
      if (MEDIA_PATH.test(path) && rpc.features.includes('media-preview')) {
        const media = await rpc
          .call('files.media', { conversationId, path })
          .catch(() => null)
        if (media?.kind === 'media') {
          updateExplorerTabs(conversationId, (state) =>
            openedFile(state, {
              path,
              text: '',
              draft: '',
              mtimeMs: null,
              dirty: false,
              editing: false,
              binary: media,
              source: false,
              scrollTop: restore?.scrollTop ?? 0,
              scrollLeft: restore?.scrollLeft ?? 0,
              ...targetPatch
            })
          )
          return { ok: true }
        }
        if (media?.kind === 'unavailable') {
          return { ok: false, error: `无法读取 ${fileNameOf(path)}：${mediaUnavailableText(media.reason)}` }
        }
      }
      return { ok: false, error: `无法读取 ${fileNameOf(path)}：${read.reason}` }
    }
  } catch (reason) {
    return { ok: false, error: reason instanceof Error ? reason.message : String(reason) }
  }
}

// 关闭文件页签：有未保存草稿先确认；关闭后记入“重新打开上次关闭的视图”，但不保留草稿。
export async function closeExplorerFile(
  conversationId: string,
  path: string,
  project?: string
): Promise<boolean> {
  const tab = useExplorerTabs.getState()[conversationId]?.tabs.find((each) => each.path === path)
  if (!tab) return false
  if (tab.dirty) {
    const confirmed = await confirmAction({
      title: `关闭「${fileNameOf(tab.path)}」？`,
      description: '这个文件有未保存的修改，关闭后会丢失。',
      confirmLabel: '放弃修改并关闭',
      danger: true
    })
    if (!confirmed) return false
  }
  forgetFileDraft(conversationId, tab.path)
  rememberClosedView({
    kind: 'file',
    conversationId,
    path: tab.path,
    ...(project ? { project } : {}),
    ...(tab.targetLine !== undefined
      ? { line: tab.targetLine, ...(tab.targetCol !== undefined ? { col: tab.targetCol } : {}) }
      : {}),
    scrollTop: tab.scrollTop,
    scrollLeft: tab.scrollLeft,
    source: tab.source
  })
  updateExplorerTabs(conversationId, (state) => closedFile(state, tab.path))
  return true
}

