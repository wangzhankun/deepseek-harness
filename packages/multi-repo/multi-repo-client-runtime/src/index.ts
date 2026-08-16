/**
 * Multi-repo client runtime (`@deepseek-ai/dsh-multi-repo-client-runtime`):
 * the `ctx.multiRepo` service, a `MultiRepoManager` driving the `api.multiRepo.*`
 * RPC namespace. The browser UI (`@deepseek-ai/dsh-multi-repo-client`) renders
 * the manager's snapshot and calls its methods.
 *
 * @module @deepseek-ai/dsh-multi-repo-client-runtime
 */

import type { Context } from '@deepseek-ai/cordis'
import type { IApiClient } from '@deepseek-ai/dsh-api-remotes/client'
import { MultiRepoManager } from './manager.ts'

export type {
  MultiRepoListSnapshot,
  MultiRepoWorkspaceView,
  MultiRepoRepoView,
  MultiRepoWorktreeView,
  MultiRepoWorkspaceWireId,
} from './types.ts'
export { MultiRepoManager } from './manager.ts'
export type { MultiRepoListener, MultiRepoRepoInput } from './manager.ts'

/** The outward face injected as `ctx.multiRepo` (the manager's read/write surface). */
export type IMultiRepo = MultiRepoManager

declare module '@deepseek-ai/cordis' {
  interface Context {
    multiRepo: IMultiRepo
  }
}

/** Stable Cordis plugin name. */
export const name = 'multi-repo-client-runtime'
/** Services required before the runtime can mount. */
export const inject = ['api']

/**
 * Mount the multi-repo client runtime: construct a `MultiRepoManager` over the
 * carrier's API client and provide it as `ctx.multiRepo`.
 * @param ctx - Cordis context carrying the API client service.
 * @returns disposer after setup succeeds.
 */
export async function apply(ctx: Context): Promise<() => void> {
  const api = (ctx as unknown as { api: IApiClient }).api
  const manager = new MultiRepoManager(api)
  ;(ctx as unknown as { multiRepo: MultiRepoManager }).multiRepo = manager
  // The manager holds no resources beyond the API client reference; fiber
  // disposal unmounts the provided service, so the disposer is a no-op.
  return Promise.resolve(() => {})
}

export default { name, inject, apply }
