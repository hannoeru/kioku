import type { WorkerEntrypoint } from 'cloudflare:workers'

export interface FakePush {
  branch?: string
  // path -> new content, or null to remove the file
  files?: Record<string, string | Uint8Array | null>
  message?: string
  parent?: string
}

export declare class FakeGitHub extends WorkerEntrypoint {
  reset(): Promise<void>
  setNow(ms: number | null): Promise<void>
  stats(): Promise<{ tokensIssued: number, requests: string[] }>
  createRepository(owner: string, name: string, options?: { branch?: string, files?: Record<string, string>, empty?: boolean }): Promise<string | null>
  push(owner: string, name: string, push?: FakePush): Promise<string>
  setInstalled(owner: string, name: string, installed: boolean): Promise<void>
  head(owner: string, name: string, branch?: string): Promise<string | null>
  files(owner: string, name: string, ref?: string): Promise<Record<string, string>>
}

declare const fake: { fetch: (request: Request) => Promise<Response> }
export default fake
