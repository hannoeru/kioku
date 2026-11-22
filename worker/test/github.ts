import type { FakeGitHub } from './fakes/github.mjs'
import { env } from 'cloudflare:workers'

// The fake GitHub API behind the test Worker's outbound fetch (vitest.config.ts).
export function fakeGitHub(): Service<FakeGitHub> {
  return (env as unknown as { FAKE_GITHUB: Service<FakeGitHub> }).FAKE_GITHUB
}
