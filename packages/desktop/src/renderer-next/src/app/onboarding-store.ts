import { useSyncExternalStore } from 'react'
import {
  ONBOARDING_STORAGE_KEY,
  OPEN_ONBOARDING_EVENT,
  createOnboardingState,
  decideFirstRunOnboarding,
  parseOnboardingState,
  restartOnboarding,
  serializeOnboardingState,
  type OnboardingState
} from './onboarding'

// 引导在 Welcome、设置页与对话框之间共享；一个轻量订阅器让它们看到同一份持久化状态。
const listeners = new Set<() => void>()

function readStored(): OnboardingState | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(ONBOARDING_STORAGE_KEY)
    return raw ? parseOnboardingState(raw) : null
  } catch {
    return null
  }
}

let current: OnboardingState = readStored() ?? createOnboardingState()

function snapshot(): OnboardingState {
  return current
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function write(next: OnboardingState): void {
  current = next
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(ONBOARDING_STORAGE_KEY, serializeOnboardingState(next))
    } catch {
      // 存储被禁用时只保留本次会话的引导状态。
    }
  }
  for (const listener of listeners) listener()
}

export function useOnboardingState(): OnboardingState {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

export function setOnboardingState(next: OnboardingState): void {
  write(next)
}

// 异步操作完成时基于最新状态更新，避免用开始请求时的旧快照覆盖用户刚做的跳过/完成。
export function updateOnboardingState(
  update: (state: OnboardingState) => OnboardingState
): void {
  const next = update(current)
  if (next !== current) write(next)
}

// 首次运行判定：只在 core 已连接且没有任何会话/项目时自动出现；已有数据的老用户不被打断。
export function ensureFirstRunOnboarding(connected: boolean, hasWork: boolean): void {
  const saved = current.status === 'new' ? null : current
  const next = decideFirstRunOnboarding({ saved, connected, hasWork })
  if (next) write(next)
}

export function restartOnboardingState(): void {
  write(restartOnboarding())
}

// 设置页/帮助入口重新打开引导：先恢复状态，再让已挂载的 App 打开对话框。
export function requestOnboarding(): void {
  restartOnboardingState()
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(OPEN_ONBOARDING_EVENT))
}
