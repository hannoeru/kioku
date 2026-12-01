import type { CallToolResult, McpServer, ToolAnnotations, ToolCallback } from '@modelcontextprotocol/server'
import type { z } from 'zod'

interface ToolConfig<I extends z.ZodObject | undefined, O extends z.ZodObject> {
  title: string
  description: string
  inputSchema?: I
  outputSchema: O
  annotations: ToolAnnotations
}

type ToolHandler<I extends z.ZodObject | undefined> = I extends z.ZodObject
  ? (input: z.output<I>) => Promise<CallToolResult>
  : () => Promise<CallToolResult>

export function registerTool<O extends z.ZodObject, I extends z.ZodObject | undefined = undefined>(server: McpServer, name: string, config: ToolConfig<I, O>, handler: ToolHandler<I>): void {
  const run = handler as (input?: unknown) => Promise<CallToolResult>
  const callback = async (...args: unknown[]): Promise<CallToolResult> => {
    const result = await (config.inputSchema === undefined
      ? run()
      : run(args[0]))
    return result.structuredContent === undefined
      ? result
      : {
          ...result,
          structuredContent: config.outputSchema.parse(result.structuredContent),
        }
  }
  server.registerTool(name, config, callback as ToolCallback<I>)
}
