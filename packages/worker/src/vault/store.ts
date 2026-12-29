import type { DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite'
import type { Derived } from '../markdown/derived'
import type { JsonValue } from '../markdown/note'
import type { Actor, IndexJob, Note, NoteStatus, NoteType } from './model'
import type * as schema from './schema'
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm'
import { monotonicFactory } from 'ulid'
import { indexStaleNotes } from '../search/fts'
import { searchKey } from '../search/key'
import { searchNotes, searchPlan } from '../search/search'
import { nearestNotes } from '../semantic/vectors'
import { audit, chunks, links, notes, noteVersions, observations, tombstones } from './schema'
import { slugify, titleSimilarity } from './text'

type Db = DrizzleSqliteDODatabase<typeof schema>
type NoteRow = typeof notes.$inferSelect

export const duplicateReasons = [
  'topic_key',
  'title',
  'similar_title',
  'similar_meaning',
  'nearby_meaning',
] as const
export type DuplicateReason = typeof duplicateReasons[number]

export function blocksWrite(duplicate: Duplicate): boolean {
  return duplicate.reason !== 'nearby_meaning'
}

export interface Duplicate {
  id: string
  title: string
  path: string
  type: NoteType
  status: NoteStatus
  updated_at: string
  score: number
  reason: DuplicateReason
}

export interface NewNote {
  title: string
  body: string
  type: NoteType
  tags: string[]
  path?: string
  topic_key?: string
  pinned: boolean
  source: Record<string, JsonValue>
  extra_frontmatter: Record<string, JsonValue>
  contentHash: string
}

export interface NoteChange {
  title?: string
  body?: string
  type?: NoteType
  tags?: string[]
  path?: string
  topic_key?: string | null
  pinned?: boolean
  status?: NoteStatus
  supersedes?: string | null
  superseded_by?: string | null
  extra_frontmatter?: Record<string, JsonValue>
  contentHash?: string
}

export type RejectedOp = 'write' | 'edit' | 'restore' | 'import' | 'collection' | 'archive' | 'delete' | 'unarchive'

export interface Committed {
  note: Note
  job: IndexJob
}

const SIMILAR_TITLE_MIN = 0.6
const SIMILAR_TITLE_HITS = 5
export const SIMILAR_MEANING_MIN = 0.75
export const SIMILAR_MEANING_HINT_MIN = 0.7
export const SIMILAR_MEANING_HITS = 10
const ACTIVE_NOTES = { where: `notes.status = 'active'`, params: [] }

function toNote(row: NoteRow): Note {
  return {
    id: row.id,
    path: row.path,
    title: row.title,
    type: row.type as NoteType,
    status: row.status as NoteStatus,
    topic_key: row.topicKey,
    body: row.body,
    extra_frontmatter: JSON.parse(row.frontmatterJson) as Record<string, JsonValue>,
    tags: JSON.parse(row.tagsJson) as string[],
    version: row.version,
    supersedes: row.supersedes,
    superseded_by: row.supersededBy,
    source: JSON.parse(row.sourceJson) as JsonValue,
    content_hash: row.contentHash,
    pinned: row.pinned,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }
}

function snapshot(note: Note): string {
  const { body: _body, content_hash: _hash, id: _id, version: _version, created_at: _created, updated_at: _updated, ...frontmatter } = note
  return JSON.stringify(frontmatter)
}

export function changeSummary(change: NoteChange): string {
  const fields = Object.keys(change).filter(key => key !== 'contentHash')
  return fields.length > 0
    ? fields.join(',')
    : 'none'
}

export class VaultStore {
  private readonly newId = monotonicFactory()

  constructor(
    private readonly db: Db,
    private readonly sql: SqlStorage,
  ) {}

  byId(id: string): Note | undefined {
    const row = this.db.select().from(notes).where(eq(notes.id, id)).get()
    return row && toNote(row)
  }

  byPath(path: string): Note | undefined {
    const row = this.db.select().from(notes).where(eq(notes.path, path)).get()
    return row && toNote(row)
  }

  after(id: string | null, limit: number): Note[] {
    return this.db.select().from(notes).where(id === null
      ? undefined
      : gt(notes.id, id)).orderBy(asc(notes.id)).limit(limit).all().map(toNote)
  }

  version(id: string, version: number): Note | undefined {
    const current = this.byId(id)
    const row = this.db.select().from(noteVersions).where(and(eq(noteVersions.noteId, id), eq(noteVersions.version, version))).get()
    if (!current || !row)
      return undefined
    const frontmatter = JSON.parse(row.frontmatterJson) as Omit<Note, 'body' | 'content_hash' | 'id' | 'version' | 'created_at' | 'updated_at'>
    return {
      ...current,
      ...frontmatter,
      body: row.body,
      version: row.version,
      updated_at: row.createdAt,
    }
  }

  versionTexts(id: string): { title: string, body: string }[] {
    return this.db.select({
      title: sql<string>`json_extract(${noteVersions.frontmatterJson}, '$.title')`,
      body: noteVersions.body,
    }).from(noteVersions).where(eq(noteVersions.noteId, id)).all()
  }

  tombstone(contentHash: string): { deleted_at: string, reason: string } | undefined {
    const row = this.db.select().from(tombstones).where(eq(tombstones.contentHash, contentHash)).get()
    return row && { deleted_at: row.deletedAt, reason: row.reason }
  }

  private refuseTombstoned(contentHash: string, noteId: string): void {
    const tombstone = this.tombstone(contentHash)
    if (tombstone)
      throw new Error(`note ${noteId}: the owner deleted this content on ${tombstone.deleted_at}. Check VaultStore.tombstone before the commit and return a tombstoned result.`)
  }

  activeByTopic(topicKey: string): Note[] {
    return this.db.select().from(notes).where(and(eq(notes.topicKey, topicKey), eq(notes.status, 'active'))).orderBy(sql`${notes.updatedAt} DESC`, sql`${notes.id} DESC`).all().map(toNote)
  }

  hasActiveVectors(): boolean {
    return this.sql.exec<{ found: number }>(
      `SELECT EXISTS (SELECT 1 FROM chunks JOIN notes ON notes.id = chunks.note_id WHERE chunks.vector IS NOT NULL AND ${ACTIVE_NOTES.where}) AS found`,
    ).one().found === 1
  }

  duplicates(title: string, topicKey: string | undefined, vector: Float32Array | undefined, exclude: Set<string>): Duplicate[] {
    const found = new Map<string, Duplicate>()
    const add = (note: Note, score: number, reason: DuplicateReason) => {
      if (exclude.has(note.id) || (found.get(note.id)?.score ?? -1) >= score)
        return
      found.set(note.id, {
        id: note.id,
        title: note.title,
        path: note.path,
        type: note.type,
        status: note.status,
        updated_at: note.updated_at,
        score,
        reason,
      })
    }
    if (topicKey) {
      for (const note of this.activeByTopic(topicKey))
        add(note, 1, 'topic_key')
    }
    this.db.select().from(notes).where(and(eq(notes.titleKey, searchKey(title)), eq(notes.status, 'active'))).all().forEach(row => add(toNote(row), 1, 'title'))
    const hits = searchNotes(this.sql, searchPlan({ query: title }), {
      titleOnly: true,
      limit: SIMILAR_TITLE_HITS,
      filter: ACTIVE_NOTES,
    })
    for (const hit of hits) {
      const score = Math.round(titleSimilarity(title, hit.title) * 100) / 100
      const note = score >= SIMILAR_TITLE_MIN
        ? this.byId(hit.id)
        : undefined
      if (note)
        add(note, score, 'similar_title')
    }
    const similar = vector
      ? nearestNotes(this.sql, [vector], ACTIVE_NOTES, SIMILAR_MEANING_HITS)[0]!
      : []
    for (const { id, score } of similar) {
      const note = score >= SIMILAR_MEANING_HINT_MIN
        ? this.byId(id)
        : undefined
      if (!note)
        continue
      if (score >= SIMILAR_MEANING_MIN)
        add(note, Math.round(score * 100) / 100, 'similar_meaning')
      else if (!found.has(note.id))
        add(note, Math.round(score * 100) / 100, 'nearby_meaning')
    }
    return [
      ...found.values(),
    ].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
  }

  private freePath(wanted: string, id: string): string {
    for (const candidate of [
      wanted,
      `${wanted}-${id.slice(-4).toLowerCase()}`,
      `${wanted}-${id.slice(-8).toLowerCase()}`,
      `${wanted}-${id.toLowerCase()}`,
    ]) {
      if (!this.byPath(candidate))
        return candidate
    }
    throw new Error(`no free path for ${wanted}`)
  }

  private insertVersion(note: Note, actor: Actor): void {
    this.db.insert(noteVersions).values({
      noteId: note.id,
      version: note.version,
      body: note.body,
      frontmatterJson: snapshot(note),
      actor: JSON.stringify(actor),
      createdAt: note.updated_at,
    }).run()
  }

  private record(note: Note, actor: Actor, op: string, summary: string): void {
    this.insertVersion(note, actor)
    this.audit(actor, op, note.id, summary, note.updated_at)
  }

  rejection(actor: Actor, op: RejectedOp, noteId: string | null, rules: string[]): void {
    this.audit(actor, `${op}_rejected`, noteId, `secret scan: ${rules.join(',')}`, new Date().toISOString())
  }

  breakGlassSignIn(actor: Actor): void {
    this.audit(actor, 'break_glass_sign_in', null, `dashboard session for GitHub ID ${actor.githubId} from /recover`, new Date().toISOString())
  }

  private audit(actor: Actor, op: string, noteId: string | null, summary: string, at: string): void {
    this.db.insert(audit).values({
      at,
      actorClient: actor.clientId,
      actorName: actor.clientName,
      tokenId: actor.tokenId ?? null,
      op,
      noteId,
      summary,
    }).run()
  }

  job(note: Note, previousPath?: string): IndexJob {
    return {
      noteId: note.id,
      version: note.version,
      op: 'upsert',
      ...(previousPath !== undefined && { previousPath }),
    }
  }

  create(input: NewNote, actor: Actor, supersede: Note[], op: 'create' | 'collection' = 'create', summaryPrefix = ''): Committed[] {
    const id = this.newId()
    this.refuseTombstoned(input.contentHash, id)
    const now = new Date().toISOString()
    const topicKey = input.topic_key ?? supersede[0]?.topic_key ?? null
    const row = this.db.insert(notes).values({
      id,
      path: this.freePath(input.path ?? `${input.type}/${slugify(input.title)}`, id),
      title: input.title,
      type: input.type,
      status: 'active',
      topicKey,
      body: input.body,
      frontmatterJson: JSON.stringify(input.extra_frontmatter),
      tagsJson: JSON.stringify(input.tags),
      version: 1,
      supersedes: supersede[0]?.id ?? null,
      sourceJson: JSON.stringify(input.source),
      contentHash: input.contentHash,
      pinned: input.pinned,
      createdAt: now,
      updatedAt: now,
    }).returning().get()
    indexStaleNotes(this.sql)
    const note = toNote(row)
    const summary = supersede.length > 0
      ? `${op} v1 type=${note.type}, supersedes ${supersede.map(old => old.id).join(',')}`
      : `${op} v1 type=${note.type}`
    this.record(note, actor, op, `${summaryPrefix}${summary}`)
    const committed: Committed[] = [
      {
        note,
        job: this.job(note),
      },
    ]
    for (const old of supersede)
      committed.push(this.update(old, { status: 'superseded', superseded_by: id }, actor, 'supersede', `superseded by ${id}`))
    return committed
  }

  insertImported(note: Note, actor: Actor): Committed {
    this.refuseTombstoned(note.content_hash, note.id)
    const row = this.db.insert(notes).values({
      id: note.id,
      path: note.path,
      title: note.title,
      type: note.type,
      status: note.status,
      topicKey: note.topic_key,
      body: note.body,
      frontmatterJson: JSON.stringify(note.extra_frontmatter),
      tagsJson: JSON.stringify(note.tags),
      version: note.version,
      supersedes: note.supersedes,
      supersededBy: note.superseded_by,
      sourceJson: JSON.stringify(note.source),
      contentHash: note.content_hash,
      pinned: note.pinned,
      createdAt: note.created_at,
      updatedAt: note.updated_at,
    }).returning().get()
    indexStaleNotes(this.sql)
    const imported = toNote(row)
    this.insertVersion(imported, actor)
    this.audit(actor, 'import', imported.id, `import v${imported.version}`, new Date().toISOString())
    return {
      note: imported,
      job: this.job(imported),
    }
  }

  update(note: Note, change: NoteChange, actor: Actor, op: string, summary: string): Committed {
    if (change.path !== undefined && change.path !== note.path) {
      const holder = this.byPath(change.path)
      if (holder)
        throw new Error(`path ${change.path} is in use by note ${holder.id}`)
    }
    if (change.contentHash !== undefined && change.contentHash !== note.content_hash)
      this.refuseTombstoned(change.contentHash, note.id)
    const now = new Date().toISOString()
    const row = this.db.update(notes).set({
      ...(change.title !== undefined && { title: change.title }),
      ...(change.body !== undefined && { body: change.body }),
      ...(change.type !== undefined && { type: change.type }),
      ...(change.tags !== undefined && {
        tagsJson: JSON.stringify(change.tags),
      }),
      ...(change.path !== undefined && { path: change.path }),
      ...(change.topic_key !== undefined && { topicKey: change.topic_key }),
      ...(change.pinned !== undefined && { pinned: change.pinned }),
      ...(change.status !== undefined && { status: change.status }),
      ...(change.supersedes !== undefined && { supersedes: change.supersedes }),
      ...(change.superseded_by !== undefined && { supersededBy: change.superseded_by }),
      ...(change.extra_frontmatter !== undefined && {
        frontmatterJson: JSON.stringify(change.extra_frontmatter),
      }),
      ...(change.contentHash !== undefined && { contentHash: change.contentHash }),
      version: note.version + 1,
      updatedAt: now,
    }).where(eq(notes.id, note.id)).returning().get()!
    indexStaleNotes(this.sql)
    const updated = toNote(row)
    this.record(updated, actor, op, `${op} v${updated.version}: ${summary}`)
    return {
      note: updated,
      job: this.job(updated, updated.path !== note.path
        ? note.path
        : undefined),
    }
  }

  /** A tombstone for each version's content, so no old version can come back. A note that the deleted note superseded is active again (or stays archived) as a new version; a note that superseded the deleted note loses the dangling link. https://github.com/hannoeru/kioku/blob/main/docs/tools.md */
  hardDelete(note: Note, actor: Actor, reason: string, versionHashes: string[]): { job: IndexJob, undone: Committed[] } {
    const now = new Date().toISOString()
    const paths = this.db.selectDistinct({ path: sql<string>`json_extract(${noteVersions.frontmatterJson}, '$.path')` }).from(noteVersions).where(eq(noteVersions.noteId, note.id)).all().map(row => row.path).sort()
    this.db.delete(notes).where(eq(notes.id, note.id)).run()
    this.db.delete(noteVersions).where(eq(noteVersions.noteId, note.id)).run()
    this.db.delete(observations).where(eq(observations.noteId, note.id)).run()
    this.db.delete(links).where(eq(links.fromId, note.id)).run()
    this.db.update(links).set({ toId: null }).where(eq(links.toId, note.id)).run()
    this.db.delete(chunks).where(eq(chunks.noteId, note.id)).run()
    for (const contentHash of new Set([note.content_hash, ...versionHashes])) {
      this.db.insert(tombstones).values({ contentHash, deletedAt: now, reason }).onConflictDoUpdate({
        target: tombstones.contentHash,
        set: { deletedAt: now, reason },
      }).run()
    }
    this.audit(actor, 'delete', note.id, `delete v${note.version}: hard delete, tombstone written`, now)
    const undo = (other: Note, change: NoteChange) =>
      this.update(other, change, actor, 'supersede_undone', `note ${note.id} was deleted; changed ${changeSummary(change)}`)
    const successor = note.superseded_by
    const undone = [
      ...this.db.select().from(notes).where(eq(notes.supersededBy, note.id)).all().map(toNote).map(older => undo(older, successor
        ? { superseded_by: successor }
        : older.status === 'superseded'
          ? { superseded_by: null, status: 'active' }
          : { superseded_by: null })),
      ...this.db.select().from(notes).where(eq(notes.supersedes, note.id)).all().map(toNote).map(newer => undo(newer, { supersedes: note.supersedes })),
    ]
    return {
      job: {
        noteId: note.id,
        version: note.version + 1,
        op: 'delete',
        paths,
      },
      undone,
    }
  }

  private resolveTarget(target: string): string | null {
    const byPath = this.db.select({ id: notes.id }).from(notes).where(eq(notes.path, target)).get()
    if (byPath)
      return byPath.id
    const byTitle = this.db.select({ id: notes.id }).from(notes).where(sql`${notes.title} = ${target} COLLATE NOCASE`).orderBy(sql`${notes.status} = 'active' DESC`, sql`${notes.updatedAt} DESC`).get()
    return byTitle?.id ?? null
  }

  replaceDerived(note: Note, derived: Derived): void {
    this.db.delete(observations).where(eq(observations.noteId, note.id)).run()
    this.db.delete(links).where(eq(links.fromId, note.id)).run()
    for (const observation of derived.observations) {
      this.db.insert(observations).values({
        noteId: note.id,
        category: observation.category,
        text: observation.text,
        tagsJson: JSON.stringify(observation.tags),
      }).run()
    }
    for (const link of derived.links) {
      this.db.insert(links).values({
        fromId: note.id,
        toId: this.resolveTarget(link.to_title),
        toTitle: link.to_title,
        rel: link.rel,
        context: link.context,
      }).run()
    }
    this.db.update(links).set({ toId: note.id }).where(and(
      isNull(links.toId),
      sql`(${links.toTitle} = ${note.title} COLLATE NOCASE OR ${links.toTitle} = ${note.path})`,
    )).run()
  }
}
