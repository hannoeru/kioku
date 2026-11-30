import { sql } from 'drizzle-orm'
import { blob, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

export const notes = sqliteTable('notes', {
  seq: integer('seq').primaryKey(),
  id: text('id').notNull(),
  path: text('path').notNull(),
  title: text('title').notNull(),
  type: text('type').notNull(),
  status: text('status').notNull(),
  topicKey: text('topic_key'),
  body: text('body').notNull(),
  frontmatterJson: text('frontmatter_json').notNull().default('{}'),
  tagsJson: text('tags_json').notNull().default('[]'),
  tags: text('tags').generatedAlwaysAs(
    sql`replace(replace(replace(replace(tags_json, '","', ' '), '["', ''), '"]', ''), '[]', '')`,
    { mode: 'virtual' },
  ),
  version: integer('version').notNull(),
  supersedes: text('supersedes'),
  supersededBy: text('superseded_by'),
  sourceJson: text('source_json').notNull().default('{}'),
  contentHash: text('content_hash').notNull(),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  titleKey: text('title_key').notNull().default(''),
  searchVersion: integer('search_version').notNull().default(0),
  lang: text('lang'),
}, table => [
  uniqueIndex('notes_id').on(table.id),
  uniqueIndex('notes_path').on(table.path),
  index('notes_topic_key').on(table.topicKey),
  index('notes_updated').on(table.updatedAt, table.id),
  index('notes_created').on(table.createdAt, table.id),
  index('notes_search_version').on(table.searchVersion),
])

export const noteVersions = sqliteTable('note_versions', {
  noteId: text('note_id').notNull(),
  version: integer('version').notNull(),
  body: text('body').notNull(),
  frontmatterJson: text('frontmatter_json').notNull(),
  actor: text('actor').notNull(),
  createdAt: text('created_at').notNull(),
}, table => [
  primaryKey({
    columns: [table.noteId, table.version],
  }),
])

export const observations = sqliteTable('observations', {
  seq: integer('seq').primaryKey(),
  noteId: text('note_id').notNull(),
  category: text('category').notNull(),
  text: text('text').notNull(),
  tagsJson: text('tags_json').notNull().default('[]'),
}, table => [
  index('observations_note').on(table.noteId),
])

export const links = sqliteTable('links', {
  seq: integer('seq').primaryKey(),
  fromId: text('from_id').notNull(),
  toId: text('to_id'),
  toTitle: text('to_title').notNull(),
  rel: text('rel').notNull(),
  context: text('context'),
}, table => [
  index('links_from').on(table.fromId),
  index('links_to').on(table.toId),
])

export const chunks = sqliteTable('chunks', {
  noteId: text('note_id').notNull(),
  idx: integer('idx').notNull(),
  text: text('text').notNull(),
  hash: text('hash').notNull(),
  vector: blob('vector', { mode: 'buffer' }),
  embeddedVersion: integer('embedded_version'),
}, table => [
  primaryKey({
    columns: [table.noteId, table.idx],
  }),
])

export const audit = sqliteTable('audit', {
  id: integer('id').primaryKey(),
  at: text('at').notNull(),
  actorClient: text('actor_client').notNull(),
  actorName: text('actor_name'),
  tokenId: text('token_id'),
  op: text('op').notNull(),
  noteId: text('note_id'),
  summary: text('summary').notNull(),
}, table => [
  index('audit_note').on(table.noteId),
])

export const tombstones = sqliteTable('tombstones', {
  contentHash: text('content_hash').primaryKey(),
  deletedAt: text('deleted_at').notNull(),
  reason: text('reason').notNull(),
})

export const collections = sqliteTable('collections', {
  name: text('name').primaryKey(),
  description: text('description').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const collectionFiles = sqliteTable('collection_files', {
  collection: text('collection').notNull(),
  path: text('path').notNull(),
  sha256: text('sha256').notNull(),
  noteId: text('note_id').notNull(),
}, table => [
  primaryKey({
    columns: [table.collection, table.path],
  }),
  index('collection_files_note').on(table.noteId),
])

export const settings = sqliteTable('settings', {
  id: integer('id').primaryKey(),
  snapshotRetentionDays: integer('snapshot_retention_days'),
  githubRepository: text('github_repository'),
  githubBranch: text('github_branch'),
  backupTime: text('backup_time'),
  timeZone: text('time_zone'),
})
