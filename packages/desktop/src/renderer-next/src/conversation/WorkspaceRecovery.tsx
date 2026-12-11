import { useState } from 'react'
import type { ChatPermissionMode, ChatReference, Conversation, RpcConnection } from '@antumi/protocol'
import { pickProjectFolder, useCore } from '../core/core'
import { useShell } from '../app/store'
import { Icon } from '../ui/Icon'
import { writeDraftContent } from './composer-draft'
import { shortenMentionedText } from './composer-content'
import './workspace-recovery.css'

/**
 * 工作区不可用时的恢复条。
 *
 * 现有 core 能力有限：可以把项目加入一个尚无项目的会话（conversations.addProject），
 * 可以用所选文件夹新建会话，也可以创建无项目会话；已经绑定项目的会话无法替换路径。
 * 因此按钮只提供真正能完成的动作，并用文案说明会新建会话。
 */
export function WorkspaceRecovery({
  rpc,
  conversation,
  message,
  lastUserText,
  lastUserReferences,
  model,
  effort,
  permissionMode,
  notify,
  onResolved,
  onDismiss
}: {
  rpc: RpcConnection
  conversation: Conversation
  message: string
  /** 失败前最后一条用户消息；新会话会把它放回草稿，避免用户重写。 */
  lastUserText: string
  lastUserReferences?: readonly ChatReference[]
  model: string
  effort: string
  permissionMode: ChatPermissionMode | null
  notify: (message: string) => void
  onResolved: () => void
  onDismiss: () => void
}) {
  const rememberProject = useCore((state) => state.rememberProject)
  const select = useCore((state) => state.select)
  const openChat = useShell((state) => state.openChat)
  const [busy, setBusy] = useState<'folder' | 'recheck' | 'without' | null>(null)
  const canAddProject =
    conversation.managedWorkspace &&
    conversation.projectPaths.length === 0 &&
    rpc.features.includes('conversation-add-project')
  const replacesProject = conversation.projectPaths.length > 0

  const carryDraft = (id: string) => {
    if (!lastUserText.trim()) return
    const content = shortenMentionedText({ text: lastUserText, mentions: lastUserReferences ?? [] })
    writeDraftContent(id, { text: content.text, references: content.mentions })
  }

  // 直接走 conversations.create，才能在 select 之前把上一条消息写进新会话草稿；
  // createDeferred 会先选中会话，草稿恢复就错过时机了。
  const createConversation = async (projectPaths: string[], success: string) => {
    const created = await rpc.call('conversations.create', {
      agent: conversation.agent,
      projectPaths,
      allowBypass: permissionMode === 'bypass',
      deferStart: true,
      ...(permissionMode ? { permissionMode } : {}),
      ...(model.trim() ? { model: model.trim() } : {}),
      ...(effort.trim() ? { effort } : {})
    })
    const primary = projectPaths[0]
    if (primary) rememberProject(primary)
    useCore.setState((state) => ({
      conversations: [created, ...state.conversations.filter((each) => each.id !== created.id)]
    }))
    carryDraft(created.id)
    openChat(created.id)
    await select(created.id)
    notify(success)
    onResolved()
  }

  const chooseFolder = async () => {
    if (busy) return
    setBusy('folder')
    try {
      const path = await pickProjectFolder()
      if (!path) return
      if (canAddProject) {
        const updated = await rpc.call('conversations.addProject', {
          id: conversation.id,
          projectPath: path
        })
        useCore.setState((state) => ({
          conversations: state.conversations.map((each) => (each.id === updated.id ? updated : each))
        }))
        notify('已把项目添加到这个会话')
        onResolved()
        return
      }
      await createConversation([path], '已在所选项目的新会话继续')
    } catch (error) {
      notify(`打开项目失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(null)
    }
  }

  const continueWithoutProject = async () => {
    if (busy) return
    setBusy('without')
    try {
      await createConversation([], '已在无项目的新会话继续，没有项目文件可读写')
    } catch (error) {
      notify(`新建会话失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(null)
    }
  }

  // 只读探测工作区是否还能列出文件；不会启动 Agent，也不会改动会话。
  const recheck = async () => {
    if (busy) return
    setBusy('recheck')
    try {
      await rpc.call('conversations.searchFiles', { id: conversation.id, query: '' })
      notify('工作区现在可以访问了')
      onResolved()
    } catch (error) {
      notify(`工作区仍不可用：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(null)
    }
  }

  const note = replacesProject
    ? '这个会话已绑定项目路径；当前 core 没有替换项目路径的接口。选择文件夹会新建会话，原会话和记录保留。'
    : canAddProject
      ? '会把所选文件夹加入当前会话，聊天记录保留。'
      : '当前 core 不支持把项目加入已有会话；选择文件夹会新建会话。'

  return (
    <div className="workspace-recovery" role="alert">
      <div className="workspace-recovery-head">
        <Icon name="folder" size={13} />
        <strong>项目或工作区不可用</strong>
        <span className="workspace-recovery-spacer" />
        <button type="button" className="workspace-recovery-close" aria-label="关闭提示" title="关闭提示" onClick={onDismiss}>
          ×
        </button>
      </div>
      <p className="workspace-recovery-message" title={message}>
        {message}
      </p>
      <p className="workspace-recovery-note">{note}</p>
      <div className="workspace-recovery-actions">
        <button type="button" className="btn primary" disabled={busy !== null} onClick={() => void chooseFolder()}>
          {busy === 'folder' ? '正在打开…' : canAddProject ? '选择文件夹并添加' : '选择文件夹，新建会话'}
        </button>
        <button type="button" className="btn" disabled={busy !== null} onClick={() => void recheck()}>
          {busy === 'recheck' ? '检查中…' : '重新检查'}
        </button>
        <button type="button" className="btn ghost" disabled={busy !== null} onClick={() => void continueWithoutProject()}>
          {busy === 'without' ? '正在新建…' : '不使用项目，新会话继续'}
        </button>
      </div>
    </div>
  )
}
