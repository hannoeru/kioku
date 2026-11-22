export function tooManyRequests(pathname: string, retryAfterSeconds: number, description: string): Response {
  const headers = {
    'Retry-After': String(retryAfterSeconds),
    'Cache-Control': 'no-store',
  }
  if (pathname === '/oauth/register')
    return Response.json({ error: 'temporarily_unavailable', error_description: description }, { status: 429, headers })
  return new Response(description, {
    status: 429,
    headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' },
  })
}
