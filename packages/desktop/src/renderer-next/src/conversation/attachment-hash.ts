// 附件去重用的内容指纹。浏览器和 Electron 都提供 SubtleCrypto；非安全上下文没有时
// 退化为大小，至少挡住重复粘贴的同一张截图，不阻断上传。
export async function hashBytes(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return `size-${bytes.byteLength}`
  const digest = await subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
