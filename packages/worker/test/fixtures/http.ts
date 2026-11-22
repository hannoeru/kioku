type Call = (input: string, init?: RequestInit) => Promise<Response>

export async function s256(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export class Browser {
  cookies = new Map<string, string>()

  constructor(private readonly call: Call) {}

  async fetch(input: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (this.cookies.size > 0)
      headers.set('Cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '))
    const response = await this.call(input, { ...init, headers })
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = '', ...attributes] = cookie.split(';').map(part => part.trim())
      const separator = pair.indexOf('=')
      const name = pair.slice(0, separator)
      if (attributes.some(attribute => attribute.toLowerCase() === 'max-age=0'))
        this.cookies.delete(name)
      else
        this.cookies.set(name, pair.slice(separator + 1))
    }
    return response
  }
}
