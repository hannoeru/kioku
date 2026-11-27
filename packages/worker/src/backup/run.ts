import type { GithubBackupRun, GithubTarget } from '../vault/settings'
import type { Commit, Repository, TreeChange } from './github'
import { EXPORT_FORMAT, exportFiles } from '../api/export'
import { MIRROR_PREFIX } from '../indexer/mirror'
import { vaultStub } from '../vault/stub'
import { branchHead, commitTree, createCommit, createFirstFile, createTree, gitBlobSha, githubApp, installationToken, parseRepository, readTree, updateRef } from './github'

// Kioku owns only these two places in the backup repository. Other files stay as they are.
export const NOTES_FOLDER = MIRROR_PREFIX.slice(0, -1)
export const MANIFEST_PATH = 'kioku-manifest.json'
// The new files go to GitHub in trees of at most this much text, so a run makes a few requests, not one for each note.
export const TREE_BATCH_BYTES = 2 * 1024 * 1024

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export type GithubBackupOutcome
  = | { status: 'not_set_up' }
    | { status: 'no_target' }
    | { status: 'running', running_since: string }
    | { status: 'finished', run: GithubBackupRun }

interface Pushed {
  commit: Commit | null
  changed: number
}

function manifestText(notes: { id: string, path: string, version: number, status: string }[]): string {
  return `${JSON.stringify({ format: EXPORT_FORMAT, notes }, null, 2)}\n`
}

async function remoteFiles(token: string, repo: Repository, tree: string): Promise<Map<string, string>> {
  const root = await readTree(token, repo, tree, false)
  const files = new Map<string, string>()
  const manifest = root.find(entry => entry.path === MANIFEST_PATH && entry.type === 'blob')
  if (manifest)
    files.set(MANIFEST_PATH, manifest.sha)
  const notes = root.find(entry => entry.path === NOTES_FOLDER && entry.type === 'tree')
  if (notes) {
    for (const entry of await readTree(token, repo, notes.sha, true)) {
      if (entry.type === 'blob')
        files.set(`${NOTES_FOLDER}/${entry.path}`, entry.sha)
    }
  }
  return files
}

// One commit on top of `parent` with the files that differ from the vault, or no commit when none differ.
async function commitChanges(env: Env, token: string, repo: Repository, parent: string): Promise<{ tree: string, changed: number } | null> {
  const base = await commitTree(token, repo, parent)
  const remote = await remoteFiles(token, repo, base)
  let tree = base
  let changed = 0
  let batch: TreeChange[] = []
  let batchBytes = 0
  const flush = async () => {
    if (batch.length === 0)
      return
    tree = await createTree(token, repo, tree, batch)
    changed += batch.length
    batch = []
    batchBytes = 0
  }
  const add = async (path: string, data: Uint8Array) => {
    const sha = await gitBlobSha(data)
    const known = remote.get(path)
    remote.delete(path)
    if (known === sha)
      return
    batch.push({
      path,
      content: decoder.decode(data),
    })
    batchBytes += data.byteLength
    if (batchBytes >= TREE_BATCH_BYTES)
      await flush()
  }

  const notes: { id: string, path: string, version: number, status: string }[] = []
  for await (const file of exportFiles(env)) {
    await add(file.name, file.data)
    notes.push({
      id: file.id,
      path: file.path,
      version: file.version,
      status: file.status,
    })
  }
  await add(MANIFEST_PATH, encoder.encode(manifestText(notes)))
  for (const path of remote.keys())
    batch.push({ path, sha: null })
  await flush()
  return changed === 0
    ? null
    : { tree, changed }
}

async function pushOnce(env: Env, token: string, target: GithubTarget): Promise<Pushed | 'moved'> {
  const repo = parseRepository(target.repository)
  const head = await branchHead(token, repo, target.branch)
  if (head.status === 'missing')
    throw new Error(`The branch ${target.branch} does not exist in ${target.repository}. Create it, or choose another branch.`)
  let first: Commit | null = null
  let parent: string
  if (head.status === 'empty') {
    first = await createFirstFile(token, repo, {
      branch: target.branch,
      path: MANIFEST_PATH,
      content: manifestText([]),
      message: 'Start the Kioku backup',
    })
    parent = first.sha
  }
  else {
    parent = head.sha
  }
  const changes = await commitChanges(env, token, repo, parent)
  if (!changes) {
    return first
      ? { commit: first, changed: 1 }
      : { commit: null, changed: 0 }
  }
  const commit = await createCommit(token, repo, {
    message: `Back up Kioku: ${changes.changed} changed ${changes.changed === 1
      ? 'file'
      : 'files'}`,
    tree: changes.tree,
    parent,
  })
  if (await updateRef(token, repo, target.branch, commit.sha) === 'not_fast_forward')
    return 'moved'
  return { commit, changed: changes.changed }
}

// When someone else moves the branch between the read and the ref update, the run starts once more on the new head.
async function push(env: Env, token: string, target: GithubTarget): Promise<Pushed> {
  for (let attempt = 1; ; attempt++) {
    const pushed = await pushOnce(env, token, target)
    if (pushed !== 'moved')
      return pushed
    if (attempt === 2)
      throw new Error(`Someone else pushed to ${target.branch} during the backup, two times. The next run tries again.`)
  }
}

// Commits the export layout of the vault to the repository and branch in the settings. One run at a time: a second run
// while one holds the lock does nothing and says so.
export async function runGithubBackup(env: Env): Promise<GithubBackupOutcome> {
  const app = githubApp(env)
  if (!app)
    return { status: 'not_set_up' }
  const stub = vaultStub(env)
  const start = await stub.startGithubBackup()
  if (start.status !== 'started')
    return start
  let run: GithubBackupRun
  try {
    const token = await installationToken(app, parseRepository(start.target.repository))
    const pushed = await push(env, token, start.target)
    run = {
      finished_at: new Date().toISOString(),
      result: pushed.commit
        ? 'committed'
        : 'unchanged',
      commit_url: pushed.commit?.html_url ?? null,
      changed_files: pushed.changed,
      error: null,
    }
  }
  catch (error) {
    const message = error instanceof Error
      ? error.message
      : String(error)
    console.error('github backup failed', { repository: start.target.repository, message })
    run = {
      finished_at: new Date().toISOString(),
      result: 'failed',
      commit_url: null,
      changed_files: 0,
      error: message,
    }
  }
  await stub.finishGithubBackup(start.lease, run)
  return { status: 'finished', run }
}
