/**
 * Package-owned invariant companion for `@deepseek-ai/dsh-multi-repo-workspace`.
 * @module @deepseek-ai/dsh-multi-repo-workspace/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'
import type { DomainChanged } from '@deepseek-ai/dsh-storage-domain'
import { MultiRepoWorkspaceId } from '@deepseek-ai/dsh-multi-repo-workspace'

const PACKAGE_NAME = '@deepseek-ai/dsh-multi-repo-workspace'

/** Cordis companion plugin name. */
export const name = 'multi-repo-workspace-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * Owned relationship: the registry's entity cache mirrors the multi-repo
 * workspace domain's durable table. Every `domain/changed` for the
 * `workspaces` table must name a record the cache already holds an entity for
 * (the registry caches before the durable put and mutates only through cached
 * entities). A delete is valid only after the registry has removed the entity
 * from its cache; deleting while the cache still publishes it proves a bypass.
 */
const install: InvariantInstaller = Object.assign(
  (ctx: Context, fail: (message: string) => never) => {
    ctx.on('domain/changed', (change: DomainChanged) => {
      if (change.domain !== 'multirepo' || change.table !== 'workspaces') return
      if (change.operation === 'deleted') {
        if (ctx.multiRepoWorkspaces.get(MultiRepoWorkspaceId(change.key)) !== undefined) {
          fail(
            `multi-repo workspace record '${change.key}' was deleted while the registry cache still `
            + 'publishes it — some write path bypassed ctx.multiRepoWorkspaces',
          )
        }
        return
      }
      if (ctx.multiRepoWorkspaces.get(MultiRepoWorkspaceId(change.key)) === undefined) {
        fail(
          `multi-repo workspace record '${change.key}' landed durably but the registry cache holds `
          + 'no entity for it — the cache and the domain table have diverged',
        )
      }
    })
  },
  { inject: ['multiRepoWorkspaces'] },
)

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
