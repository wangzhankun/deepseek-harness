/**
 * Public type vocabulary for the multi-repo client runtime. Types only — no
 * runtime code (the view types are re-exported from the api proxy contract so
 * the client and host agree structurally on the `MultiRepoWorkspaceWireId`
 * brand).
 *
 * @module @deepseek-ai/dsh-multi-repo-client-runtime/src/types
 */

import type { MultiRepoWorkspaceView, RpcError } from '@deepseek-ai/dsh-api-remotes/client'

// Re-export the wire view types so consumers name one package.
export type {
  MultiRepoContractLocationView,
  MultiRepoRepoView,
  MultiRepoWorkspaceView,
  MultiRepoWorktreeView,
  MultiRepoWorkspaceWireId,
} from '@deepseek-ai/dsh-api-remotes/client'

/** Multi-repo workspace state snapshot (plain data for the store engine). */
export interface MultiRepoListSnapshot {
  /** Workspaces in registry display order. */
  items: readonly MultiRepoWorkspaceView[]
  state: 'idle' | 'loading' | 'error'
  error: RpcError | null
}
