import type { BrowserTab } from '@antumi/protocol'
import { openBrowserTab } from '../dock/browser-focus'
import { browserTabLabel } from '../dock/browser-tabs'
import './chat-browser-tabs.css'

/**
 * A quiet strip above the composer: the pages this conversation's Agent has open. It opens the
 * browser dock on the chosen page instead of taking over the screen while the Agent works.
 */
export function ChatBrowserTabs({ tabs }: { tabs: readonly BrowserTab[] }) {
  if (!tabs.length) return null
  const active = tabs.find((tab) => tab.active) ?? tabs.at(-1)
  return (
    <div className="chat-browser-tabs" aria-label="本会话的浏览器页面">
      <span className="chat-browser-tabs-label">浏览器</span>
      <div className="chat-browser-tabs-list">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className="chat-browser-tab"
            aria-pressed={tab.id === active?.id}
            title={`${browserTabLabel(tab)} · ${tab.url}`}
            onClick={() => openBrowserTab(tab.id)}
          >
            {tab.loading ? <span className="chat-browser-tab-loading" aria-hidden="true" /> : null}
            {tab.agentActing ? <span className="chat-browser-tab-agent" aria-hidden="true" /> : null}
            <span className="chat-browser-tab-name">{browserTabLabel(tab)}</span>
          </button>
        ))}
      </div>
      <button type="button" className="chat-browser-tabs-open" onClick={() => active && openBrowserTab(active.id)}>
        打开
      </button>
    </div>
  )
}
