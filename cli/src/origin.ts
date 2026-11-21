function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname)
}

export function parsePublicOrigin(value: string): string {
  const url = URL.parse(value.trim())
  const secure = url?.protocol === 'https:' || (url?.protocol === 'http:' && isLoopback(url.hostname))
  if (!url || !secure || url.pathname !== '/' || url.search || url.hash || url.username || url.password)
    throw new Error(`The public origin must be an https origin with no path, for example https://kioku.example.com (http is allowed only for localhost). Got ${JSON.stringify(value)}.`)
  return url.origin
}
