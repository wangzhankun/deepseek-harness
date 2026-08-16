/**
 * Package-private multi-repo workspace entity: the single
 * {@link MultiRepoWorkspace} implementation. Holds a record snapshot swapped in
 * place after each durable mutation; every write funnels through the private
 * `mutate` so `updatedAt` stamping and contract-repoId consistency happen
 * exactly once. Not re-exported from the package entrypoint — consumers see
 * only the `MultiRepoWorkspace` interface.
 * @module @deepseek-ai/dsh-multi-repo-workspace/src/entity
 */

import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { MultiRepoWorkspaceRecord } from './spec.ts'
import type { ContractLocation, GitIdentity, MultiRepoWorkspace, MultiRepoWorkspaceId, RepoRecord } from './types.ts'

/** The registry-owned machinery an entity mutates through. */
export interface MultiRepoWorkspaceEntityHost {
  /**
   * Resolve the open `workspaces` table.
   * @returns the table; throws while the registry has not started yet.
   */
  table(): KvTable<MultiRepoWorkspaceId, MultiRepoWorkspaceRecord>
}

/** Chain-slot abort sentinel thrown by the update fn when the record needs no change; only `mutate` observes it. */
const unchangedSentinel = new Error('multi-repo workspace record unchanged (internal sentinel)')

/**
 * Replace a repo by id, or append it. A repo id already present is overwritten
 * (path/role updated); a new id is appended to the end.
 */
function setRepoInList(repos: readonly RepoRecord[], repo: RepoRecord): RepoRecord[] {
  const index = repos.findIndex(existing => existing.id === repo.id)
  if (index === -1) return [...repos, repo]
  const next = repos.slice()
  next[index] = repo
  return next
}

/** The single {@link MultiRepoWorkspace} implementation; constructed only by the registry. */
export class MultiRepoWorkspaceEntity implements MultiRepoWorkspace {
  private record: MultiRepoWorkspaceRecord

  /**
   * @param host - Registry-owned table.
   * @param id - The record's stable id.
   * @param record - The validated record snapshot loaded or just written.
   */
  constructor(
    private readonly host: MultiRepoWorkspaceEntityHost,
    readonly id: MultiRepoWorkspaceId,
    record: MultiRepoWorkspaceRecord,
  ) {
    this.record = record
  }

  get title(): string {
    return this.record.title
  }

  get repos(): readonly RepoRecord[] {
    return this.record.repos
  }

  get contract(): ContractLocation | null {
    return this.record.contract
  }

  get identity(): GitIdentity | null {
    return this.record.identity
  }

  get createdAt(): string {
    return this.record.createdAt
  }

  get updatedAt(): string {
    return this.record.updatedAt
  }

  async setTitle(title: string): Promise<void> {
    await this.mutate(record => ({ ...record, title }))
  }

  async setRepo(repo: RepoRecord): Promise<void> {
    await this.mutate(record => ({ ...record, repos: setRepoInList(record.repos, repo) }))
  }

  async removeRepo(repoId: string): Promise<void> {
    await this.mutate((record) => {
      const repos = record.repos.filter(repo => repo.id !== repoId)
      // Removing the contract's host repo invalidates the contract location.
      const contract = record.contract !== null && record.contract.repoId === repoId
        ? null
        : record.contract
      if (repos.length === record.repos.length && contract === record.contract) return record
      return { ...record, repos, contract }
    })
  }

  async setContract(location: ContractLocation | null): Promise<void> {
    await this.mutate((record) => {
      if (location !== null && !record.repos.some(repo => repo.id === location.repoId)) {
        throw new Error(
          `cannot set contract location to repo '${location.repoId}': it is not registered in workspace '${record.title}'`,
        )
      }
      return { ...record, contract: location }
    })
  }

  async setIdentity(identity: GitIdentity | null): Promise<void> {
    await this.mutate(record => ({ ...record, identity }))
  }

  /**
   * The single write path: run `fn` on the domain write chain via
   * `table.update`, stamping `updatedAt`. A fn signalling no change by
   * returning `current` verbatim aborts the slot through the sentinel, so a
   * no-op neither rewrites the medium nor emits a change event.
   */
  private async mutate(fn: (record: MultiRepoWorkspaceRecord) => MultiRepoWorkspaceRecord): Promise<void> {
    let next: MultiRepoWorkspaceRecord
    try {
      next = await this.host.table().update(this.id, (current) => {
        const changed = fn(current)
        if (changed === current) throw unchangedSentinel
        return { ...changed, updatedAt: new Date().toISOString() }
      })
    } catch (error) {
      if (error === unchangedSentinel) return
      throw error
    }
    this.record = next
  }
}
