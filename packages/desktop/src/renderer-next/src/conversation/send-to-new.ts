import {
  ChatPermissionMode,
  canReuseConversation,
  type AgentKind,
  type ChatReference,
  type Conversation,
  type ConversationConfiguration,
  type RpcConnection
} from '@antumi/protocol'

// conversations.create 的请求体。单独拆出来是为了让“从当前会话复制配置”这件事
// 可以被测试，也避免在组件里重复判断 deferred / chat-options 这些能力位。
export type NewConversationParams = {
  agent: AgentKind
  projectPaths: string[]
  deferStart?: boolean
  deferWorkspace?: boolean
  allowBypass?: boolean
  permissionMode?: ChatPermissionMode
  model?: string
  effort?: string
  modelProvider?: string
  profileId?: string
  account?: string
}

export function newConversationParams(
  configuration: ConversationConfiguration,
  features: readonly string[]
): NewConversationParams {
  const deferred = features.includes('deferred-conversation-start')
  const options = features.includes('chat-options')
  const mode = ChatPermissionMode.safeParse(configuration.permissionMode)
  return {
    agent: configuration.agent,
    projectPaths: configuration.projectPaths,
    // 延迟启动让第一条消息先落进新会话，Agent 在后台启动；旧 core 只能立刻启动。
    ...(deferred ? { deferStart: true } : {}),
    ...(deferred && features.includes('deferred-workspace') ? { deferWorkspace: true } : {}),
    ...(options ? { allowBypass: true } : {}),
    ...(options && mode.success ? { permissionMode: mode.data } : {}),
    ...(options && configuration.model ? { model: configuration.model } : {}),
    ...(options && configuration.effort ? { effort: configuration.effort } : {}),
    ...(configuration.modelProvider ? { modelProvider: configuration.modelProvider } : {}),
    ...(configuration.profileId ? { profileId: configuration.profileId } : {}),
    ...(configuration.account ? { account: configuration.account } : {})
  }
}

/**
 * 把当前输入原样发送到新会话：沿用当前会话的 Agent、项目、模型、强度、权限和账号，
 * 当前会话继续运行。只负责创建和发送，不切换界面；调用方在成功后清草稿、再打开新会话，
 * 这样打开失败也不会让用户以为消息没发出去而重复发送。
 */
export async function sendToNewConversation(
  rpc: Pick<RpcConnection, 'call' | 'features'>,
  conversation: Conversation,
  message: {
    text: string
    references?: readonly ChatReference[]
    imageIds?: readonly string[]
  }
): Promise<Conversation> {
  if (!canReuseConversation(conversation)) throw new Error('当前会话不能发送到新会话')
  const configuration = await rpc.call('conversations.configuration', { id: conversation.id })
  const created = await rpc.call(
    'conversations.create',
    newConversationParams(configuration, rpc.features)
  )
  await rpc.call('conversations.send', {
    id: created.id,
    text: message.text,
    ...(message.references?.length ? { references: [...message.references] } : {}),
    ...(message.imageIds?.length ? { images: [...message.imageIds] } : {})
  })
  return created
}
