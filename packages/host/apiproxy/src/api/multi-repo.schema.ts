/**
 * multi-repo domain zod schemas (names derived from map keys). The
 * MultiRepoWorkspaceWireId brand cast mirrors workspaceIdSchema in
 * sessions.schema (same note there): zod has no branded-string type, so the
 * base string schema is cast to the branded type.
 */

import { z } from 'zod'
import type { RequestPayload, ResponseValue } from './rpc-map.ts'
import type { Wire } from './rpc.schema.ts'
import type {
  MultiRepoContractLocationView,
  MultiRepoRepoView,
  MultiRepoWorktreeView,
  MultiRepoWorkspaceView,
  MultiRepoWorkspaceWireId,
} from './multi-repo.ts'

/** Multi-repo workspace id schema (string cast to the branded wire id). */
export const multiRepoWorkspaceIdSchema = z.string().min(1) as unknown as z.ZodType<MultiRepoWorkspaceWireId>

/** One repo row. */
export const multiRepoRepoViewSchema = z.object({
  repoId: z.string().min(1),
  path: z.string().min(1),
  role: z.string().min(1),
}) satisfies z.ZodType<Wire<MultiRepoRepoView>>

/** Contract location, or null. */
export const multiRepoContractLocationViewSchema = z.object({
  repoId: z.string().min(1),
  path: z.string().min(1),
}).nullable() satisfies z.ZodType<Wire<MultiRepoContractLocationView | null>>

/** Git identity, or null. */
export const multiRepoIdentityViewSchema = z.object({
  name: z.string().min(1),
  email: z.string().min(1),
}).nullable()

/** One workspace row. */
export const multiRepoWorkspaceViewSchema = z.object({
  workspaceId: multiRepoWorkspaceIdSchema,
  title: z.string().min(1),
  repos: z.array(multiRepoRepoViewSchema),
  contract: multiRepoContractLocationViewSchema,
  identity: multiRepoIdentityViewSchema,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
}) satisfies z.ZodType<Wire<MultiRepoWorkspaceView>>

/** One worktree row. */
export const multiRepoWorktreeViewSchema = z.object({
  path: z.string().min(1),
  main: z.boolean(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
}) satisfies z.ZodType<Wire<MultiRepoWorktreeView>>

/** multiRepo.list request payload (empty). */
export const multiRepoListRequestSchema = z.object({}) satisfies z.ZodType<Wire<RequestPayload<'multiRepo.list'>>>

/** multiRepo.list response value. */
export const multiRepoListValueSchema = z.object({
  items: z.array(multiRepoWorkspaceViewSchema),
}) satisfies z.ZodType<Wire<ResponseValue<'multiRepo.list'>>>

/** multiRepo.create request payload: title must be non-blank. */
export const multiRepoCreateRequestSchema = z.object({
  title: z.string(),
}).refine(payload => payload.title.trim() !== '', {
  message: 'multiRepo.create requires a non-blank title',
}) satisfies z.ZodType<Wire<RequestPayload<'multiRepo.create'>>>

/** multiRepo.create response value. */
export const multiRepoCreateValueSchema = z.object({
  workspace: multiRepoWorkspaceViewSchema,
}) satisfies z.ZodType<Wire<ResponseValue<'multiRepo.create'>>>

/** multiRepo.delete request payload. */
export const multiRepoDeleteRequestSchema = z.object({
  workspaceId: multiRepoWorkspaceIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'multiRepo.delete'>>>

/** multiRepo.delete response value. */
export const multiRepoDeleteValueSchema = z.object({
  deleted: z.literal(true),
}) satisfies z.ZodType<Wire<ResponseValue<'multiRepo.delete'>>>

/** multiRepo.setRepo request payload. */
export const multiRepoSetRepoRequestSchema = z.object({
  workspaceId: multiRepoWorkspaceIdSchema,
  repo: multiRepoRepoViewSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'multiRepo.setRepo'>>>

/** multiRepo.setRepo response value. */
export const multiRepoSetRepoValueSchema = z.object({
  workspace: multiRepoWorkspaceViewSchema,
}) satisfies z.ZodType<Wire<ResponseValue<'multiRepo.setRepo'>>>

/** multiRepo.removeRepo request payload. */
export const multiRepoRemoveRepoRequestSchema = z.object({
  workspaceId: multiRepoWorkspaceIdSchema,
  repoId: z.string().min(1),
}) satisfies z.ZodType<Wire<RequestPayload<'multiRepo.removeRepo'>>>

/** multiRepo.removeRepo response value. */
export const multiRepoRemoveRepoValueSchema = z.object({
  workspace: multiRepoWorkspaceViewSchema,
}) satisfies z.ZodType<Wire<ResponseValue<'multiRepo.removeRepo'>>>

/** multiRepo.setContract request payload. */
export const multiRepoSetContractRequestSchema = z.object({
  workspaceId: multiRepoWorkspaceIdSchema,
  location: multiRepoContractLocationViewSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'multiRepo.setContract'>>>

/** multiRepo.setContract response value. */
export const multiRepoSetContractValueSchema = z.object({
  workspace: multiRepoWorkspaceViewSchema,
}) satisfies z.ZodType<Wire<ResponseValue<'multiRepo.setContract'>>>

/** multiRepo.setIdentity request payload. */
export const multiRepoSetIdentityRequestSchema = z.object({
  workspaceId: multiRepoWorkspaceIdSchema,
  identity: multiRepoIdentityViewSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'multiRepo.setIdentity'>>>

/** multiRepo.setIdentity response value. */
export const multiRepoSetIdentityValueSchema = z.object({
  workspace: multiRepoWorkspaceViewSchema,
}) satisfies z.ZodType<Wire<ResponseValue<'multiRepo.setIdentity'>>>

/** multiRepo.worktreeCreate request payload. */
export const multiRepoWorktreeCreateRequestSchema = z.object({
  repoPath: z.string().min(1),
  name: z.string().min(1),
}) satisfies z.ZodType<Wire<RequestPayload<'multiRepo.worktreeCreate'>>>

/** multiRepo.worktreeCreate response value. */
export const multiRepoWorktreeCreateValueSchema = z.object({
  path: z.string().min(1),
}) satisfies z.ZodType<Wire<ResponseValue<'multiRepo.worktreeCreate'>>>

/** multiRepo.worktreeRemove request payload. */
export const multiRepoWorktreeRemoveRequestSchema = z.object({
  repoPath: z.string().min(1),
  name: z.string().min(1),
}) satisfies z.ZodType<Wire<RequestPayload<'multiRepo.worktreeRemove'>>>

/** multiRepo.worktreeRemove response value (empty). */
export const multiRepoWorktreeRemoveValueSchema = z.object({}) satisfies z.ZodType<Wire<ResponseValue<'multiRepo.worktreeRemove'>>>

/** multiRepo.worktreeList request payload. */
export const multiRepoWorktreeListRequestSchema = z.object({
  repoPath: z.string().min(1),
}) satisfies z.ZodType<Wire<RequestPayload<'multiRepo.worktreeList'>>>

/** multiRepo.worktreeList response value. */
export const multiRepoWorktreeListValueSchema = z.object({
  worktrees: z.array(multiRepoWorktreeViewSchema),
}) satisfies z.ZodType<Wire<ResponseValue<'multiRepo.worktreeList'>>>
