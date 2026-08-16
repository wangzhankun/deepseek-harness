/**
 * Multi-repo host bundle runtime plugin. Mounted by `dsh --profile web --patch`
 * over the `web` profile; the bundle patch inserts the multi-repo workspace
 * host services (`ctx.multiRepoWorkspaces`, `ctx.worktrees`) and the wave-only
 * `multi-repo` tool. This runtime plugin registers the system-prompt guidance
 * that frames multi-repo orchestration for the main agent the user drives.
 *
 * The workspace CRUD and the main-agent task-boot RPC land on the api-proxy
 * host; the browser UI ships in `@deepseek-ai/dsh-multi-repo-client`.
 *
 * @module @deepseek-ai/dsh-multi-repo-host
 */

import type { Context } from '@deepseek-ai/cordis'
// Declaration merge only: makes ctx.systemPrompt visible for section registration.
import type {} from '@deepseek-ai/dsh-system-prompt'

export const name = 'multi-repo-host'
export const inject = ['systemPrompt']

/**
 * Register the multi-repo host guidance section.
 * @param ctx - Cordis context carrying the system-prompt service.
 * @returns the registered section's disposer after setup succeeds.
 */
export function apply(ctx: Context): Promise<() => void> {
  return Promise.resolve(ctx.systemPrompt.section({
    name: 'bundle:multi-repo-host',
    order: 118,
    text: 'When the user drives a multi-repo task through the multi-repo workspace UI, you are the main agent for that task. Inspect the workspace\'s repos with the `multi-repo` tool (action "inspect"), draft the cross-repo plan plus a frozen contract, and call `multi-repo` (action "run") with a worktree name to fan out per-repo implementation in parallel. The wave order, contract, and retry policy are fixed; you supply the design (plan, contract, assignments) only. Each repo runs in its own worktree and commits there; the user opens PRs manually.',
  }))
}

export default { name, inject, apply }
