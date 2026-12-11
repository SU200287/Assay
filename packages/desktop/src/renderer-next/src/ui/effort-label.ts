const LABELS: Record<string, string> = {
  none: '无',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
  ultra: '极高'
}

export function effortLabel(effort: string): string {
  return LABELS[effort] ?? effort
}
