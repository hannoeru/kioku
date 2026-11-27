import type { BackupsResponse, CreateSnapshotResponse, GithubBackupResponse, SnapshotsResponse } from './contract'
import type { V1 } from './routes'
import { Hono } from 'hono'
import { githubApp } from '../../backup/github'
import { runGithubBackup } from '../../backup/run'
import { listSnapshots, SNAPSHOT_PREFIX, snapshotKind, takeSnapshot } from '../../ops/snapshot'
import { vaultStub } from '../../vault/stub'
import { updateBackupsBody } from './contract'
import { ApiFailure } from './errors'
import { jsonBody } from './routes'

async function backups(env: Env): Promise<BackupsResponse> {
  const stub = vaultStub(env)
  const [settings, status, nextRun] = await Promise.all([
    stub.backupSettings(),
    stub.githubBackupStatus(),
    stub.nextNightlyRun(),
  ])
  return {
    settings,
    nightly: { next_run_at: nextRun },
    github: { ...status, set_up: githubApp(env) !== null },
  }
}

export function backupRoutes() {
  const app = new Hono<V1>()

  app.get('/snapshots', async c => c.json({ snapshots: await listSnapshots(c.env.MIRROR) } satisfies SnapshotsResponse))

  app.post('/snapshots', async c => c.json({ snapshot: await takeSnapshot(c.env) } satisfies CreateSnapshotResponse, 201))

  app.get('/snapshots/:name', async (c) => {
    const name = c.req.param('name')
    if (snapshotKind(name) === null)
      throw new ApiFailure('invalid_request', 'A snapshot name is <YYYY-MM-DD>.zip or <YYYY-MM-DD>T<HHMMSS>Z.zip.')
    const object = await c.env.MIRROR.get(`${SNAPSHOT_PREFIX}${name}`)
    if (!object)
      throw new ApiFailure('not_found', `Snapshot ${name} does not exist.`)
    return new Response(object.body, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Length': String(object.size),
        'Content-Disposition': `attachment; filename="kioku-snapshot-${name}"`,
      },
    })
  })

  app.get('/backups', async c => c.json(await backups(c.env) satisfies BackupsResponse))

  app.patch('/backups', async (c) => {
    await vaultStub(c.env).updateBackupSettings(await jsonBody(c, updateBackupsBody))
    return c.json(await backups(c.env) satisfies BackupsResponse)
  })

  app.post('/backups/github', async (c) => {
    const outcome = await runGithubBackup(c.env)
    switch (outcome.status) {
      case 'not_set_up':
        throw new ApiFailure('conflict', 'Backup to GitHub is not set up: the Worker has no GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY secrets.')
      case 'no_target':
        throw new ApiFailure('conflict', 'Choose a repository and a branch for the GitHub backup first.')
      case 'running':
        throw new ApiFailure('conflict', `A GitHub backup is already running (since ${outcome.running_since}).`)
      case 'finished':
        return c.json({ run: outcome.run } satisfies GithubBackupResponse)
    }
  })

  return app
}
