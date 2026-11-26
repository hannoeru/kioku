import { DurableObject } from 'cloudflare:workers'

export interface VaultInfo {
  name: string
  description: string
  created_at: string
  default: boolean
}

export const FIRST_VAULT = 'personal'

interface VaultRow extends Record<string, SqlStorageValue> {
  name: string
  description: string
  created_at: string
  is_default: number
}

const COLUMNS = 'name, description, created_at, is_default'

function info(row: VaultRow): VaultInfo {
  return {
    name: row.name,
    description: row.description,
    created_at: row.created_at,
    default: row.is_default === 1,
  }
}

export class VaultRegistry extends DurableObject<Env> {
  private readonly sql: SqlStorage

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS vaults (
      name TEXT PRIMARY KEY,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0
    ) STRICT`)
    // A registry made before vault descriptions has no description column.
    if (!this.sql.exec<{ name: string }>('SELECT name FROM pragma_table_info(\'vaults\')').toArray().some(column => column.name === 'description'))
      this.sql.exec('ALTER TABLE vaults ADD COLUMN description TEXT NOT NULL DEFAULT \'\'')
    this.sql.exec(
      'INSERT INTO vaults (name, created_at, is_default) SELECT ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM vaults)',
      FIRST_VAULT,
      new Date().toISOString(),
    )
  }

  list(): VaultInfo[] {
    return this.sql.exec<VaultRow>(`SELECT ${COLUMNS} FROM vaults ORDER BY is_default DESC, name`).toArray().map(info)
  }

  create(name: string): VaultInfo | undefined {
    const row = this.sql.exec<VaultRow>(
      `INSERT INTO vaults (name, created_at) VALUES (?, ?) ON CONFLICT (name) DO NOTHING RETURNING ${COLUMNS}`,
      name,
      new Date().toISOString(),
    ).toArray()[0]
    return row && info(row)
  }

  describe(name: string, description: string): VaultInfo | undefined {
    const row = this.sql.exec<VaultRow>(
      `UPDATE vaults SET description = ? WHERE name = ? RETURNING ${COLUMNS}`,
      description,
      name,
    ).toArray()[0]
    return row && info(row)
  }

  setDefault(name: string): boolean {
    return this.ctx.storage.transactionSync(() => {
      if (this.sql.exec('SELECT 1 FROM vaults WHERE name = ?', name).toArray().length === 0)
        return false
      this.sql.exec('UPDATE vaults SET is_default = (name = ?)', name)
      return true
    })
  }
}

export function vaultRegistry(env: Env): DurableObjectStub<VaultRegistry> {
  return env.VAULT_REGISTRY.getByName('registry', { locationHint: 'apac' })
}

export async function registeredVaults(env: Env): Promise<VaultInfo[]> {
  return vaultRegistry(env).list()
}

export function vaultNames(vaults: readonly VaultInfo[]): string[] {
  return vaults.map(vault => vault.name)
}
