/**
 * Package-owned invariant companion for `@deepseek-ai/dsh-multi-repo-host`.
 * @module @deepseek-ai/dsh-multi-repo-host/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-multi-repo-host'

/** Cordis companion plugin name. */
export const name = 'multi-repo-host-invariant'
/** Service required before the companion can register. */
export const inject = ['invariants']

/**
 * No runtime invariant: this bundle mounts the multi-repo host services
 * (`ctx.multiRepoWorkspaces`, `ctx.worktrees`, which own their own companions)
 * and the wave-only `multi-repo` tool (which owns its own no-op companion). It
 * registers one system-prompt section and holds no mutable relation to audit.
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
