/**
 * Public type vocabulary of the multi-repo workspace entity: branded id,
 * repo record, contract location, git identity, and the consumer interface.
 * Types only — no runtime code lives here (the `MultiRepoWorkspaceId` factory
 * lives in `index.ts`).
 *
 * A multi-repo workspace is NOT the session-grouping `ctx.workspaceRegistry`
 * workspace: it owns a set of configured repositories plus an optional contract
 * location and git identity, not a session account. The session `workspace` noun
 * stays reserved.
 * @module @deepseek-ai/dsh-multi-repo-workspace/src/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'

/**
 * Identifies one multi-repo workspace record. A generated uuid, never a path
 * or title: both are mutable display/identity inputs, and a reference anchor
 * must stay stable across renames and repo-set edits.
 */
export type MultiRepoWorkspaceId = Branded<'MultiRepoWorkspaceId'>

/**
 * Where the shared contract lives within a workspace. `repoId` names a
 * registered repo in the workspace; `path` is the contract file's path
 * relative to that repo's root. The contract kind and content are per-run
 * (carried in the `run` tool args), so only the location is persisted here.
 */
export interface ContractLocation {
  /** Repo id (within this workspace) that hosts the contract file. */
  readonly repoId: string
  /** Contract file path relative to the host repo's root. */
  readonly path: string
}

/**
 * Optional per-workspace git authorship baked into each repo's implement prompt
 * as a `git -c user.name=… -c user.email=…` instruction. Soft enforcement: the
 * model may deviate; the repo's own git config is the fallback.
 */
export interface GitIdentity {
  readonly name: string
  readonly email: string
}

/** One registered repository in a multi-repo workspace. */
export interface RepoRecord {
  /** Stable identifier the model uses to name this repo in assignments; unique within the workspace. */
  readonly id: string
  /** Canonical absolute path to the repository working tree (realpath-normalized at registration). */
  readonly path: string
  /** Free-text role (e.g. `api`, `client`, `docs`). */
  readonly role: string
}

/**
 * One multi-repo workspace: a stable id over a titled set of configured repos
 * plus an optional contract location and git identity. Consumers see only this
 * interface; the entity implementation stays private.
 */
export interface MultiRepoWorkspace {
  /** Stable record id (generated uuid). */
  readonly id: MultiRepoWorkspaceId
  /** Display title; duplicates across workspaces allowed. */
  readonly title: string
  /** Registered repositories, in registration order. */
  readonly repos: readonly RepoRecord[]
  /** Where the shared contract lives, or `null` until set. */
  readonly contract: ContractLocation | null
  /** Per-workspace git authorship, or `null` when unset. */
  readonly identity: GitIdentity | null
  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string
  /** ISO-8601 instant of the last durable mutation (create counts as one). */
  readonly updatedAt: string

  /**
   * Replace the display title durably.
   * @param title - New title; any non-empty string.
   * @returns resolution after durability.
   */
  setTitle(title: string): Promise<void>

  /**
   * Add or replace a repo by id. A repo id already present in the workspace is
   * overwritten (path/role updated); a new id is appended.
   * @param repo - Repo id (unique within the workspace), canonical path, role.
   * @returns resolution after durability.
   */
  setRepo(repo: RepoRecord): Promise<void>

  /**
   * Remove a repo by id. Idempotent: an id not present resolves without writing.
   * Removing the repo that hosts the current contract clears the contract
   * location (a contract cannot live in an unregistered repo).
   * @param repoId - Repo id to remove.
   * @returns resolution after durability.
   */
  removeRepo(repoId: string): Promise<void>

  /**
   * Set the contract location. `repoId` must name a currently registered repo;
   * any non-empty `path`. Setting `null` clears it.
   * @param location - Contract location, or `null` to clear.
   * @returns resolution after durability.
   */
  setContract(location: ContractLocation | null): Promise<void>

  /**
   * Set the per-workspace git identity, or `null` to clear.
   * @param identity - Git identity, or `null`.
   * @returns resolution after durability.
   */
  setIdentity(identity: GitIdentity | null): Promise<void>
}
