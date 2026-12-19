import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { EffortEnergySlider } from './EffortEnergySlider'

const efforts = ['low', 'medium', 'high', 'xhigh', 'ultra']

function render(props: {
  value: string
  allowDefault?: boolean
  onChange?: (effort: string) => void
}) {
  return renderToStaticMarkup(
    createElement(EffortEnergySlider, {
      efforts,
      value: props.value,
      onChange: props.onChange ?? (() => {}),
      allowDefault: props.allowDefault
    })
  )
}

describe('EffortEnergySlider markup', () => {
  it('shows the current effort, spectrum position and slider semantics', () => {
    const html = render({ value: 'high' })
    expect(html).toContain('energy-title">高<')
    expect(html).toContain('>High<')
    expect(html).toContain('aria-valuenow="2"')
    expect(html).toContain('aria-valuemax="4"')
    expect(html).toContain('aria-valuetext="高"')
    expect(html).toContain('--p:50%')
    expect(html).toContain('var(--energy-3)')
    expect(html).toContain('深入推理复杂任务')
  })

  it('renders the default effort without highlighting a position or reset button', () => {
    const html = render({ value: '', allowDefault: true })
    expect(html).toContain('energy-title is-default">默认<')
    expect(html).toContain('>Default<')
    expect(html).toContain('--p:0%')
    expect(html).not.toContain('energy-reset')
    expect(html).toContain('使用模型默认的推理强度')
  })

  it('offers a reset button only when a default is allowed and an effort is set', () => {
    expect(render({ value: 'high', allowDefault: true })).toContain('energy-reset')
    expect(render({ value: 'high', allowDefault: false })).not.toContain('energy-reset')
  })

  it('marks the infinity shortcut as pressed at the strongest effort', () => {
    expect(render({ value: 'ultra' })).toContain('aria-pressed="true"')
    expect(render({ value: 'low' })).toContain('aria-pressed="false"')
  })
})
