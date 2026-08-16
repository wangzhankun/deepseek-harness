/**
 * Package-owned invariant companion for `@deepseek-ai/dsh-tool-multi-repo`.
 * @module @deepseek-ai/dsh-tool-multi-repo/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-tool-multi-repo'

/** Cordis companion plugin name. */
export const name = 'tool-multi-repo-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: this tool owns no independent event stream. It reuses
 * the `tool-workflow/*` durable run record (the workflow engine owns those
 * events and their invariant); the plan and contract are captured in the
 * tool-call args, and the workspace (repos, contract location, identity) is
 * owned by `ctx.multiRepoWorkspaces` — not in events this package declares.
 */
const install: InvariantInstaller = () => {}

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
