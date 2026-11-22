import { describe, expect, it } from 'vitest'
import { syncConfig } from '../src/sync/config'

const secrets = {
  GITHUB_SYNC_APP_ID: '4242',
  GITHUB_SYNC_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n',
  GITHUB_SYNC_WEBHOOK_SECRET: 'a-webhook-secret-of-32-characters',
}

describe('syncConfig', () => {
  it('gives one remote for each vault in GITHUB_SYNC_REPOS', () => {
    const config = syncConfig({
      ...secrets,
      GITHUB_SYNC_REPOS: JSON.stringify({ personal: 'octocat/notes@main', work: 'octocat/work@main' }),
    })
    expect(config?.remotes).toEqual([
      {
        vault: 'personal',
        owner: 'octocat',
        repo: 'notes',
        branch: 'main',
      },
      {
        vault: 'work',
        owner: 'octocat',
        repo: 'work',
        branch: 'main',
      },
    ])
  })

  it('turns sync off when two vaults share one repository, also on another branch or in another case', () => {
    for (const work of ['octocat/notes@main', 'octocat/notes@work', 'Octocat/Notes@main']) {
      expect(syncConfig({
        ...secrets,
        GITHUB_SYNC_REPOS: JSON.stringify({ personal: 'octocat/notes@main', work }),
      })).toBeNull()
    }
  })
})
