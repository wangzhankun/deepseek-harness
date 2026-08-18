/**
 * Multi-repo workspace registry (`ctx.multiRepoWorkspaces`): durable
 * multi-repo workspace records over the domain data form. A workspace owns a
 * titled set of configured repos plus an optional contract location and git
 * identity — NOT a session account (that is `ctx.workspaceRegistry`).
 * @module @deepseek-ai/dsh-multi-repo-workspace
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { DomainGlobal, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { MultiRepoWorkspaceEntity } from './entity.ts'
import type { MultiRepoWorkspaceEntityHost } from './entity.ts'
import { multiRepoWorkspaceDomainSpec } from './spec.ts'
import type { MultiRepoWorkspaceDomainState, MultiRepoWorkspaceRecord } from './spec.ts'
import type {
  MultiRepoWorkspace,
  MultiRepoWorkspaceId as MultiRepoWorkspaceIdBrand,
} from './types.ts'
import { WorktreeService } from './worktree.ts'

export type {
  ContractLocation,
  GitIdentity,
  MultiRepoWorkspace,
  RepoRecord,
} from './types.ts'
export {
  multiRepoWorkspaceDomainSpec,
  multiRepoWorkspaceDomainState,
  multiRepoWorkspaceRecord,
} from './spec.ts'
export type { MultiRepoWorkspaceDomainState, MultiRepoWorkspaceRecord } from './spec.ts'
export { realpathNormalize } from './paths.ts'
export { WorktreeService, WORKTREE_DIR } from './worktree.ts'
export type { WorktreeInfo } from './worktree.ts'

/** Identifies one multi-repo workspace record (see `src/types.ts` for the brand rationale). */
export type MultiRepoWorkspaceId = MultiRepoWorkspaceIdBrand

/**
 * Brand a string as a {@link MultiRepoWorkspaceId}.
 * @param id - Raw multi-repo workspace id string.
 * @returns the same string, branded at compile time.
 */
export function MultiRepoWorkspaceId(id: string): MultiRepoWorkspaceId {
  return id as MultiRepoWorkspaceId
}

/** A reorder or repo mutation named a workspace absent from the durable registry order. */
export class MultiRepoWorkspaceUnknownError extends Error {
  /**
   * @param workspaceId - Missing workspace id.
   */
  constructor(readonly workspaceId: MultiRepoWorkspaceId) {
    super(`cannot operate on unknown multi-repo workspace '${workspaceId}'`)
    this.name = 'MultiRepoWorkspaceUnknownError'
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    multiRepoWorkspaces: MultiRepoWorkspaceRegistry
  }
}

const sameIds = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index])

/**
 * Durable multi-repo workspace registry. Startup opens the domain, recovers an
 * interrupted create/delete through the pending-mutation marker, validates the
 * stored state, and rebuilds the entity cache. Unlike the session
 * `workspaceRegistry`, this owns no session account, so it has no
 * `sessionPersistence` dependency and no history bootstrap.
 */
export class MultiRepoWorkspaceRegistry extends Service {
  static inject = ['storageDomain']

  private table?: KvTable<MultiRepoWorkspaceId, MultiRepoWorkspaceRecord>
  private global?: DomainGlobal<MultiRepoWorkspaceDomainState>
  private state?: MultiRepoWorkspaceDomainState
  private readonly entities = new Map<MultiRepoWorkspaceId, MultiRepoWorkspaceEntity>()
  private operationTail: Promise<void> = Promise.resolve()

  private readonly host: MultiRepoWorkspaceEntityHost = {
    table: () => this.requireTable(),
  }

  constructor(ctx: Context) {
    super(ctx, 'multiRepoWorkspaces')
  }

  /** Open the domain, recover the pending mutation, validate state, rebuild the cache. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(multiRepoWorkspaceDomainSpec)
    this.ctx.effect(() => () => domain.close(), 'multiRepoWorkspace.domainClose')
    this.table = domain.table('workspaces')
    this.global = domain.global
    this.state = domain.global.get()

    await this.recoverPendingMutation()
    this.validateStoredState(this.requireState())
    this.rebuildEntities()
  }

  /**
   * Create a new multi-repo workspace with a title and no repos. A title is
   * display only; duplicates across workspaces are allowed. The new workspace is
   * prepended to the durable registry order.
   * @param title - Non-empty display title.
   * @returns the newly durable workspace (empty repos, null contract/identity).
   */
  async create(title: string): Promise<MultiRepoWorkspace> {
    if (title.trim().length === 0) {
      throw new Error('multi-repo workspace title must be a non-empty string')
    }
    return await this.enqueueOperation(() => this.createTitled(title))
  }

