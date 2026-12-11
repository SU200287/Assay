import type { RpcConnection } from '@antumi/protocol'
import { SettingsRedesign } from './SettingsRedesign'

// 正式设置入口：分类设置壳统一管理外观、Agent、扩展、自动化、用量与诊断。
// 旧版平铺布局已经移除，避免同一时间存在两套设置界面。
export function SettingsPanel({ rpc, onClose }: { rpc: RpcConnection; onClose: () => void }) {
  return <SettingsRedesign rpc={rpc} onClose={onClose} />
}
