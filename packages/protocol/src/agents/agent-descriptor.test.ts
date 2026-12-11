import { describe, expect, it } from 'vitest'
import { AGENT_KINDS } from '../agent'
import { ChatPermissionMode } from '../chat'
import { AGENT_DESCRIPTORS } from './index'

describe('agent descriptors', () => {
  it('gives every agent a tier and valid start, discussion and read-only modes', () => {
    for (const agent of AGENT_KINDS) {
      const descriptor = AGENT_DESCRIPTORS[agent]
      expect(['full', 'basic'], agent).toContain(descriptor.tier)
      expect(descriptor.startModes.length, agent).toBeGreaterThan(0)
      for (const mode of [descriptor.defaultStartMode, descriptor.discussionMode, descriptor.readOnlyMode, ...descriptor.startModes]) {
        expect(ChatPermissionMode.safeParse(mode).success, `${agent} ${mode}`).toBe(true)
      }
      expect(descriptor.modes[descriptor.defaultStartMode], `${agent} default`).toBeDefined()
      for (const mode of descriptor.startModes) expect(descriptor.modes[mode], `${agent} ${mode}`).toBeDefined()
    }
  })

  it('holds full agents to the unattended, bypass and plan contract', () => {
    for (const agent of AGENT_KINDS.filter((kind) => AGENT_DESCRIPTORS[kind].tier === 'full')) {
      const descriptor = AGENT_DESCRIPTORS[agent]
      expect(descriptor.capabilities.unattended, agent).toBe(true)
      expect(descriptor.capabilities.bypass, agent).toBe(true)
      expect(descriptor.modes.plan, agent).toBeDefined()
      expect(descriptor.modes.ask, agent).toBeDefined()
      expect(descriptor.modes.acceptEdits, agent).toBeDefined()
    }
  })
})
