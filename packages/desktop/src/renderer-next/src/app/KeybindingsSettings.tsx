import { useEffect, useMemo, useState } from 'react'
import { Icon } from '../ui/Icon'
import {
  KEYBINDING_ACTIONS,
  KEYBINDING_GROUPS,
  KEYBINDING_PLATFORM,
  KEYBINDINGS,
  KEYBINDING_SCOPE_LABELS,
  bindingFromEvent,
  bindingsFor,
  formatKeybinding,
  isReservedKeybinding,
  keybindingConflict,
  keybindingLabel,
  type KeybindingAction
} from './keybindings'
import { useKeybindings } from './keybindings-store'
import './keybindings.css'

type Feedback = {
  readonly tone: 'ok' | 'error'
  readonly message: string
}

function definitionOf(action: KeybindingAction) {
  return KEYBINDINGS[action]
}

// 设置页里的快捷键录入器。所有动作共用一份注册表，录入时暂停其他应用动作，
// 冲突、保留键和存储失败都在原位置说明，不留“看起来能点但没反应”的控件。
export function KeybindingsSettings() {
  const settings = useKeybindings((state) => state.settings)
  const setOverride = useKeybindings((state) => state.setOverride)
  const resetAll = useKeybindings((state) => state.resetAll)
  const platform = KEYBINDING_PLATFORM

  const [query, setQuery] = useState('')
  const [recording, setRecording] = useState<KeybindingAction | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)

  const customized = KEYBINDING_ACTIONS.some(
    (action) => settings[platform]?.[action] !== undefined
  )

  // 录入期间用 capture 监听抢占按键：输入法组合和 AltGraph 不拦截，
  // 其余按键在 window 上立即停止传播，避免同时触发 App、面板或输入框动作。
  useEffect(() => {
    if (!recording) return
    const action = recording
    const capture = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        event.getModifierState('AltGraph')
      ) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.repeat) return
      if (event.key === 'Escape') {
        setRecording(null)
        setFeedback(null)
        return
      }
      const binding = bindingFromEvent(event)
      if (!binding) return

      const conflict = keybindingConflict(settings, platform, action, [binding])
      if (conflict) {
        setFeedback({
          tone: 'error',
          message: `与「${definitionOf(conflict).label}」冲突（${KEYBINDING_SCOPE_LABELS[definitionOf(conflict).scope]}）。请先解除对方的绑定，或换一个组合。`
        })
        return
      }
      if (isReservedKeybinding(action, binding, platform)) {
        setFeedback({
          tone: 'error',
          message: '这个组合被系统、输入框或文本编辑占用，无法用于应用动作。'
        })
        return
      }
      if (!setOverride(action, binding)) {
        setFeedback({
          tone: 'error',
          message: '无法保存到这里：本机存储不可用。原绑定保持不变。'
        })
        return
      }
      setRecording(null)
      setFeedback({
        tone: 'ok',
        message: `「${definitionOf(action).label}」已设为 ${formatKeybinding(binding, platform)}。`
      })
    }
    window.addEventListener('keydown', capture, true)
    return () => window.removeEventListener('keydown', capture, true)
  }, [recording, settings, platform, setOverride])

  const cancelRecording = () => {
    setRecording(null)
    setFeedback(null)
  }

  const disableAction = (action: KeybindingAction) => {
    setRecording(null)
    if (!setOverride(action, null)) {
      setFeedback({ tone: 'error', message: '无法保存到这里：本机存储不可用。' })
      return
    }
    setFeedback({ tone: 'ok', message: `已禁用「${definitionOf(action).label}」。` })
  }

  const resetAction = (action: KeybindingAction) => {
    setRecording(null)
    if (!setOverride(action, undefined)) {
      setFeedback({ tone: 'error', message: '无法保存到这里：本机存储不可用。' })
      return
    }
    setFeedback({ tone: 'ok', message: `已恢复「${definitionOf(action).label}」的默认按键。` })
  }

  const resetEverything = () => {
    setRecording(null)
    if (!resetAll()) {
      setFeedback({ tone: 'error', message: '无法保存到这里：本机存储不可用。' })
      return
    }
    setFeedback({ tone: 'ok', message: '已恢复当前平台的全部默认按键。' })
  }

  const needle = query.trim().toLowerCase()
  const visibleGroups = useMemo(
    () =>
      KEYBINDING_GROUPS.map((group) => ({
        ...group,
        actions: group.actions.filter((action) => {
          const definition = definitionOf(action)
          const text = [
            definition.label,
            definition.description,
            KEYBINDING_SCOPE_LABELS[definition.scope],
            keybindingLabel(settings, platform, action)
          ]
            .join(' ')
            .toLowerCase()
          return text.includes(needle)
        })
      })).filter((group) => group.actions.length > 0),
    [needle, settings, platform]
  )
  const visibleCount = visibleGroups.reduce(
    (count, group) => count + group.actions.length,
    0
  )

  return (
    <div className="keybindings" data-keybinding-recording={recording ? true : undefined}>
      <div className="keybindings-toolbar">
        <label className="keybindings-search">
          <Icon name="search" size={13} />
          <input
            type="search"
            value={query}
            aria-label="搜索快捷键"
            placeholder="搜索动作、作用域或按键"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn small"
          disabled={!customized}
          onClick={resetEverything}
        >
          全部恢复默认
        </button>
      </div>

      <p className="keybindings-hint">
        {platform === 'darwin'
          ? 'macOS 使用 ⌘；点击按键组合后按下新组合，Esc 取消。'
          : 'Windows / Linux 使用 Ctrl；点击按键组合后按下新组合，Esc 取消。'}
        {' '}
        禁用只关闭键盘入口；需要时可在设置里恢复，不会隐藏对应按钮。
      </p>

      {feedback ? (
        <p
          className={`keybindings-feedback ${feedback.tone}`}
          role={feedback.tone === 'error' ? 'alert' : 'status'}
        >
          {feedback.message}
        </p>
      ) : null}

      {recording ? (
        <div className="keybindings-recording" role="status">
          <span>
            当前动作「{definitionOf(recording).label}」
          </span>
          <span className="keybindings-scope">
            {KEYBINDING_SCOPE_LABELS[definitionOf(recording).scope]}
          </span>
          <span>按下组合键；Esc 取消。</span>
          <button type="button" className="btn ghost small" onClick={cancelRecording}>
            取消录入
          </button>
        </div>
      ) : null}

      {visibleGroups.map((group) => (
        <section className="keybindings-group" key={group.scope}>
          <header className="keybindings-group-head">
            <h4>{group.label}</h4>
            <p>{group.description}</p>
          </header>
          {group.actions.map((action) => {
            const definition = definitionOf(action)
            const keys = keybindingLabel(settings, platform, action)
            const defaultKeys =
              definition
                .defaults(platform)
                .map((binding) => formatKeybinding(binding, platform))
                .join(' / ') || '未绑定'
            const currentBindings = bindingsFor(settings, platform, action)
            const conflictWith = keybindingConflict(
              settings,
              platform,
              action,
              currentBindings
            )
            const isCustom = settings[platform]?.[action] !== undefined
            const isRecording = recording === action
            return (
              <div
                className={`keybindings-row${isRecording ? ' is-recording' : ''}`}
                key={action}
              >
                <div className="keybindings-row-text">
                  <span className="keybindings-row-label">
                    {definition.label}
                    <span className="keybindings-scope">
                      {KEYBINDING_SCOPE_LABELS[definition.scope]}
                    </span>
                  </span>
                  <p className="keybindings-row-desc">{definition.description}</p>
                  {isCustom ? (
                    <p className="keybindings-row-default">
                      恢复默认会回到 {defaultKeys}
                    </p>
                  ) : null}
                  {conflictWith ? (
                    <p className="keybindings-row-warning" role="alert">
                      与「{definitionOf(conflictWith).label}」冲突；两个动作都不会触发，请改键或解除对方绑定。
                    </p>
                  ) : null}
                </div>
                <div className="keybindings-row-control">
                  <button
                    type="button"
                    className="keybindings-binding"
                    aria-label={`修改「${definition.label}」的快捷键`}
                    aria-pressed={isRecording}
                    data-unbound={!keys && !isRecording ? true : undefined}
                    onClick={() => {
                      setRecording(isRecording ? null : action)
                      setFeedback(null)
                    }}
                  >
                    {isRecording ? (
                      '按下组合键…'
                    ) : keys ? (
                      <kbd>{keys}</kbd>
                    ) : (
                      '未绑定'
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn ghost small"
                    disabled={!keys}
                    onClick={() => disableAction(action)}
                  >
                    禁用
                  </button>
                  <button
                    type="button"
                    className="btn ghost small"
                    disabled={!isCustom}
                    onClick={() => resetAction(action)}
                  >
                    恢复默认
                  </button>
                </div>
              </div>
            )
          })}
        </section>
      ))}

      {visibleCount === 0 ? (
        <p className="keybindings-empty" role="status">
          没有匹配的快捷键。
          <button type="button" className="btn ghost small" onClick={() => setQuery('')}>
            清除搜索
          </button>
        </p>
      ) : null}
    </div>
  )
}
