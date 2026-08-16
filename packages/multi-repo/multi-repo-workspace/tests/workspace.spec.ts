import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { DomainChanged } from '@deepseek-ai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import MultiRepoWorkspaceRegistry, { MultiRepoWorkspaceId } from '../src/index.ts'
import type { MultiRepoWorkspaceDomainState, MultiRepoWorkspaceRecord } from '../src/index.ts'

interface HarnessOptions {
  pool?: MemoryMediaPool
}

/** Pre-seed a memory pool with stored records and domain global state. */
function storedPool(
  entries: Array<[string, MultiRepoWorkspaceRecord]>,
  state: MultiRepoWorkspaceDomainState,
): MemoryMediaPool {
  const pool = new MemoryMediaPool()
  pool.versions.set('multirepo', 1)
  pool.media.set('multirepo', {
    tables: new Map([['workspaces', new Map<string, unknown>(entries)]]),
    global: state,
  })
  return pool
}

/** Boot the real storage/domain/registry composition over an in-memory backend. */
async function harness(options: HarnessOptions = {}) {
  const pool = options.pool ?? new MemoryMediaPool()
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)

  const changes: DomainChanged[] = []
  ctx.on('domain/changed', (change) => { changes.push(change) })
  const fiber = await ctx.plugin(MultiRepoWorkspaceRegistry)
  const initChanges = [...changes]
  changes.length = 0
  return {
    ctx,
    fiber,
    registry: ctx.multiRepoWorkspaces,
    changes,
    initChanges,
    async dispose() { await fiber.dispose() },
  }
}

const REPO = { id: 'api', path: '/repos/api', role: 'api' }

