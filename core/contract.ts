import { api, type Action } from './api'
import { z } from 'zod'
import type { Catalog } from './catalog'

// Both local interfaces publish the same hints, schema and maximum page size.
export function annotations(name: string, write: boolean) {
  return {
    readOnlyHint: !write,
    destructiveHint:
      name === 'control_scan' ||
      name === 'update_scan' ||
      name === 'write_review' ||
      name === 'save_search' ||
      name === 'cancel_duplicate_check' ||
      name === 'cancel_cleanup_plan' ||
      name === 'execute_cleanup_plan' ||
      name === 'request_process_stop',
    openWorldHint: false,
    idempotentHint: !write,
  }
}
export function toolSpec(name: string) {
  if (!Object.hasOwn(api, name)) throw Error('Unknown tool')
  const tool = api[name as Action]
  return {
    name,
    description: tool.description,
    inputSchema: z.toJSONSchema(tool.schema, { target: 'draft-7', io: 'input' }),
    annotations: annotations(name, tool.write),
    execution: { taskSupport: 'forbidden' },
  }
}
export function invoke(catalog: Catalog, name: string, input: unknown) {
  if (!Object.hasOwn(api, name)) throw Error('Unknown Canopy operation.')
  const tool = api[name as Action]
  const args: Record<string, unknown> = { ...(tool.schema.parse(input) as Record<string, unknown>) }
  if ('limit' in tool.schema.shape)
    args.limit = Math.min(
      200,
      Number(
        args.limit ??
          (name === 'list_scans'
            ? 20
            : name === 'resource_overview'
              ? 8
              : name === 'sample_resources'
                ? 10
                : 30),
      ),
    )
  return tool.run(catalog, args as never)
}
