export default {
  fetch: request => Response.json({ message: `tests make no outbound fetch: ${request.method} ${request.url}` }, { status: 502 }),
}
