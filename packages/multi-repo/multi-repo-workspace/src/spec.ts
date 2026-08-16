/**
 * The multi-repo workspace domain declaration: record schema and the
 * `defineDomain` spec the registry opens. The zod schema is the durable-boundary
 * validator and the source of the RPC wire projection in the host plugin.
 * @module @deepseek-ai/dsh-multi-repo-workspace/src/spec
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { MultiRepoWorkspaceId } from './types.ts'

/** Repo id within a workspace: non-empty normalized string. */
const repoId = z.string().min(1).regex(/^\S+$/)

/** One registered repo at the durable boundary. */
export const repoRecord = z.object({
  id: repoId,
  path: z.string().min(1),
  role: z.string().min(1),
})
/** One stored repo record. */
export type RepoRecord = z.infer<typeof repoRecord>

/** Where the contract lives; nullable. */
export const contractLocation = z.object({
  repoId: repoId,
  path: z.string().min(1),
}).nullable()
/** Contract location shape. */
export type ContractLocation = z.infer<typeof contractLocation>

/** Per-workspace git identity; nullable. */
export const gitIdentity = z.object({
  name: z.string().min(1),
  email: z.string().min(1),
}).nullable()
/** Git identity shape. */
export type GitIdentity = z.infer<typeof gitIdentity>

/**
 * Durable shape of one multi-repo workspace record. `title` is display only;
 * `repos` is the configured set (ids unique within the workspace); `contract`
 * and `identity` are nullable; timestamps are ISO-8601 strings.
 */
export const multiRepoWorkspaceRecord = z.object({
  title: z.string().min(1),
  repos: z.array(repoRecord),
  contract: contractLocation,
  identity: gitIdentity,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
})
/** One stored multi-repo workspace record. */
export type MultiRepoWorkspaceRecord = z.infer<typeof multiRepoWorkspaceRecord>

/**
 * Recoverable two-write mutation marker. The marker is persisted before the
 * record/order pair can diverge, so startup can distinguish an interrupted
 * registry operation from unexplained medium corruption.
 */
const multiRepoWorkspacePendingMutation = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('create'), workspaceId: z.string() }),
  z.object({ operation: z.literal('delete'), workspaceId: z.string() }),
])

/**
 * Durable registry state. `initialized` distinguishes a valid empty registry
 * from one that has never been written; `workspaceIds` is the authoritative
 * display order.
 */
export const multiRepoWorkspaceDomainState = z.object({
  initialized: z.boolean(),
  workspaceIds: z.array(z.string()),
  pendingMutation: multiRepoWorkspacePendingMutation.optional(),
})
/** Durable registry state. */
export type MultiRepoWorkspaceDomainState = z.infer<typeof multiRepoWorkspaceDomainState>

/**
 * The domain spec the registry opens: a `workspaces` table keyed by id plus the
 * global singleton holding initialized flag, display order, and the pending
 * mutation marker. Version 1 is the initial on-disk format.
 */
export const multiRepoWorkspaceDomainSpec = defineDomain({
  name: 'multirepo',
  version: 1,
  global: {
    schema: multiRepoWorkspaceDomainState,
    initial: { initialized: false, workspaceIds: [] },
  },
  tables: {
    workspaces: domainTable<MultiRepoWorkspaceId, MultiRepoWorkspaceRecord>(multiRepoWorkspaceRecord),
  },
})