  /**
   * Look up a workspace by id.
   * @param id - Workspace id.
   * @returns the workspace, or `undefined` when unknown.
   */
  get(id: MultiRepoWorkspaceId): MultiRepoWorkspace | undefined {
    return this.entities.get(id)
  }

  /**
   * Synchronous workspace projection in durable registry order. Performs no
   * persistence reads.
   * @returns a fresh ordered array of workspace entities.
   */
  list(): MultiRepoWorkspace[] {
    return this.requireState().workspaceIds.map((id) => {
      const entity = this.entities.get(MultiRepoWorkspaceId(id))
      if (entity === undefined) {
        throw new Error(`multi-repo workspace registry order references missing workspace '${id}'`)
      }
      return entity
    })
  }

  /**
   * Delete one workspace registration. The durable order is updated before the
   * table deletion; a failed table write restores the prior order and keeps the
   * entity published. Unknown ids resolve `false` without writing.
   * @param id - Workspace registration to remove.
   * @returns `true` when a record was deleted, `false` when it was unknown.
   */
  delete(id: MultiRepoWorkspaceId): Promise<boolean> {
    return this.enqueueOperation(() => this.deleteKnown(id))
  }

  /**
   * Move one workspace within the durable display order, DOM-insertBefore-like.
   * @param id - Workspace to move.
   * @param beforeId - Workspace anchor; omitted appends.
   * @returns the complete committed workspace order.
   */
  insertBefore(id: MultiRepoWorkspaceId, beforeId?: MultiRepoWorkspaceId): Promise<readonly string[]> {
    return this.enqueueOperation(async () => {
      const state = this.requireState()
      if (!state.workspaceIds.includes(id)) throw new MultiRepoWorkspaceUnknownError(id)
      if (beforeId !== undefined && !state.workspaceIds.includes(beforeId)) {
        throw new MultiRepoWorkspaceUnknownError(beforeId)
      }
      if (beforeId === id) return state.workspaceIds
      const without = state.workspaceIds.filter(workspaceId => workspaceId !== id)
      const at = beforeId === undefined ? without.length : without.indexOf(beforeId)
      const workspaceIds = [...without.slice(0, at), id, ...without.slice(at)]
      if (sameIds(workspaceIds, state.workspaceIds)) return state.workspaceIds
      await this.setState({ ...state, workspaceIds })
      return workspaceIds
    })
  }