describe('MultiRepoWorkspaceRegistry', () => {
  let h: Awaited<ReturnType<typeof harness>>
  afterEach(async () => { await h.dispose() })

  it('creates a workspace with no repos and prepends it to the order', async () => {
    h = await harness()
    const ws = await h.registry.create('fleet')
    expect(ws.title).toBe('fleet')
    expect(ws.repos).toEqual([])
    expect(ws.contract).toBeNull()
    expect(ws.identity).toBeNull()
    expect(h.registry.list().map(w => w.title)).toEqual(['fleet'])
    const again = await h.registry.create('second')
    expect(h.registry.list().map(w => w.id)).toEqual([again.id, ws.id])
  })

  it('rejects an empty title', async () => {
    h = await harness()
    await expect(h.registry.create('   ')).rejects.toThrow('title must be a non-empty string')
  })

  it('adds, replaces, and removes repos by id', async () => {
    h = await harness()
    const ws = await h.registry.create('fleet')
    await ws.setRepo(REPO)
    await ws.setRepo({ id: 'client', path: '/repos/client', role: 'client' })
    expect(ws.repos.map(r => r.id)).toEqual(['api', 'client'])
    // Replace by id keeps position, updates path/role.
    await ws.setRepo({ id: 'api', path: '/repos/api-v2', role: 'api-v2' })
    const api = ws.repos.find(r => r.id === 'api')
    expect(api?.path).toBe('/repos/api-v2')
    expect(api?.role).toBe('api-v2')
    expect(ws.repos.map(r => r.id)).toEqual(['api', 'client'])
    // Remove.
    await ws.removeRepo('client')
    expect(ws.repos.map(r => r.id)).toEqual(['api'])
    // Removing an unknown id is idempotent.
    await ws.removeRepo('ghost')
    expect(ws.repos.map(r => r.id)).toEqual(['api'])
  })

  it('removing the contract host repo clears the contract location', async () => {
    h = await harness()
    const ws = await h.registry.create('fleet')
    await ws.setRepo(REPO)
    await ws.setRepo({ id: 'client', path: '/repos/client', role: 'client' })
    await ws.setContract({ repoId: 'api', path: 'contract.yaml' })
    expect(ws.contract).toEqual({ repoId: 'api', path: 'contract.yaml' })
    await ws.removeRepo('api')
    expect(ws.contract).toBeNull()
  })

  it('setContract rejects a repoId not in the workspace', async () => {
    h = await harness()
    const ws = await h.registry.create('fleet')
    await expect(ws.setContract({ repoId: 'ghost', path: 'c.yaml' }))
      .rejects.toThrow("not registered in workspace 'fleet'")
    // Clearing is always valid.
    await ws.setContract(null)
    expect(ws.contract).toBeNull()
  })

  it('sets and clears the git identity', async () => {
    h = await harness()
    const ws = await h.registry.create('fleet')
    await ws.setIdentity({ name: 'snap', email: 'snap@example.com' })
    expect(ws.identity).toEqual({ name: 'snap', email: 'snap@example.com' })
    await ws.setIdentity(null)
    expect(ws.identity).toBeNull()
  })

  it('setTitle rewrites the title durably', async () => {
    h = await harness()
    const ws = await h.registry.create('fleet')
    await ws.setTitle('armada')
    expect(ws.title).toBe('armada')
    expect(h.registry.get(ws.id)?.title).toBe('armada')
  })

  it('get returns undefined for an unknown id and delete is idempotent for one', async () => {
    h = await harness()
    const ghost = MultiRepoWorkspaceId('does-not-exist')
    expect(h.registry.get(ghost)).toBeUndefined()
    await expect(h.registry.delete(ghost)).resolves.toBe(false)
  })

  it('list fails loud if the entity cache and durable order are externally diverged', async () => {
    h = await harness()
    const ws = await h.registry.create('fleet')
    const internals = h.registry as unknown as { entities: Map<MultiRepoWorkspaceId, unknown> }
    internals.entities.delete(ws.id)
    expect(() => h.registry.list()).toThrow('references missing workspace')
  })

  it('deletes a workspace and drops it from the order', async () => {
    h = await harness()
    const ws = await h.registry.create('fleet')
    expect(await h.registry.delete(ws.id)).toBe(true)
    expect(h.registry.get(ws.id)).toBeUndefined()
    expect(h.registry.list()).toEqual([])
  })

  it('reorders workspaces with insertBefore', async () => {
    h = await harness()
    const a = await h.registry.create('a')
    const b = await h.registry.create('b')
    const c = await h.registry.create('c')
    expect(h.registry.list().map(w => w.id)).toEqual([c.id, b.id, a.id])
    await h.registry.insertBefore(a.id, b.id)
    expect(h.registry.list().map(w => w.id)).toEqual([c.id, a.id, b.id])
    // Append without anchor.
    await h.registry.insertBefore(c.id)
    expect(h.registry.list().map(w => w.id)).toEqual([a.id, b.id, c.id])
    // Anchoring a workspace before itself is a no-op.
    await h.registry.insertBefore(a.id, a.id)
    expect(h.registry.list().map(w => w.id)).toEqual([a.id, b.id, c.id])
    // Moving a workspace to append (its current position) is a no-op too.
    await h.registry.insertBefore(c.id)
    expect(h.registry.list().map(w => w.id)).toEqual([a.id, b.id, c.id])
  })

  it('insertBefore rejects an unknown source or anchor', async () => {
    h = await harness()
    await h.registry.create('a')
    const ghost = MultiRepoWorkspaceId('ghost')
    await expect(h.registry.insertBefore(ghost)).rejects.toThrow('cannot operate on unknown multi-repo workspace')
    const a = h.registry.list()[0]!
    await expect(h.registry.insertBefore(a.id, ghost)).rejects.toThrow('cannot operate on unknown multi-repo workspace')
  })

  it('survives a restart: records persist and the cache rebuilds', async () => {
    h = await harness()
    const ws = await h.registry.create('fleet')
    await ws.setRepo(REPO)
    await ws.setContract({ repoId: 'api', path: 'contract.yaml' })
    await ws.setIdentity({ name: 'snap', email: 'snap@example.com' })
    const ctx = h.ctx
    await h.dispose()
    // A fresh registry over the same storage domain sees the persisted record.
    const fiber = await ctx.plugin(MultiRepoWorkspaceRegistry)
    try {
      const registry = ctx.multiRepoWorkspaces
      expect(registry.list().map(w => w.title)).toEqual(['fleet'])
      const restored = registry.get(ws.id)!
      expect(restored.repos).toEqual([REPO])
      expect(restored.contract).toEqual({ repoId: 'api', path: 'contract.yaml' })
      expect(restored.identity).toEqual({ name: 'snap', email: 'snap@example.com' })
    } finally {
      await fiber.dispose()
    }
  })

  it('validates stored state: rejects a duplicate repo id on reload', async () => {
    const id = MultiRepoWorkspaceId('00000000-0000-4000-8000-000000000001')
    const now = '2026-08-16T00:00:00.000Z'
    const record: MultiRepoWorkspaceRecord = {
      title: 'fleet',
      repos: [REPO, REPO],
      contract: null,
      identity: null,
      createdAt: now,
      updatedAt: now,
    }
    const pool = storedPool(
      [[id, record]],
      { initialized: true, workspaceIds: [id] },
    )
    // validateStoredState must fail loud on the duplicate repo id before the cache rebuilds.
    await expect(harness({ pool })).rejects.toThrow("duplicate repo id 'api'")
  })

  it('validates stored state: rejects a contract repoId not in the repos set', async () => {
    const id = MultiRepoWorkspaceId('00000000-0000-4000-8000-000000000002')
    const now = '2026-08-16T00:00:00.000Z'
    const record: MultiRepoWorkspaceRecord = {
      title: 'fleet',
      repos: [REPO],
      contract: { repoId: 'ghost', path: 'c.yaml' },
      identity: null,
      createdAt: now,
      updatedAt: now,
    }
    const pool = storedPool([[id, record]], { initialized: true, workspaceIds: [id] })
    await expect(harness({ pool })).rejects.toThrow("contract repoId 'ghost' is not a registered repo")
  })

  it('validates stored state: rejects an order entry missing from the table', async () => {
    const now = '2026-08-16T00:00:00.000Z'
    const present = MultiRepoWorkspaceId('00000000-0000-4000-8000-000000000003')
    const record: MultiRepoWorkspaceRecord = {
      title: 'fleet', repos: [], contract: null, identity: null, createdAt: now, updatedAt: now,
    }
    const ghost = MultiRepoWorkspaceId('00000000-0000-4000-8000-000000000004')
    const pool = storedPool([[present, record]], { initialized: true, workspaceIds: [present, ghost] })
    await expect(harness({ pool })).rejects.toThrow('registry order references missing workspace')
  })

  it('emits domain/changed for create, mutate, and delete', async () => {
    h = await harness()
    const ws = await h.registry.create('fleet')
    await ws.setRepo(REPO)
    await h.registry.delete(ws.id)
    const ops = h.changes.map(c => c.operation)
    expect(ops).toContain('put')
    expect(ops).toContain('deleted')
  })
})
