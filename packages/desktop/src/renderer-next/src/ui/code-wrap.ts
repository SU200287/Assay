import { useSyncExternalStore } from 'react'

// 代码块的自动换行是全局阅读偏好：所有消息里的代码块一起切换，并跨重启保留。
const STORAGE_KEY = 'assay.codeWrap'

function read(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

let wrapped = read()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setCodeWrap(value: boolean): void {
  wrapped = value
  try {
    if (value) localStorage.setItem(STORAGE_KEY, '1')
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // 私密窗口或存储已满时只在本次窗口生效。
  }
  for (const listener of listeners) listener()
}

export function useCodeWrap(): readonly [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore(subscribe, () => wrapped, () => false)
  return [value, setCodeWrap] as const
}
