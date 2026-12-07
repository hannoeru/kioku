#!/usr/bin/env node
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const WORKERS_BUILDS_APP = 'cloudflare-workers-and-pages'

export class TransientError extends Error {}

export function isRateLimited(response) {
  if (response.status !== 403)
    return false
  const header = name => response.headers.get(name)
  return header('x-ratelimit-remaining') === '0' || header('retry-after') !== null
}

function isTransientStatus(response) {
  return response.status === 429 || response.status >= 500 || isRateLimited(response)
}

export async function fetchWorkersBuildsCheck({ fetch, repository, sha, token }) {
  let response
  try {
    response = await fetch(`https://api.github.com/repos/${repository}/commits/${sha}/check-runs?per_page=100`, {
      headers: {
        'Accept': 'application/vnd.github+json',
        'Authorization': `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(30_000),
    })
  }
  catch (error) {
    throw new TransientError(`request failed: ${error.message}`)
  }
  if (isTransientStatus(response))
    throw new TransientError(`GitHub answered ${response.status}`)
  if (!response.ok)
    throw new Error(`GitHub answered ${response.status}: ${await response.text()}`)
  const { check_runs: runs } = await response.json()
  return runs.find(run => run.app?.slug === WORKERS_BUILDS_APP) ?? null
}

export async function waitForWorkersBuild({ fetchCheck, sleep, log, now = Date.now, timeoutMs, intervalMs = 15_000 }) {
  const deadline = now() + timeoutMs
  while (true) {
    let check
    try {
      check = await fetchCheck()
    }
    catch (error) {
      if (!(error instanceof TransientError))
        throw error
      log(`Workers Builds check: ${error.message}, trying again`)
      check = undefined
    }
    if (check !== undefined) {
      const status = check?.status ?? 'missing'
      const conclusion = check?.conclusion ?? ''
      log(`Workers Builds check: ${status} ${conclusion}`.trimEnd())
      if (status === 'completed') {
        return {
          outcome: conclusion === 'success'
            ? 'success'
            : 'failure',
          conclusion,
        }
      }
    }
    if (now() + intervalMs >= deadline)
      return { outcome: 'timeout', conclusion: null }
    await sleep(intervalMs)
  }
}

async function main() {
  const { GITHUB_REPOSITORY, GITHUB_SHA, GH_TOKEN } = process.env
  const timeoutMinutes = Number(process.argv[2] ?? 20)
  const result = await waitForWorkersBuild({
    fetchCheck: () => fetchWorkersBuildsCheck({
      fetch,
      repository: GITHUB_REPOSITORY,
      sha: GITHUB_SHA,
      token: GH_TOKEN,
    }),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    log: line => console.log(line),
    timeoutMs: timeoutMinutes * 60_000,
  })
  if (result.outcome === 'failure') {
    console.log(`::error::The Workers Builds deploy of ${GITHUB_SHA} ended with ${result.conclusion}.`)
    process.exitCode = 1
  }
  else if (result.outcome === 'timeout') {
    console.log(`::error::The Workers Builds deploy of ${GITHUB_SHA} did not complete within ${timeoutMinutes} minutes.`)
    process.exitCode = 1
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  await main()
