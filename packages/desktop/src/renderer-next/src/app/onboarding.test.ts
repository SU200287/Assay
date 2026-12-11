import { describe, expect, it } from 'vitest'
import {
  advanceOnboarding,
  completeOnboarding,
  createOnboardingState,
  decideFirstRunOnboarding,
  goToOnboardingStep,
  isOnboardingStepComplete,
  markPermissionsSeen,
  markThemeChosen,
  onboardingProgress,
  parseOnboardingState,
  previousOnboardingStep,
  restartOnboarding,
  serializeOnboardingState,
  skipOnboarding,
  type OnboardingFacts
} from './onboarding'

const facts = (overrides: Partial<OnboardingFacts> = {}): OnboardingFacts => ({
  agentReady: true,
  agentLoading: false,
  agentError: null,
  projectCount: 1,
  themeChosen: false,
  permissionsSeen: false,
  ...overrides
})

const active = (overrides: Partial<ReturnType<typeof createOnboardingState>> = {}) => ({
  ...createOnboardingState('active', 10),
  ...overrides
})

describe('first-run onboarding detection', () => {
  it('starts only for a connected, empty workspace without a saved decision', () => {
    expect(decideFirstRunOnboarding({ saved: null, connected: false, hasWork: false })).toBeNull()
    expect(decideFirstRunOnboarding({ saved: null, connected: true, hasWork: true })).toBeNull()
    expect(decideFirstRunOnboarding({ saved: null, connected: true, hasWork: false })?.status).toBe('active')
  })

  it('does not reopen after completion or an explicit skip, but resumes an active guide', () => {
    expect(decideFirstRunOnboarding({ saved: active({ status: 'complete' }), connected: true, hasWork: true })).toBeNull()
    expect(decideFirstRunOnboarding({ saved: active({ status: 'skipped' }), connected: true, hasWork: false })).toBeNull()
    expect(decideFirstRunOnboarding({ saved: active({ step: 'theme' }), connected: true, hasWork: true })?.step).toBe('theme')
  })

  it('round-trips saved progress and rejects malformed storage', () => {
    const saved = active({ step: 'project', themeChosen: true, permissionsSeen: true })
    expect(parseOnboardingState(serializeOnboardingState(saved))).toEqual(saved)
    expect(parseOnboardingState('not json')).toMatchObject({
      status: 'new',
      step: 'agent',
      themeChosen: false,
      permissionsSeen: false
    })
    expect(parseOnboardingState(JSON.stringify({ status: 'weird', step: 'nope' }))).toMatchObject({
      status: 'new',
      step: 'agent'
    })
  })
})

describe('onboarding step transitions', () => {
  it('never advances while the current step is incomplete', () => {
    const notInstalled = facts({ agentReady: false })
    expect(advanceOnboarding(active(), notInstalled)).toEqual({ state: active(), blocked: true })
    expect(advanceOnboarding(active(), facts({ agentLoading: true }))).toEqual({ state: active(), blocked: true })
    expect(advanceOnboarding(active(), facts({ agentReady: false, agentError: 'offline' })).blocked).toBe(true)
  })

  it('walks agent → project → theme → permissions and then completes', () => {
    const agentDone = advanceOnboarding(active(), facts({ projectCount: 0 }))
    expect(agentDone.blocked).toBe(false)
    expect(agentDone.state.step).toBe('project')

    const projectPending = advanceOnboarding(agentDone.state, facts({ projectCount: 0 }))
    expect(projectPending.blocked).toBe(true)
    const projectDone = advanceOnboarding(agentDone.state, facts())
    expect(projectDone.state.step).toBe('theme')

    expect(advanceOnboarding(projectDone.state, facts()).blocked).toBe(true)
    const themed = markThemeChosen(projectDone.state, 20)
    expect(isOnboardingStepComplete('theme', themed, facts())).toBe(true)
    const themeDone = advanceOnboarding(themed, facts())
    expect(themeDone.state.step).toBe('permissions')

    expect(advanceOnboarding(themeDone.state, facts()).blocked).toBe(true)
    const permitted = markPermissionsSeen(themeDone.state, 30)
    expect(advanceOnboarding(permitted, facts()).state).toMatchObject({
      status: 'complete',
      step: 'permissions'
    })
  })

  it('skips steps that are already complete and finds the first remaining one', () => {
    const state = active({ step: 'agent', themeChosen: true, permissionsSeen: true })
    const result = advanceOnboarding(state, facts({ projectCount: 0 }))
    expect(result.state.step).toBe('project')
  })

  it('returns to an earlier unfinished step instead of completing early', () => {
    const state = active({ step: 'permissions', permissionsSeen: true })
    const result = advanceOnboarding(state, facts({ agentReady: false, projectCount: 0 }))
    expect(result.blocked).toBe(false)
    expect(result.state.step).toBe('agent')
  })

  it('treats theme and permissions facts as completion without losing an explicit choice', () => {
    const state = active({ step: 'theme' })
    expect(isOnboardingStepComplete('theme', state, facts({ themeChosen: true }))).toBe(true)
    expect(isOnboardingStepComplete('permissions', state, facts({ permissionsSeen: true }))).toBe(true)
    expect(isOnboardingStepComplete('project', state, facts({ projectCount: 0 }))).toBe(false)
  })

  it('moves backward, jumps to a chosen step, and refuses to edit a finished guide', () => {
    const atTheme = active({ step: 'theme' })
    expect(previousOnboardingStep(atTheme).step).toBe('project')
    expect(previousOnboardingStep(active()).step).toBe('agent')
    expect(goToOnboardingStep(atTheme, 'permissions').step).toBe('permissions')
    const completed = completeOnboarding(atTheme, 50)
    expect(goToOnboardingStep(completed, 'agent')).toBe(completed)
    expect(previousOnboardingStep(completed)).toBe(completed)
  })

  it('persists skip, completion, and restart as explicit statuses', () => {
    expect(skipOnboarding(active(), 60)).toMatchObject({ status: 'skipped', updatedAt: 60 })
    expect(completeOnboarding(active(), 61)).toMatchObject({ status: 'complete', updatedAt: 61 })
    expect(restartOnboarding(62)).toMatchObject({
      status: 'active',
      step: 'agent',
      themeChosen: false,
      permissionsSeen: false,
      updatedAt: 62
    })
  })

  it('reports progress from the same completion rules the footer uses', () => {
    const state = active({ step: 'theme', themeChosen: true })
    const progress = onboardingProgress(state, facts({ permissionsSeen: true }))
    expect(progress.total).toBe(4)
    expect(progress.doneCount).toBe(4)
    expect(progress.completed).toEqual({
      agent: true,
      project: true,
      theme: true,
      permissions: true
    })
  })
})
