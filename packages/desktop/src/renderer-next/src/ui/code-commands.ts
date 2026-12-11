// 只有 shell 围栏里的命令可以运行；console 块只取 `$ ` 开头的行，其余是输出。
const SHELL_FENCES = new Set(['bash', 'sh', 'zsh', 'shell', 'console', 'shell-session'])

export function blockCommand(language: string | null, code: string): string | null {
  if (!language || !SHELL_FENCES.has(language.toLowerCase())) return null
  const text = code.replace(/\n+$/, '')
  if (language.toLowerCase() === 'console' || language.toLowerCase() === 'shell-session') {
    const prompted = text
      .split('\n')
      .filter((line) => /^\$ /.test(line))
      .map((line) => line.slice(2))
    return prompted.length ? prompted.join('\n') : null
  }
  return text.trim() ? text : null
}

// 多行命令不直接执行：用户需要先检查再按 Enter；本批次只给单行显示运行按钮。
export function runsAtOnce(command: string): boolean {
  return !command.includes('\n')
}
