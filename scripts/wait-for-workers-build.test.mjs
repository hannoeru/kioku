import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fetchWorkersBuildsCheck, TransientError, waitForWorkersBuild } from './wait-for-workers-build.mjs'

function clock() {
  let time = 0
  return {
    now: () => time,
    sleep: async (ms) => {
      time += ms
    },
  }
}

function sequence(answers) {
  const calls = []
  return {
    calls,
    fetchCheck: async () => {
      const answer = answers[Math.min(calls.length, answers.length - 1)]
      calls.push(answer)
      if (answer instanceof Error)
        throw answer
      return answer
    },
  }
}

const completed = conclusion => ({ status: 'completed', conclusion })
const queued = { status: 'queued', conclusion: null }

describe('waitForWorkersBuild', () => {
  it('succeeds when the check completes with success', async () => {
    const { now, sleep } = clock()
    const { fetchCheck } = sequence([
      queued,
      completed('success'),
    ])
    const result = await waitForWorkersBuild({
      fetchCheck,
      sleep,
      log: () => {},
      now,
      timeoutMs: 60_000,
    })
    assert.deepEqual(result, { outcome: 'success', conclusion: 'success' })
  })

  it('retries a transient API error and still succeeds', async () => {
    const { now, sleep } = clock()
    const logs = []
    const { calls, fetchCheck } = sequence([
      new TransientError('GitHub answered 502'),
      new TransientError('GitHub answered 503'),
      new TransientError('request failed: fetch failed'),
      completed('success'),
    ])
    const result = await waitForWorkersBuild({
      fetchCheck,
      sleep,
      log: line => logs.push(line),
      now,
      timeoutMs: 20 * 60_000,
    })
    assert.equal(result.outcome, 'success')
    assert.equal(calls.length, 4)
    assert.equal(logs.filter(line => line.includes('trying again')).length, 3)
  })

  it('keeps polling while the check is missing or in progress', async () => {
    const { now, sleep } = clock()
    const { calls, fetchCheck } = sequence([
      null,
      queued,
      { status: 'in_progress', conclusion: null },
      completed('success'),
    ])
    const result = await waitForWorkersBuild({
      fetchCheck,
      sleep,
      log: () => {},
      now,
      timeoutMs: 60 * 60_000,
    })
    assert.equal(result.outcome, 'success')
    assert.equal(calls.length, 4)
  })

  it('fails when the check completes with another conclusion', async () => {
    const { now, sleep } = clock()
    const { fetchCheck } = sequence([
      completed('failure'),
    ])
    const result = await waitForWorkersBuild({
      fetchCheck,
      sleep,
      log: () => {},
      now,
      timeoutMs: 60_000,
    })
    assert.deepEqual(result, { outcome: 'failure', conclusion: 'failure' })
  })

  it('times out when transient errors never stop, instead of failing on the first one', async () => {
    const { now, sleep } = clock()
    const { calls, fetchCheck } = sequence([
      new TransientError('GitHub answered 502'),
    ])
    const result = await waitForWorkersBuild({
      fetchCheck,
      sleep,
      log: () => {},
      now,
      timeoutMs: 20 * 60_000,
      intervalMs: 15_000,
    })
    assert.deepEqual(result, { outcome: 'timeout', conclusion: null })
    assert.equal(calls.length, 80)
  })

  it('rethrows an error that is not transient', async () => {
    const { now, sleep } = clock()
    const { fetchCheck } = sequence([
      new Error('GitHub answered 404: not found'),
    ])
    await assert.rejects(waitForWorkersBuild({
      fetchCheck,
      sleep,
      log: () => {},
      now,
      timeoutMs: 60_000,
    }), /404/)
  })
})

describe('fetchWorkersBuildsCheck', () => {
  const call = options => fetchWorkersBuildsCheck({
    repository: 'o/r',
    sha: 'abc',
    token: 't',
    ...options,
  })
  const response = (status, body, headers = {}) => ({
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(headers),
    json: async () => body,
    text: async () => JSON.stringify(body),
  })

  it('returns the Workers Builds check run and ignores other apps', async () => {
    const body = {
      check_runs: [
        {
          app: { slug: 'github-actions' },
          status: 'completed',
          conclusion: 'success',
        },
        {
          app: { slug: 'cloudflare-workers-and-pages' },
          status: 'queued',
          conclusion: null,
        },
      ],
    }
    const check = await call({
      fetch: async () => response(200, body),
    })
    assert.deepEqual(check, body.check_runs[1])
  })

  it('returns null when no Workers Builds check exists yet', async () => {
    assert.equal(await call({
      fetch: async () => response(200, { check_runs: [] }),
    }), null)
  })

  for (const status of [429, 500, 502, 503]) {
    it(`treats HTTP ${status} as transient`, async () => {
      await assert.rejects(call({
        fetch: async () => response(status, {}),
      }), TransientError)
    })
  }

  for (const [name, headers] of [
    [
      'x-ratelimit-remaining: 0',
      { 'x-ratelimit-remaining': '0' },
    ],
    [
      'retry-after',
      { 'retry-after': '60' },
    ],
  ]) {
    it(`treats a 403 with ${name} as a transient rate limit`, async () => {
      await assert.rejects(call({
        fetch: async () => response(403, { message: 'API rate limit exceeded' }, headers),
      }), TransientError)
    })
  }

  it('does not treat a 403 without rate-limit headers as transient', async () => {
    await assert.rejects(call({
      fetch: async () => response(403, { message: 'Resource not accessible by integration' }, { 'x-ratelimit-remaining': '4999' }),
    }), error => !(error instanceof TransientError) && /403/.test(error.message))
  })

  it('treats a network failure as transient', async () => {
    await assert.rejects(call({
      fetch: async () => {
        throw new TypeError('fetch failed')
      },
    }), TransientError)
  })

  it('does not treat a 404 as transient', async () => {
    await assert.rejects(call({
      fetch: async () => response(404, { message: 'Not Found' }),
    }), error => !(error instanceof TransientError) && /404/.test(error.message))
  })

  it('sends the token and asks for the check runs of the commit', async () => {
    let seen
    await call({
      fetch: async (url, init) => {
        seen = { url, init }
        return response(200, { check_runs: [] })
      },
    })
    assert.equal(seen.url, 'https://api.github.com/repos/o/r/commits/abc/check-runs?per_page=100')
    assert.equal(seen.init.headers.Authorization, 'Bearer t')
  })
})
