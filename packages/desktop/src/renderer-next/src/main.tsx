import '@fontsource-variable/geist-mono'
import '@fontsource-variable/noto-sans-sc'
import '@xterm/xterm/css/xterm.css'
import './ui/tokens.css'
import './ui/shell.css'
import { lazy, Suspense, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { AppErrorBoundary } from './app/AppErrorBoundary'
import { SettingsHost } from './app/SettingsHost'
import { UiCommandBridge } from './app/UiCommandBridge'
import { ConnectionNotice } from './app/ConnectionNotice'
import { startNotificationClicks } from './app/system-notifications'
import { ToastHost } from './app/ToastHost'
import { ConfirmHost } from './ui/ConfirmDialog'
import { PromptHost } from './ui/PromptDialog'
import { ProjectDialogHost } from './app/ProjectDialog'
import { useBrowserOcclusionObserver } from './dock/browser-occlusion'
// 壳层 P0 样式放在组件样式之后，900px 收口规则才能覆盖更早的响应式声明。
import './ui/shell-chrome.css'
// Loaded after the component styles so its keyboard and contrast rules win.
import './ui/accessibility.css'

// 非首屏界面按需加载：命令面板、任务看板、更新卡片和通知监听在大多数启动里并不出现，
// 把它们的组件树和样式拆到独立 chunk，主 chunk 少解析一大块代码。空闲时再预热这些 chunk，
// 第一次打开时基本无需等待加载。
const loadCommandPalette = () => import('./app/CommandPalette')
const loadTaskBoard = () => import('./app/TaskBoard')
const loadUpdateCard = () => import('./app/UpdateCard')
const loadAgentNotifications = () => import('./app/AgentNotifications')
const CommandPalette = lazy(() => loadCommandPalette().then((module) => ({ default: module.CommandPalette })))
const TaskBoard = lazy(() => loadTaskBoard().then((module) => ({ default: module.TaskBoard })))
const UpdateCard = lazy(() => loadUpdateCard().then((module) => ({ default: module.UpdateCard })))
const AgentNotifications = lazy(() => loadAgentNotifications().then((module) => ({ default: module.AgentNotifications })))

function AssayRoot() {
  // 原生浏览器页面盖在 renderer 之上；任何对话框出现时都要先把页面收下去。
  useBrowserOcclusionObserver()
  useEffect(() => {
    // 跳过链接需要一个可聚焦的主区域；App 已经渲染 <main>，这里只补 id 和程序化焦点，
    // 不改动 App 的组件逻辑。
    const main = document.querySelector('main')
    if (main) {
      main.id = 'main-content'
      main.tabIndex = -1
    }

    // 头部菜单是唯一没有自己处理 Escape 的菜单。只在没有对话框占用按键时关闭它，
    // 保证弹窗的 Escape 层级行为不变，并把焦点还给触发按钮。
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"]')) return
      const menu = document.querySelector('.head-menu[role="menu"]')
      if (!menu) return
      const trigger = menu.parentElement?.querySelector('button[aria-haspopup="menu"]')
      if (!(trigger instanceof HTMLElement)) return
      event.preventDefault()
      trigger.click()
      trigger.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    // 首屏稳定后预热懒加载块，第一次打开这些界面时更接近即时显示。
    const timer = window.setTimeout(() => {
      void Promise.allSettled([
        loadCommandPalette(),
        loadTaskBoard(),
        loadUpdateCard(),
        loadAgentNotifications()
      ])
    }, 1500)
    return () => window.clearTimeout(timer)
  }, [])

  useEffect(() => {
    // CSS 只能缩短动画；组件里显式传 behavior: 'smooth' 的滚动仍会动。这里在
    // “减少动态效果”生效时全局把滚动改为即时，并在偏好变化或卸载时恢复原方法。
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const originalScrollTo = Element.prototype.scrollTo
    const originalScrollIntoView = Element.prototype.scrollIntoView

    const forceAuto = (args: unknown[]) => {
      const first = args[0]
      if (typeof first === 'object' && first !== null) {
        args[0] = Object.assign({}, first, { behavior: 'auto' })
      }
    }

    const scrollTo = function (this: Element, ...args: unknown[]) {
      forceAuto(args)
      return Reflect.apply(originalScrollTo, this, args)
    }
    const scrollIntoView = function (this: Element, ...args: unknown[]) {
      forceAuto(args)
      return Reflect.apply(originalScrollIntoView, this, args)
    }

    const applyPreference = () => {
      if (reduced.matches) {
        Element.prototype.scrollTo = scrollTo
        Element.prototype.scrollIntoView = scrollIntoView
      } else {
        Element.prototype.scrollTo = originalScrollTo
        Element.prototype.scrollIntoView = originalScrollIntoView
      }
    }

    applyPreference()
    reduced.addEventListener('change', applyPreference)
    return () => {
      reduced.removeEventListener('change', applyPreference)
      Element.prototype.scrollTo = originalScrollTo
      Element.prototype.scrollIntoView = originalScrollIntoView
    }
  }, [])

  return (
    <>
      <a className="skip-link" href="#main-content">
        跳到主要内容
      </a>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
      <SettingsHost />
      <UiCommandBridge />
      <Suspense fallback={null}>
        <CommandPalette />
      </Suspense>
      <Suspense fallback={null}>
        <TaskBoard />
      </Suspense>
      <Suspense fallback={null}>
        <AgentNotifications />
      </Suspense>
      <ConnectionNotice />
      <ToastHost />
      <Suspense fallback={null}>
        <UpdateCard />
      </Suspense>
      <ConfirmHost />
      <PromptHost />
      <ProjectDialogHost />
    </>
  )
}

startNotificationClicks()

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(<AssayRoot />)
}
