import { useEffect, useState } from 'react'
import type { ModelProvider } from '@antumi/protocol'
import { useCore } from '../core/core'
import { agentPickerErrorText } from '../ui/agent-picker'

// core 是 Provider 列表的唯一来源；连接后拉一次，之后跟随 core 的推送。
// 读取失败要留下原因：空列表不能同时表示“没有 Provider”和“请求失败”。
export function useModelProviders(): {
  providers: ModelProvider[]
  loaded: boolean
  error: string | null
} {
  const rpc = useCore((state) => state.rpc)
  const [state, setState] = useState<{
    providers: ModelProvider[]
    loaded: boolean
    error: string | null
  }>({ providers: [], loaded: false, error: null })
  useEffect(() => {
    if (!rpc || !rpc.features.includes('model-providers')) {
      setState({ providers: [], loaded: true, error: null })
      return
    }
    let disposed = false
    // 读取期间收到的变更包含完整列表，迟到的首次查询不能覆盖它或重新显示错误。
    let changed = false
    void rpc.call('modelProviders.list', {}).then(
      (providers) => {
        if (!disposed && !changed) setState({ providers, loaded: true, error: null })
      },
      (reason: unknown) => {
        if (!disposed && !changed) setState({ providers: [], loaded: true, error: agentPickerErrorText(reason) })
      }
    )
    const off = rpc.on('modelProviders.changed', ({ providers }) => {
      changed = true
      if (!disposed) setState({ providers, loaded: true, error: null })
    })
    return () => {
      disposed = true
      off()
    }
  }, [rpc])
  return state
}
