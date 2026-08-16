import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import InvariantRegistry from '@deepseek-ai/dsh-invariants'
import type { IApiClient } from '@deepseek-ai/dsh-api-remotes/client'
import * as MultiRepoClientRuntime from '../src/index.ts'
import * as MultiRepoClientRuntimeInvariant from '../src/invariant.ts'

/** A minimal IApiClient stub providing only the multiRepo namespace. */
function stubApi(): IApiClient {
  return {
    multiRepo: {
      list: async () => ({ rpcId: '' as never, result: { ok: true, value: { items: [] } } }),
    },
  } as unknown as IApiClient
}

describe('@deepseek-ai/dsh-multi-repo-client-runtime plugin', () => {
  it('mounts a MultiRepoManager as ctx.multiRepo', async () => {
    const ctx = new Context()
    ;(ctx as unknown as { api: IApiClient }).api = stubApi()
    const dispose = await MultiRepoClientRuntime.apply(ctx)
    expect(ctx.multiRepo).toBeDefined()
    expect(typeof ctx.multiRepo.refresh).toBe('function')
    dispose()
  })

  it('declares the expected plugin shape', () => {
    expect(MultiRepoClientRuntime.name).toBe('multi-repo-client-runtime')
    expect(MultiRepoClientRuntime.inject).toEqual(['api'])
    expect(typeof MultiRepoClientRuntime.apply).toBe('function')
  })
})

describe('@deepseek-ai/dsh-multi-repo-client-runtime invariant companion', () => {
  it('registers a no-op companion under ctx.invariants (or rejects if already held by the global test)', async () => {
    const ctx = new Context()
    await ctx.plugin(InvariantRegistry)
    try {
      const dispose = await MultiRepoClientRuntimeInvariant.apply(ctx)
      expect(typeof dispose).toBe('function')
      dispose()
    } catch (error: unknown) {
      // The global test-invariants spec may have already registered this package's
      // companion in the same process; that is the expected "already registered" path.
      expect(String(error)).toContain('already registered')
    }
    await ctx.fiber.dispose()
  })

  it('declares the expected companion shape', () => {
    expect(MultiRepoClientRuntimeInvariant.name).toBe('multi-repo-client-runtime-invariant')
    expect(MultiRepoClientRuntimeInvariant.inject).toEqual(['invariants'])
  })
})
