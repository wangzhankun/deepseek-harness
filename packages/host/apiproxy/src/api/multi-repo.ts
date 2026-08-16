/**
 * multi-repo domain contract. Wire projection of the host-side multi-repo
 * workspace entity (@deepseek-ai/dsh-multi-repo-workspace): a stable id over a
 * titled set of configured repos plus an optional contract location and git
 * identity. Method signatures are the source of truth, same as the workspace
 * domain.
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { RpcRequest, RpcResponse } from './rpc.ts'

/**
 * Wire-side multi-repo workspace id brand. Re-declared here rather than imported
 * from dsh-multi-repo-workspace: api/ must stay browser-importable with zero
 * host-package dependencies, and the brand string matches
 * `MultiRepoWorkspaceId`, so both sides agree structurally.
 */
export type MultiRepoWorkspaceWireId = Branded<'MultiRepoWorkspaceId'>

/** One repo row. */
export interface MultiRepoRepoView {
  repoId: string
  path: string
  role: string
}

/** Where the contract lives, or null. */
export interface MultiRepoContractLocationView {
  repoId: string
  path: string
}

/** One multi-repo workspace row. */
export interface MultiRepoWorkspaceView {
  workspaceId: MultiRepoWorkspaceWireId
  title: string
  repos: MultiRepoRepoView[]
  contract: MultiRepoContractLocationView | null
  identity: { name: string; email: string } | null
  createdAt: string
  updatedAt: string
}

/** One git worktree. */
export interface MultiRepoWorktreeView {
  path: string
  main: boolean
  branch: string | null
  head: string | null
}

/** multi-repo domain unary methods (the map keys multiRepo.* of RpcMethodMap). */
export interface MultiRepoApi {
  list(request: RpcRequest<{}>): Promise<RpcResponse<{ items: MultiRepoWorkspaceView[] }>>
  create(request: RpcRequest<{ title: string }>): Promise<RpcResponse<{ workspace: MultiRepoWorkspaceView }>>
  delete(request: RpcRequest<{ workspaceId: MultiRepoWorkspaceWireId }>): Promise<RpcResponse<{ deleted: true }>>
  setRepo(request: RpcRequest<MultiRepoSetRepoPayload>): Promise<RpcResponse<{ workspace: MultiRepoWorkspaceView }>>
  removeRepo(request: RpcRequest<MultiRepoRemoveRepoPayload>): Promise<RpcResponse<{ workspace: MultiRepoWorkspaceView }>>
  setContract(request: RpcRequest<MultiRepoSetContractPayload>): Promise<RpcResponse<{ workspace: MultiRepoWorkspaceView }>>
  setIdentity(request: RpcRequest<MultiRepoSetIdentityPayload>): Promise<RpcResponse<{ workspace: MultiRepoWorkspaceView }>>
  worktreeCreate(request: RpcRequest<MultiRepoWorktreeCreatePayload>): Promise<RpcResponse<{ path: string }>>
  worktreeRemove(request: RpcRequest<MultiRepoWorktreeRemovePayload>): Promise<RpcResponse<{}>>
  worktreeList(request: RpcRequest<{ repoPath: string }>): Promise<RpcResponse<{ worktrees: MultiRepoWorktreeView[] }>>
}

/** Payload of `multiRepo.setRepo`. */
export interface MultiRepoSetRepoPayload {
  workspaceId: MultiRepoWorkspaceWireId
  repo: MultiRepoRepoView
}

/** Payload of `multiRepo.removeRepo`. */
export interface MultiRepoRemoveRepoPayload {
  workspaceId: MultiRepoWorkspaceWireId
  repoId: string
}

/** Payload of `multiRepo.setContract`. */
export interface MultiRepoSetContractPayload {
  workspaceId: MultiRepoWorkspaceWireId
  location: MultiRepoContractLocationView | null
}

/** Payload of `multiRepo.setIdentity`. */
export interface MultiRepoSetIdentityPayload {
  workspaceId: MultiRepoWorkspaceWireId
  identity: { name: string; email: string } | null
}

/** Payload of `multiRepo.worktreeCreate`. */
export interface MultiRepoWorktreeCreatePayload {
  repoPath: string
  name: string
}

/** Payload of `multiRepo.worktreeRemove`. */
export interface MultiRepoWorktreeRemovePayload {
  repoPath: string
  name: string
}
