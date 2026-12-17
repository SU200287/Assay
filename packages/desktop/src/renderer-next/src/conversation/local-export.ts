/** 本地纯文本导出，点击下载后再释放浏览器使用的临时地址。 */
export function exportMarkdown(name: string, text: string): void {
  download(name, text, 'text/markdown;charset=utf-8')
}

/** 生成无需联网的单文件报告。通过文本节点转义内容，不执行任何嵌入脚本。 */
export function exportReview(name: string, summary: string): void {
  const content = document.createElement('pre')
  content.textContent = summary
  const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>本轮复验摘要</title><body>' + content.outerHTML + '</body></html>'
  download(name, html, 'text/html;charset=utf-8')
}

function download(name: string, text: string, type: string): void {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([text], { type }))
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
