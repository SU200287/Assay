// core 和 Git 对“项目/工作区不可用”的几种说法。只认这些明确信号，避免把普通的
// 文件读取失败或 Agent 工具报错误判成工作区问题。
const MISSING_WORKSPACE_PATTERNS: readonly RegExp[] = [
  /\bmissing-repo\b/i,
  /\binvalid-workspace\b/i,
  /\brepo-not-git\b/i,
  /\bworktree-not-git\b/i,
  /\bnot a git repo(?:sitory)?\b/i,
  /不是\s*Git\s*工作区/,
  /(?:项目|工作区|仓库|目录|文件夹)[^。\n]{0,20}(?:不存在|找不到|已丢失|不可访问|未找到)/,
  /(?:project|workspace|repository|repo|directory|folder)[^.\n]{0,40}(?:does not exist|not found|is missing|unavailable)/i,
  // 只有 chdir/stat/scandir 这类目录操作失败才当作工作区问题；open 失败通常是普通文件缺失。
  /\bENOENT\b[^\n]{0,160}\b(?:spawn|chdir|stat|scandir)\b/i,
  /(?:spawn|chdir|stat|scandir)[^\n]{0,160}\bENOENT\b/i
]

/** 一份错误文字是否指向缺失的项目/工作区，而不是普通文件或工具失败。 */
export function isMissingWorkspaceError(text: string | null | undefined): boolean {
  const message = text?.trim()
  if (!message) return false
  return MISSING_WORKSPACE_PATTERNS.some((pattern) => pattern.test(message))
}
