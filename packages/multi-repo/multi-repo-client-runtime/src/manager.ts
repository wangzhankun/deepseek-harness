/**
 * Multi-repo workspace client manager. Drives `ctx.multiRepo` (the outward
 * face) over the `api.multiRepo.*` RPC namespace, keeping a plain-data
 * snapshot the UI renders. Unlike the session workspace manager, this owns no
 * streaming frame machinery: multi-repo workspaces are read by a single list
 * call and mutated by unary calls that return the updated workspace; the
 * manager refreshes its snapshot after each list-changing mutation.
 *
 * @module @deepseek-ai/dsh-multi-repo-client-runtime/src/manager
 */

import type { IApiClient, RpcError, RpcResponse } from '@deepseek-ai/dsh-api-remotes/client'
import type { MultiRepoListSnapshot, MultiRepoWorkspaceView, MultiRepoWorktreeView, MultiRepoWorkspaceWireId } from './types.ts'

/** A subscriber to snapshot changes. */
export type MultiRepoListener = (snapshot: MultiRepoListSnapshot) => void

/** One repo input (the `setRepo` RPC payload's repo). */
export interface MultiRepoRepoInput {
  repoId: string
  path: string
  role: string
}

const EMPTY: MultiRepoListSnapshot = { items: [], state: 'idle', error: null }

/** Unwrap an RpcResponse value or throw its error. */
function unwrap<T>(response: RpcResponse<T>): T {
  if (response.result.ok) return response.result.value
  throw new RpcResponseError(response.result.error)
}

/** Wrap an RpcError so `throw` carries an Error object while preserving the wire error. */
class RpcResponseError extends Error {
  constructor(readonly error: RpcError) {
    super(error.code)
    this.name = 'RpcResponseError'
  }
}

/**
 * Multi-repo workspace client manager. Constructed by the runtime plugin and
 * injected as `ctx.multiRepo`. Methods reject with the `RpcError` on failure;
 * a list failure lands the snapshot in the `error` state.
 */
export class MultiRepoManager {
  private snapshot: MultiRepoListSnapshot = { ...EMPTY }
  private readonly listeners = new Set<MultiRepoListener>()

  /**
   * @param api - the carrier's API client (the `multiRepo` namespace).
   */
  constructor(private readonly api: IApiClient) {}

  /** Subscribe to snapshot changes. Returns an unsubscribe function. */
  subscribe(listener: MultiRepoListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** The current snapshot (plain data; callers must not mutate). */
  get current(): MultiRepoListSnapshot {
    return this.snapshot
  }

  /** Load the workspace list; sets the snapshot to loading then ready/error. */
  async refresh(): Promise<MultiRepoListSnapshot> {
    this.set({ ...this.snapshot, state: 'loading', error: null })
    try {
      const { items } = unwrap(await this.api.multiRepo.list({}))
      const ready: MultiRepoListSnapshot = { items, state: 'idle', error: null }
      this.set(ready)
      return ready
    } catch (error: unknown) {
      const wireError = error instanceof RpcResponseError ? error.error : { code: 'internal' as const, message: error instanceof Error ? error.message : String(error), details: {} }
      const errored: MultiRepoListSnapshot = { ...this.snapshot, state: 'error', error: wireError }
      this.set(errored)
      return errored
    }
  }

  /** Create a workspace; refreshes the snapshot. */
  async create(title: string): Promise<MultiRepoWorkspaceView> {
    const { workspace } = unwrap(await this.api.multiRepo.create({ title }))
    await this.refresh()
    return workspace
  }

  /** Delete a workspace; refreshes the snapshot. */
  async delete(workspaceId: MultiRepoWorkspaceWireId): Promise<void> {
    unwrap(await this.api.multiRepo.delete({ workspaceId }))
    await this.refresh()
  }

  /** Add or replace a repo; returns the updated workspace. */
  async setRepo(workspaceId: MultiRepoWorkspaceWireId, repo: MultiRepoRepoInput): Promise<MultiRepoWorkspaceView> {
    const { workspace } = unwrap(await this.api.multiRepo.setRepo({ workspaceId, repo }))
    this.upsert(workspace)
    return workspace
  }

  /** Remove a repo; returns the updated workspace. */
  async removeRepo(workspaceId: MultiRepoWorkspaceWireId, repoId: string): Promise<MultiRepoWorkspaceView> {
    const { workspace } = unwrap(await this.api.multiRepo.removeRepo({ workspaceId, repoId }))
    this.upsert(workspace)
    return workspace
  }

  /** Set or clear the contract location; returns the updated workspace. */
  async setContract(
    workspaceId: MultiRepoWorkspaceWireId,
    location: { repoId: string; path: string } | null,
  ): Promise<MultiRepoWorkspaceView> {
    const { workspace } = unwrap(await this.api.multiRepo.setContract({ workspaceId, location }))
    this.upsert(workspace)
    return workspace
  }

  /** Set or clear the git identity; returns the updated workspace. */
  async setIdentity(
    workspaceId: MultiRepoWorkspaceWireId,
    identity: { name: string; email: string } | null,
  ): Promise<MultiRepoWorkspaceView> {
    const { workspace } = unwrap(await this.api.multiRepo.setIdentity({ workspaceId, identity }))
    this.upsert(workspace)
    return workspace
  }

  /** Create a worktree named `name` in the repo at `repoPath` (idempotent). */
  async createWorktree(repoPath: string, name: string): Promise<string> {
    const { path } = unwrap(await this.api.multiRepo.worktreeCreate({ repoPath, name }))
    return path
  }

  /** Remove a worktree named `name` from the repo at `repoPath` (idempotent). */
  async removeWorktree(repoPath: string, name: string): Promise<void> {
    unwrap(await this.api.multiRepo.worktreeRemove({ repoPath, name }))
  }

  /** List worktrees in the repo at `repoPath`. */
  async listWorktrees(repoPath: string): Promise<readonly MultiRepoWorktreeView[]> {
    const { worktrees } = unwrap(await this.api.multiRepo.worktreeList({ repoPath }))
    return worktrees
  }

  private upsert(workspace: MultiRepoWorkspaceView): void {
    const items = this.snapshot.items.filter(w => w.workspaceId !== workspace.workspaceId)
    const next = [...items, workspace]
    this.set({ ...this.snapshot, items: next })
  }

  private set(snapshot: MultiRepoListSnapshot): void {
    this.snapshot = snapshot
    for (const listener of this.listeners) listener(snapshot)
  }
}