  private async createTitled(title: string): Promise<MultiRepoWorkspaceEntity> {
    const table = this.requireTable()
    const state = this.requireState()
    const id = MultiRepoWorkspaceId(randomUUID())
    const now = new Date().toISOString()
    const record: MultiRepoWorkspaceRecord = {
      title,
      repos: [],
      contract: null,
      identity: null,
      createdAt: now,
      updatedAt: now,
    }
    const entity = new MultiRepoWorkspaceEntity(this.host, id, record)
    this.entities.set(id, entity)
    const pendingState: MultiRepoWorkspaceDomainState = {
      ...state,
      pendingMutation: { operation: 'create', workspaceId: id },
    }
    try {
      await this.setState(pendingState)
    } catch (error) {
      this.entities.delete(id)
      throw error
    }
    try {
      await table.put(id, record)
    } catch (error) {
      this.entities.delete(id)
      try {
        await this.setState(state)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `multi-repo workspace '${id}' record write and pending-marker rollback both failed`,
        )
      }
      throw error
    }
    try {
      await this.setState({
        initialized: true,
        workspaceIds: [id, ...state.workspaceIds],
      })
    } catch (error) {
      this.entities.delete(id)
      try {
        await table.delete(id)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `multi-repo workspace '${id}' order write and record rollback both failed; the pending marker remains recoverable`,
        )
      }
      try {
        await this.setState(state)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `multi-repo workspace '${id}' order write and pending-marker rollback both failed`,
        )
      }
      throw error
    }
    return entity
  }

  private async deleteKnown(id: MultiRepoWorkspaceId): Promise<boolean> {
    const entity = this.entities.get(id)
    if (entity === undefined) return false
    const state = this.requireState()
    const nextState = {
      initialized: true,
      workspaceIds: state.workspaceIds.filter(workspaceId => workspaceId !== id),
    }
    await this.setState({
      ...nextState,
      pendingMutation: { operation: 'delete', workspaceId: id },
    })
    this.entities.delete(id)
    try {
      await this.requireTable().delete(id)
    } catch (error) {
      this.entities.set(id, entity)
      try {
        await this.setState(state)
      } catch (rollbackError) {
        this.entities.delete(id)
        throw new AggregateError(
          [error, rollbackError],
          `multi-repo workspace '${id}' record deletion and registry-order rollback both failed`,
        )
      }
      throw error
    }
    try {
      await this.setState(nextState)
    } catch (error) {
      this.ctx.logger.warn(
        `multi-repo workspace '${id}' was deleted but its pending marker could not be cleared: ${String(error)}`,
      )
    }
    return true
  }

  /**
   * Complete the one mutation explicitly named by durable state. Unexplained
   * order/table divergence still reaches {@link validateStoredState} and fails loud.
   */
  private async recoverPendingMutation(): Promise<void> {
    const state = this.requireState()
    const pending = state.pendingMutation
    if (pending === undefined) return
    if (state.workspaceIds.includes(pending.workspaceId)) {
      throw new Error(
        `multi-repo workspace domain is inconsistent: pending ${pending.operation} workspace `
        + `'${pending.workspaceId}' is still present in registry order`,
      )
    }
    await this.requireTable().delete(MultiRepoWorkspaceId(pending.workspaceId))
    await this.setState({
      initialized: state.initialized,
      workspaceIds: state.workspaceIds,
    })
  }

  private validateStoredState(state: MultiRepoWorkspaceDomainState): void {
    const table = this.requireTable()
    const order = new Set<string>()
    for (const id of state.workspaceIds) {
      if (order.has(id)) {
        throw new Error(`multi-repo workspace domain is inconsistent: registry order repeats workspace '${id}'`)
      }
      if (table.get(MultiRepoWorkspaceId(id)) === undefined) {
        throw new Error(`multi-repo workspace domain is inconsistent: registry order references missing workspace '${id}'`)
      }
      order.add(id)
    }
    if (state.initialized && order.size !== table.size) {
      const orphan = [...table.keys()].find(id => !order.has(id))
      throw new Error(
        `multi-repo workspace domain is inconsistent: workspace '${orphan}' is absent from registry order`,
      )
    }
    for (const [id, record] of table.entries()) {
      const ids = new Set<string>()
      for (const repo of record.repos) {
        if (ids.has(repo.id)) {
          throw new Error(`multi-repo workspace '${id}' has duplicate repo id '${repo.id}'`)
        }
        ids.add(repo.id)
      }
      if (record.contract !== null && !ids.has(record.contract.repoId)) {
        throw new Error(
          `multi-repo workspace '${id}' contract repoId '${record.contract.repoId}' is not a registered repo`,
        )
      }
    }
  }

  private rebuildEntities(): void {
    this.entities.clear()
    for (const id of this.requireState().workspaceIds) {
      const record = this.requireTable().get(MultiRepoWorkspaceId(id)) as MultiRepoWorkspaceRecord
      this.entities.set(MultiRepoWorkspaceId(id), new MultiRepoWorkspaceEntity(this.host, MultiRepoWorkspaceId(id), record))
    }
  }

  private requireTable(): KvTable<MultiRepoWorkspaceId, MultiRepoWorkspaceRecord> {
    if (this.table === undefined) throw new Error('multi-repo workspace registry is not started yet')
    return this.table
  }

  private requireState(): MultiRepoWorkspaceDomainState {
    if (this.state === undefined) throw new Error('multi-repo workspace registry is not started yet')
    return this.state
  }

  private async setState(state: MultiRepoWorkspaceDomainState): Promise<void> {
    await (this.global as DomainGlobal<MultiRepoWorkspaceDomainState>).set(state)
    this.state = state
  }

  private enqueueOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationTail.then(async () => {
      await this.recoverPendingMutation()
      return await operation()
    })
    this.operationTail = result.then(() => {}, () => {})
    return result
  }
}

/**
 * The package's default plugin mounts both host services it owns: the durable
 * workspace registry (`ctx.multiRepoWorkspaces`) and the git worktree service
 * (`ctx.worktrees`). `WorktreeService` is a stateless host primitive that
 * lazily resolves `ctx.subprocess` per call, so it rides the same `storageDomain`
 * readiness gate as the registry it ships beside.
 */
export const name = 'multi-repo-workspace'
export const inject = ['storageDomain']
export function apply(ctx: Context): void {
  ctx.plugin(MultiRepoWorkspaceRegistry)
  ctx.plugin(WorktreeService)
}

export default { name, inject, apply }
