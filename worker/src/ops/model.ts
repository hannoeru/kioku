import type { DriftReport } from '../api/v1/contract'
import { z } from 'zod'

export const snapshotTables = [
  'note_versions',
  'audit',
  'tombstones',
  'links',
  'observations',
] as const
export type SnapshotTable = typeof snapshotTables[number]
export const snapshotTableSchema = z.enum(snapshotTables)

export interface RowPage {
  data: Uint8Array
  rows: number
  next: number | null
}

export interface SnapshotRecord {
  at: string
  key: string
  bytes: number
}

export const snapshotRecordSchema = z.strictObject({
  at: z.iso.datetime(),
  key: z.string().startsWith('snapshots/'),
  bytes: z.int().nonnegative(),
})

export interface ReconcileChunk {
  vector_id: string | null
  embedded_version: number | null
}

export interface ReconcileNote {
  id: string
  path: string
  version: number
  wants_vectors: boolean
  chunks: ReconcileChunk[]
}

export interface ReconcilePage {
  notes: ReconcileNote[]
  next: string | null
}

const noteIds = z.array(z.ulid()).max(100_000)

export const repairInputSchema = z.strictObject({
  vectors: noteIds,
  mirrors: noteIds,
})
export type RepairInput = z.infer<typeof repairInputSchema>

export const driftReportSchema = z.strictObject({
  checked_at: z.iso.datetime().nullable(),
  notes: z.int().nonnegative(),
  missing_vectors: z.array(z.string()),
  orphan_vectors: z.array(z.string()),
  stale_mirrors: z.array(z.string()),
  orphan_mirrors: z.array(z.string()),
  repaired: z.int().nonnegative(),
}) satisfies z.ZodType<DriftReport>

export const neverChecked: DriftReport = {
  checked_at: null,
  notes: 0,
  missing_vectors: [],
  orphan_vectors: [],
  stale_mirrors: [],
  orphan_mirrors: [],
  repaired: 0,
}
