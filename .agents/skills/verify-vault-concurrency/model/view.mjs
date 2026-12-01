export const title = 'Vault requests that interleave at each await'

function where(note) {
  if (!note.live)
    return 'deleted'
  return `${note.status} at ${note.path}, version ${note.version}, text ${note.content}`
}

export function state(v) {
  const parts = [
    v.coll
      ? 'Collection plans exists'
      : 'No collection plans',
    `agent note ${where(v.notes.agentNote)}`,
  ]
  if (v.notes.writtenNote.live)
    parts.push(`new agent note ${where(v.notes.writtenNote)}`)
  if (v.notes.syncedNote.live)
    parts.push(`collection note ${where(v.notes.syncedNote)}`)
  if (v.notes.fileNote.live)
    parts.push(`new collection note ${where(v.notes.fileNote)}`)
  parts.push(v.tomb.length === 0
    ? 'no tombstones'
    : `tombstones for ${v.tomb.join(', ')}`)
  return parts.join('; ')
}

const steps = {
  WriteChecksPath: 'an agent write to plans/x checks the folder, then waits for the hash',
  WriteCommits: 'the agent write commits',
  EditStarts: 'an edit or restore checks the note, then waits for the hash',
  EditCommits: 'the edit or restore commits',
  UploadStarts: 'a collection sync of x.md waits for the file hash',
  UploadReadsRow: 'the sync reads the file row, then waits for the content hash',
  UploadApplies: 'the sync checks the path and the tombstones, then waits for the commit hash',
  UploadCommits: 'the sync commits the file',
  PutCollection: 'the owner creates the collection plans',
  DeleteStarts: 'a hard delete hashes the versions of the note',
  DeleteCommits: 'the hard delete commits and writes tombstones',
  Archive: 'an agent archives a note',
  Finished: null,
}

export function step(action) {
  return steps[action] ?? action
}
