import type { SearchHit } from './search/search'
import { DurableObject } from 'cloudflare:workers'
import { createSearchTables } from './search/schema'
import { searchNotes } from './search/search'

export interface ProbeNote {
  id: string
  title: string
  body: string
  tags: string[]
}

export class VaultDurableObject extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    void ctx.blockConcurrencyWhile(async () => {
      createSearchTables(ctx.storage.sql)
    })
  }

  putNote(note: ProbeNote): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO notes (id, title, body, tags) VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET title = excluded.title, body = excluded.body, tags = excluded.tags`,
      note.id,
      note.title,
      note.body,
      note.tags.join(' '),
    )
  }

  deleteNote(id: string): void {
    this.ctx.storage.sql.exec('DELETE FROM notes WHERE id = ?', id)
  }

  search(query: string, limit?: number): SearchHit[] {
    return searchNotes(this.ctx.storage.sql, query, limit)
  }
}
