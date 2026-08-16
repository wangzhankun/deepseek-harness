/**
 * Package-owned invariant companion for `@deepseek-ai/dsh-multi-repo-client-runtime`.
 * @module @deepseek-ai/dsh-multi-repo-client-runtime/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-multi-repo-client-runtime'

/** Cordis companion plugin name. */
export const name = 'multi-repo-client-runtime-invariant'
/** Service required before the companion can register. */
export const inject = ['invariants']

/**
 * No runtime invariant: this package owns one plain-data snapshot and a set of
 * unary RPC call methods; it declares no event stream and mutates no durable
 * host state. The manager's snapshot is a cache of the host's `multiRepo.*`
 * responses, so the host's own invariants own the source of truth.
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
