/**
 * 推理强度与「能量光谱」的映射。
 *
 * 设计约定：光谱只表达推理强弱，不铺背景、不做装饰。任意数量的模型档位都会按位置
 * 均匀落入 5 段光谱令牌，因此不同模型（4 档、5 档或更多）都能得到一致的渐变观感。
 */

export const ENERGY_STOPS = [
  '--energy-1',
  '--energy-2',
  '--energy-3',
  '--energy-4',
  '--energy-5'
] as const

const EFFORT_ENGLISH: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  ultra: 'Ultra'
}

const EFFORT_DESCRIPTION: Record<string, string> = {
  none: '不追加额外推理，适合简单改写',
  minimal: '最少推理，响应最快',
  low: '快速响应，适合轻量问答与改写',
  medium: '速度与质量均衡，适合日常任务',
  high: '深入推理复杂任务',
  xhigh: '多步规划与细致核对',
  max: '最大推理预算，耗时更长',
  ultra: '极限推理，适合最难的问题'
}

/** 档位的英文短名，用于强度卡副标题；未知档位返回空串。 */
export function effortEnglish(effort: string): string {
  return EFFORT_ENGLISH[effort] ?? ''
}

/** 档位的一句话说明；未知档位给出中性描述，避免空白。 */
export function effortDescription(effort: string): string {
  return EFFORT_DESCRIPTION[effort] ?? '按模型支持的档位调整推理强度'
}

/**
 * 档位对应的光谱颜色令牌。
 * index < 0（默认档位）或档位为空时返回中间色，只用于拇指的柔光。
 */
export function energyColorVar(efforts: readonly string[], index: number): string {
  if (!efforts.length || index < 0) return 'var(--energy-3)'
  const ratio = efforts.length <= 1 ? 0.5 : index / (efforts.length - 1)
  const stop = Math.round(ratio * (ENERGY_STOPS.length - 1))
  return `var(${ENERGY_STOPS[stop]})`
}

/**
 * 档位在滑轨上的百分比位置。
 * 只有一个档位时停在末端；未选择（默认）时停在起点。
 */
export function energyPercent(efforts: readonly string[], index: number): number {
  if (!efforts.length || index < 0) return 0
  if (efforts.length === 1) return 100
  return (index / (efforts.length - 1)) * 100
}
