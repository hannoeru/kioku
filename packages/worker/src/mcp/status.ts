import type { NoteStatus } from '../markdown/note'
import { remoteName, syncRemote } from '../sync/config'
import { registeredVaults } from '../vault/registry'
import { vaultStub } from '../vault/stub'

export interface VaultOverview {
  name: string
  description: string
  notes: Record<NoteStatus, number>
  waiting_for_vectors: number
  collections: { name: string, description: string, files: number }[]
  // The sync remote, "<owner>/<repo>@<branch>", while Git sync is on.
  sync: string | null
}

// One registry call and one call for each vault of the connection.
export async function vaultOverviews(env: Env, names: readonly string[]): Promise<VaultOverview[]> {
  const descriptions = new Map((await registeredVaults(env)).map(vault => [vault.name, vault.description]))
  return Promise.all(names.map(async (name) => {
    const remote = syncRemote(env, name)
    return {
      name,
      // A connection vault is always registered; test connections use vaults that the registry does not know.
      description: descriptions.get(name) ?? '',
      ...await vaultStub(env, name).status(),
      sync: remote && remoteName(remote),
    }
  }))
}
