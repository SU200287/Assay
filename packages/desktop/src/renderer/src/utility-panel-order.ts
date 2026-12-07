import { localized, t } from './i18n'
export type UtilityPanelKind = 'browser' | 'terminal' | 'ports' | 'files' | 'git' | 'checks' | 'delegation'
export type UtilityPanelsOpen = Record<UtilityPanelKind, boolean>

export const UTILITY_PANELS: readonly UtilityPanelKind[] = ['files', 'git', 'browser', 'checks', 'delegation', 'ports', 'terminal']
export const UTILITY_PANEL_NAME: Record<UtilityPanelKind, string> = localized(() => ({ browser: t('BrowserSidePanel.browser'), terminal: t('SettingsPage.terminal'), ports: t('PortsPanel.ports'), files: t('FilesPanel.explorer'), git: t('GitPanel.sourceControl'), checks: t('ChecksPanel.title'), delegation: t('UtilityPanelDock.delegation') }))
// Every tool and the two task views share the dock; opening past seven puts the oldest tab away.
export const MAX_UTILITY_PANELS = 7

// Open panels are ordered from top to bottom. Closing removes a panel; reopening appends it.
export function updateUtilityPanelOrder(
  order: readonly UtilityPanelKind[],
  panel: UtilityPanelKind,
  open: boolean
): UtilityPanelKind[] {
  const withoutPanel = order.filter((item) => item !== panel)
  return open ? [...withoutPanel, panel] : withoutPanel
}

// The open panels in the dock's fixed tab order: explorer, source control, browser, checks,
// subagents, ports, terminal.
export function visibleUtilityPanelOrder(_order: readonly UtilityPanelKind[], open: UtilityPanelsOpen): UtilityPanelKind[] {
  return UTILITY_PANELS.filter((panel) => open[panel])
}

// Opening a panel appends its tab; one already open stays where it is. Past seven, the oldest goes.
export function openUtilityPanel(order: readonly UtilityPanelKind[], open: UtilityPanelsOpen, panel: UtilityPanelKind): UtilityPanelKind[] {
  const current = visibleUtilityPanelOrder(order, open)
  if (current.includes(panel)) return current
  return [...current, panel].slice(-MAX_UTILITY_PANELS)
}
