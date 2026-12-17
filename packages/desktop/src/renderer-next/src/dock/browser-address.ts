/** Turn address-bar text into a URL without guessing a search engine. */
export function browserAddressUrl(input: string): string | null {
  const value = input.trim()
  if (!value) return null
  if (/^(https?|file|about):/i.test(value)) return value
  if (/^\/\//.test(value)) return `https:${value}`
  const local =
    /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d+)?(?:[/?#].*)?$/i.test(
      value
    ) || /^(?:[a-z0-9-]+\.)+localhost(?::\d+)?(?:[/?#].*)?$/i.test(value)
  return `${local ? 'http' : 'https'}://${value}`
}

export function displayBrowserAddress(url: string | undefined): string {
  return !url || url === 'about:blank' ? '' : url
}
