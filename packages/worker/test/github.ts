import type { FakeGitHub } from './fakes/github.mjs'
import { env } from 'cloudflare:workers'

export function fakeGitHub(): Service<FakeGitHub> {
  return (env as unknown as { FAKE_GITHUB: Service<FakeGitHub> }).FAKE_GITHUB
}
