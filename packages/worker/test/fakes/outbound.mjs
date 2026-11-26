// The outbound fetch of the test Worker comes here (vitest.config.ts outboundService), so a test never reaches the network.
// Tests that need an outside answer, such as GitHub sign-in, stub fetch in the test.
export default {
  fetch: request => Response.json({ message: `tests make no outbound fetch: ${request.method} ${request.url}` }, { status: 502 }),
}
