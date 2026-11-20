declare module 'node:process' {
  const process: {
    argv: string[]
    env: Record<string, string | undefined>
    exitCode: number | undefined
  }
  export default process
}
