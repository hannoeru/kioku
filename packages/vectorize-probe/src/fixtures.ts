export const DIMENSIONS = 1024
export const METRIC = 'cosine'
export const VAULTS = ['personal', 'work'] as const
export const METADATA_INDEXES = ['type', 'status', 'path_prefix'] as const

export type Vault = (typeof VAULTS)[number]

const EMBEDDED_NOTE_TYPES = [
  'fact',
  'decision',
  'preference',
  'instruction',
  'event',
  'person',
  'project',
  'note',
] as const

export interface ProbeMetadata {
  note_id: string
  type: (typeof EMBEDDED_NOTE_TYPES)[number]
  status: 'active' | 'superseded'
  path_prefix: string
}

export interface ProbeVector {
  id: string
  namespace: Vault
  values: number[]
  metadata: ProbeMetadata
}

export const LONG_PATH = `projects/kioku/${'deeply-nested-folder/'.repeat(3)}`

const PATHS = [
  'projects/kioku/',
  'projects/kioku/spikes/',
  'projects/kioku-old/',
  'people/',
  LONG_PATH,
] as const

export const VECTORS_PER_VAULT = 15

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function seededUnitVector(seed: number, dimensions = DIMENSIONS): number[] {
  const next = mulberry32(seed)
  const raw = Array.from({ length: dimensions }, () => next() * 2 - 1)
  const norm = Math.hypot(...raw)
  return raw.map(value => value / norm)
}

export function probeVectors(): ProbeVector[] {
  return VAULTS.flatMap((namespace, vaultIndex) =>
    Array.from({ length: VECTORS_PER_VAULT }, (_, i): ProbeVector => {
      const slot = i + vaultIndex
      const id = `${namespace}-${String(i).padStart(2, '0')}`
      return {
        id,
        namespace,
        values: seededUnitVector(1000 * (vaultIndex + 1) + i),
        metadata: {
          note_id: `note-${id}`,
          type: EMBEDDED_NOTE_TYPES[slot % EMBEDDED_NOTE_TYPES.length]!,
          status: slot % 3 === 2
            ? 'superseded'
            : 'active',
          path_prefix: PATHS[slot % PATHS.length]!,
        },
      }
    }),
  )
}

export const QUERY_VECTOR_SEED = 42

export function toNdjson(vectors: ProbeVector[]): string {
  return vectors.map(vector => JSON.stringify(vector)).join('\n')
}
