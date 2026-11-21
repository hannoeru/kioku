import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function withSecretFile<T>(name: string, content: string, use: (path: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), 'kioku-'))
  try {
    const path = join(directory, name)
    await writeFile(path, content, { mode: 0o600, flag: 'wx' })
    return await use(path)
  }
  finally {
    await rm(directory, { recursive: true, force: true })
  }
}
