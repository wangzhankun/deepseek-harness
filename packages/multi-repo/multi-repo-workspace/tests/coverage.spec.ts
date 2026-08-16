import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import type { StorageBackend } from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { DomainChanged } from '@deepseek-ai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import InvariantRegistry from '@deepseek-ai/dsh-invariants'
import MultiRepoWorkspaceRegistry, { MultiRepoWorkspaceId } from '../src/index.ts'
import type { MultiRepoWorkspaceDomainState, MultiRepoWorkspaceRecord } from '../src/index.ts'
import * as MultiRepoWorkspaceInvariant from '../src/invariant.ts'
import { realpathNormalize } from '../src/paths.ts'
import { WORKTREE_DIR, parseWorktreeList } from '../src/worktree.ts'
import WorktreeService from '../src/worktree.ts'

const NOW = '2026-08-16T00:00:00.000Z'
const REPO = { id: 'api', path: '/repos/api', role: 'api' }

function record(overrides: Partial<MultiRepoWorkspaceRecord> = {}): MultiRepoWorkspaceRecord {
  return { title: 'fleet', repos: [], contract: null, identity: null, createdAt: NOW, updatedAt: NOW, ...overrides }
}

/** Backend wrapper that injects one selected write failure. */
function selectiveFailureBackend(
  pool: MemoryMediaPool,
  failure: { putAt?: number; deleteAt?: number; globalAt?: number | readonly number[] },
): StorageBackend {
  const inner = new MemoryStorageBackend(pool)
  let puts = 0
  let deletes = 0
  let globals = 0
  return {
    kv: {
      open: async (descriptor) => {
        const unit = await inner.kv.open(descriptor)
        return {
          loadAll: () => unit.loadAll(),
          putRecord: async (table, key, value) => {
            puts += 1
            if (puts === failure.putAt) throw new Error('selected put failure')
            await unit.putRecord(table, key, value)
          },
          deleteRecord: async (table, key) => {
            deletes += 1
            if (deletes === failure.deleteAt) throw new Error('selected delete failure')
            await unit.deleteRecord(table, key)
          },
          setGlobal: async (value) => {
            globals += 1
            const failAt = Array.isArray(failure.globalAt) ? failure.globalAt : [failure.globalAt]
            if (failAt.includes(globals)) throw new Error('selected global failure')
            await unit.setGlobal(value)
          },
          close: () => unit.close(),
        }
      },
    },
  } as StorageBackend
}

async function harness(pool?: MemoryMediaPool, backend?: StorageBackend) {
  const p = pool ?? new MemoryMediaPool()
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', backend ?? new MemoryStorageBackend(p))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  const fiber = await ctx.plugin(MultiRepoWorkspaceRegistry)
  return {
    ctx,
    fiber,
    registry: ctx.multiRepoWorkspaces,
    async dispose() { await fiber.dispose() },
  }
}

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

/** Capture a rejected promise's thrown value without vitest's error formatter. */
async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try { await promise; return new Error('promise unexpectedly resolved') }
  catch (error) { return error }
}

describe('MultiRepoWorkspaceRegistry rollback and recovery', () => {
  let h: Awaited<ReturnType<typeof harness>>
  afterEach(async () => { try { await h.dispose() } catch { /* already disposed in the test */ } })

  it('rolls back the pending marker and cache when the record write fails', async () => {
    const pool = new MemoryMediaPool()
    // create's setGlobal (pending marker) is global #1, then putRecord (#1) fails.
    const backend = selectiveFailureBackend(pool, { putAt: 1 })
    h = await harness(pool, backend)
    const thrown = await captureRejection(h.registry.create('fleet'))
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toContain('selected put failure')
    // The cache and order stayed clean after rollback.
    h = await harness(pool)
    expect(h.registry.list()).toEqual([])
  })

  it('reports a record write and pending-marker rollback failure together (AggregateError)', async () => {
    const pool = new MemoryMediaPool()
    // putRecord (#1) fails, then the rollback setGlobal (#2) also fails.
    const backend = selectiveFailureBackend(pool, { putAt: 1, globalAt: 2 })
    h = await harness(pool, backend)
    const thrown = await captureRejection(h.registry.create('fleet'))
    expect(thrown).toBeInstanceOf(AggregateError)
    h = await harness(new MemoryMediaPool())
  })

  it('rolls back the record when the order write fails', async () => {
    const pool = new MemoryMediaPool()
    // pending marker (#1) + record put (#1) succeed; the order setGlobal (#2) fails.
    const backend = selectiveFailureBackend(pool, { globalAt: 2 })
    h = await harness(pool, backend)
    const thrown = await captureRejection(h.registry.create('fleet'))
    expect((thrown as Error).message).toContain('selected global failure')
    h = await harness(pool)
    expect(h.registry.list()).toEqual([])
  })

  it('reports an order write and pending-marker rollback failure together (AggregateError)', async () => {
    const pool = new MemoryMediaPool()
    // order setGlobal (#2) fails, pending-marker rollback setGlobal (#3) fails too.
    const backend = selectiveFailureBackend(pool, { globalAt: [2, 3] })
    h = await harness(pool, backend)
    const thrown = await captureRejection(h.registry.create('fleet'))
    expect(thrown).toBeInstanceOf(AggregateError)
    h = await harness(new MemoryMediaPool())
  })

  it('recovers an interrupted delete on the next operation', async () => {
    // Seed a workspace whose pending mutation is a delete that never completed.
    const id = MultiRepoWorkspaceId('00000000-0000-4000-8000-000000000010')
    const pool = storedPool(
      [[id, record({ title: 'fleet', repos: [REPO] })]],
      { initialized: true, workspaceIds: [], pendingMutation: { operation: 'delete', workspaceId: id } },
    )
    // The pending delete is completed at startup (the orphan record is deleted).
    h = await harness(pool)
    expect(h.registry.list()).toEqual([])
  })

  it('fails loud when a pending create is still present in registry order', async () => {
    const id = MultiRepoWorkspaceId('00000000-0000-4000-8000-000000000011')
    const pool = storedPool(
      [[id, record()]],
      { initialized: true, workspaceIds: [id], pendingMutation: { operation: 'create', workspaceId: id } },
    )
    await expect(harness(pool)).rejects.toThrow('pending create workspace')
    h = await harness(new MemoryMediaPool())
  })

  it('a delete whose record write fails restores the entity and keeps it published', async () => {
    const pool = new MemoryMediaPool()
    h = await harness(pool)
    const ws = await h.registry.create('fleet')
    // delete: order setGlobal (#1) ok, deleteRecord (#1) fails, rollback setGlobal (#2) ok.
    const backend2 = selectiveFailureBackend(pool, { deleteAt: 1 })
    await h.dispose()
    h = await harness(pool, backend2)
    const thrown = await captureRejection(h.registry.delete(ws.id))
    expect((thrown as Error).message).toContain('selected delete failure')
    // The rollback restored the entity and prior order.
    expect(h.registry.get(ws.id)).toBeDefined()
  })

  it('keeps the failed deletion unpublished when record and order rollback both fail', async () => {
    const pool = new MemoryMediaPool()
    h = await harness(pool)
    const ws = await h.registry.create('fleet')
    // delete: order setGlobal (#1) ok, deleteRecord (#1) fails, rollback setGlobal (#2) fails.
    const backend2 = selectiveFailureBackend(pool, { deleteAt: 1, globalAt: 2 })
    await h.dispose()
    h = await harness(pool, backend2)
    const thrown = await captureRejection(h.registry.delete(ws.id))
    expect(thrown).toBeInstanceOf(AggregateError)
    expect(h.registry.get(ws.id)).toBeUndefined()
  })

  it('warns but succeeds when a delete cannot clear its pending marker', async () => {
    const pool = new MemoryMediaPool()
    h = await harness(pool)
    const ws = await h.registry.create('fleet')
    // delete: order marker setGlobal (#1) ok, deleteRecord (#1) ok, final clear-global (#2) fails.
    const backend2 = selectiveFailureBackend(pool, { globalAt: 2 })
    await h.dispose()
    h = await harness(pool, backend2)
    const warn = vi.spyOn(h.ctx.logger, 'warn').mockImplementation(() => {})
    expect(await h.registry.delete(ws.id)).toBe(true)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('rejects access before the registry has started', () => {
    const registry = new MultiRepoWorkspaceRegistry(new Context())
    expect(() => registry.list()).toThrow(/not started yet/)
    const internals = registry as unknown as { requireTable(): unknown; requireState(): unknown }
    expect(() => internals.requireTable()).toThrow(/not started yet/)
    expect(() => internals.requireState()).toThrow(/not started yet/)
  })

  it('list fails loud when registry order references a missing workspace', async () => {
    const present = MultiRepoWorkspaceId('00000000-0000-4000-8000-000000000020')
    const ghost = MultiRepoWorkspaceId('00000000-0000-4000-8000-000000000021')
    // initialized but the order names a workspace with no stored record.
    const pool = storedPool(
      [[present, record()]],
      { initialized: true, workspaceIds: [present, ghost] },
    )
    await expect(harness(pool)).rejects.toThrow('registry order references missing workspace')
    h = await harness(new MemoryMediaPool())
  })

  it('validateStoredState rejects a repeated workspace id in registry order', async () => {
    const id = MultiRepoWorkspaceId('00000000-0000-4000-8000-000000000022')
    const pool = storedPool([[id, record()]], { initialized: true, workspaceIds: [id, id] })
    await expect(harness(pool)).rejects.toThrow('registry order repeats workspace')
    h = await harness(new MemoryMediaPool())
  })

  it('validateStoredState rejects an orphan record absent from registry order', async () => {
    const owned = MultiRepoWorkspaceId('00000000-0000-4000-8000-000000000023')
    const orphan = MultiRepoWorkspaceId('00000000-0000-4000-8000-000000000024')
    const pool = storedPool(
      [[owned, record()], [orphan, record()]],
      { initialized: true, workspaceIds: [owned] },
    )
    await expect(harness(pool)).rejects.toThrow('absent from registry order')
    h = await harness(new MemoryMediaPool())
  })

  it('createTitled rolls back the cache when the pending marker write fails', async () => {
    const pool = new MemoryMediaPool()
    // The first setGlobal (pending marker) fails.
    const backend = selectiveFailureBackend(pool, { globalAt: 1 })
    h = await harness(pool, backend)
    const thrown = await captureRejection(h.registry.create('fleet'))
    expect((thrown as Error).message).toContain('selected global failure')
    h = await harness(pool)
    expect(h.registry.list()).toEqual([])
  })

  it('reports an order-write failure whose record rollback also fails (AggregateError)', async () => {
    const pool = new MemoryMediaPool()
    // order setGlobal (#2) fails; the rollback table.delete (#1) fails too.
    const backend = selectiveFailureBackend(pool, { globalAt: 2, deleteAt: 1 })
    h = await harness(pool, backend)
    const thrown = await captureRejection(h.registry.create('fleet'))
    expect(thrown).toBeInstanceOf(AggregateError)
    h = await harness(new MemoryMediaPool())
  })
})

describe('multi-repo workspace invariant companion', () => {
  /** Boot the invariant service plus the companion over a stubbed registry knowing exactly `ids`. */
  async function setup(ids: string[]): Promise<Context> {
    const ctx = new Context()
    await ctx.plugin(InvariantRegistry)
    ctx.provide('multiRepoWorkspaces', {
      get: (id: MultiRepoWorkspaceId) => (ids.includes(id) ? { id } : undefined),
    })
    await ctx.plugin(MultiRepoWorkspaceInvariant)
    return ctx
  }

  type ChangeLocation = Partial<Pick<DomainChanged, 'domain' | 'table' | 'key'>>

  const put = (overrides?: ChangeLocation): DomainChanged => ({
    domain: 'multirepo',
    table: 'workspaces',
    key: 'w1',
    operation: 'put',
    value: {},
    ...overrides,
  })

  const deleted = (overrides?: ChangeLocation): DomainChanged => ({
    domain: 'multirepo',
    table: 'workspaces',
    key: 'w1',
    operation: 'deleted',
    ...overrides,
  })

  it('accepts a put whose record has a cached entity and ignores foreign events', async () => {
    const ctx = await setup(['w1'])
    expect(() => { ctx.emit('domain/changed', put()) }).not.toThrow()
    // Other domains and tables are out of scope, whatever their shape.
    expect(() => { ctx.emit('domain/changed', put({ domain: 'other', key: 'missing' })) }).not.toThrow()
    expect(() => { ctx.emit('domain/changed', put({ table: 'other', key: 'missing' })) }).not.toThrow()
  })

  it('fails deletion while the registry still publishes the entity', async () => {
    const ctx = await setup(['w1'])
    expect(() => { ctx.emit('domain/changed', deleted()) }).toThrow(/cache still publishes/)
  })

  it('allows deletion after the registry removed the cache entry', async () => {
    const ctx = await setup([])
    expect(() => { ctx.emit('domain/changed', deleted()) }).not.toThrow()
  })

  it('fails a put whose record the registry cache does not hold', async () => {
    const ctx = await setup([])
    expect(() => { ctx.emit('domain/changed', put()) }).toThrow(/diverged/)
  })
})

describe('paths.realpathNormalize', () => {
  let dir: string
  afterEach(async () => { if (dir !== undefined) await rm(dir, { recursive: true, force: true }) })

  it('resolves symlinks, .., and trailing slashes to the canonical absolute path', async () => {
    dir = await mkdtemp(join(tmpdir(), 'mr-path-'))
    const canonical = await realpath(dir)
    expect(await realpathNormalize(dir)).toBe(canonical)
    // A subdirectory with a trailing slash collapses to the canonical child path.
    const sub = join(dir, 'child')
    await import('node:fs/promises').then(m => m.mkdir(sub))
    expect(await realpathNormalize(`${sub}/`)).toBe(await realpath(sub))
    expect(await realpathNormalize(`${dir}/child/..`)).toBe(canonical)
  })

  it('rejects a nonexistent path', async () => {
    await expect(realpathNormalize(join(tmpdir(), `does-not-exist-mr-${process.pid}`))).rejects.toThrow()
  })
})

describe('parseWorktreeList', () => {
  it('marks the first entry main in a normal repo and keeps the short branch name', () => {
    const list = parseWorktreeList([
      'worktree /repo/main',
      'HEAD deadbeef',
      'branch refs/heads/main',
      '',
      'worktree /repo/.dsh-worktrees/task-a',
      'HEAD deadbeef',
      'branch refs/heads/task-a',
      '',
    ].join('\n'))
    expect(list).toEqual([
      { path: '/repo/main', main: true, branch: 'main', head: 'deadbeef' },
      { path: '/repo/.dsh-worktrees/task-a', main: false, branch: 'task-a', head: 'deadbeef' },
    ])
  })

  it('marks no main checkout for a bare repo', () => {
    const list = parseWorktreeList([
      'worktree /repo',
      'bare',
      '',
      'worktree /repo/.dsh-worktrees/task-b',
      'HEAD cafebabe',
      'branch refs/heads/task-b',
      '',
    ].join('\n'))
    expect(list).toEqual([
      { path: '/repo', main: false, branch: null, head: null },
      { path: '/repo/.dsh-worktrees/task-b', main: false, branch: 'task-b', head: 'cafebabe' },
    ])
  })

  it('keeps a non-refs branch name verbatim and handles a trailing entry without a blank line', () => {
    const list = parseWorktreeList('worktree /repo\nHEAD abc123\nbranch local-branch')
    expect(list).toEqual([{ path: '/repo', main: true, branch: 'local-branch', head: 'abc123' }])
  })

  it('ignores unknown porcelain lines (e.g. detached) and leaves branch null', () => {
    const list = parseWorktreeList('worktree /repo\ndetached\nHEAD abc123')
    expect(list).toEqual([{ path: '/repo', main: true, branch: null, head: 'abc123' }])
  })

  it('returns empty for blank input', () => {
    expect(parseWorktreeList('')).toEqual([])
  })
})

describe('WorktreeService edge cases', () => {
  let repos: string[] = []
  afterEach(async () => { await Promise.all(repos.map(r => rm(r, { recursive: true, force: true }))); repos = [] })

  it('remove deletes the branch created for the worktree', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mr-wt-branch-')); repos.push(dir)
    spawnSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' })
    spawnSync('git', ['config', 'user.name', 't'], { cwd: dir, stdio: 'ignore' })
    spawnSync('git', ['config', 'user.email', 't@e.com'], { cwd: dir, stdio: 'ignore' })
    spawnSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
    const ctx = new Context()
    await ctx.plugin(Storage)
    const sf = (await import('@deepseek-ai/dsh-subprocess-local')).default
    const subFiber = await ctx.plugin(sf)
    const wtFiber = await ctx.plugin(WorktreeService)
    try {
      const path = await ctx.worktrees.create(dir, 'task-x')
      expect(await stat(path)).toBeDefined()
      await ctx.worktrees.remove(dir, 'task-x')
      // The branch is gone.
      const branches = spawnSync('git', ['-C', dir, 'branch', '--list', 'task-x']).stdout.toString()
      expect(branches.trim()).toBe('')
      // The worktree dir is removed.
      await expect(stat(join(dir, WORKTREE_DIR, 'task-x'))).rejects.toThrow()
    } finally {
      await wtFiber.dispose()
      await subFiber.dispose()
    }
  })

  it('create fails loud on a nonzero git exit (not a repo)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mr-wt-notrepo-')); repos.push(dir)
    const ctx = new Context()
    await ctx.plugin(Storage)
    const sf = (await import('@deepseek-ai/dsh-subprocess-local')).default
    const subFiber = await ctx.plugin(sf)
    const wtFiber = await ctx.plugin(WorktreeService)
    try {
      await expect(ctx.worktrees.create(dir, 'task-y')).rejects.toThrow('git failed')
    } finally {
      await wtFiber.dispose()
      await subFiber.dispose()
    }
  })

  it('create surfaces a spawn-time failure from the subprocess service', async () => {
    const ctx = new Context()
    await ctx.plugin(Storage)
    ctx.provide('subprocess', {
      spawn: () => { throw new Error('spawn refused') },
    })
    const wtFiber = await ctx.plugin(WorktreeService)
    try {
      await expect(ctx.worktrees.create('/repo', 'task-z')).rejects.toThrow('could not start git')
    } finally {
      await wtFiber.dispose()
    }
  })

  it('create surfaces a done-time failure when the process never settles', async () => {
    const ctx = new Context()
    await ctx.plugin(Storage)
    ctx.provide('subprocess', {
      spawn: () => ({
        done: Promise.reject(new Error('done rejected')),
        collected: { stdout: { readFrom: () => ({ text: '' }) }, stderr: { readFrom: () => ({ text: '' }) } },
      }),
    })
    const wtFiber = await ctx.plugin(WorktreeService)
    try {
      await expect(ctx.worktrees.create('/repo', 'task-d')).rejects.toThrow('failed to spawn')
    } finally {
      await wtFiber.dispose()
    }
  })

  it('create surfaces a missing-collected-output failure', async () => {
    const ctx = new Context()
    await ctx.plugin(Storage)
    ctx.provide('subprocess', {
      spawn: () => ({
        done: Promise.resolve({ exitCode: 0, signal: null }),
        collected: { stdout: undefined, stderr: undefined },
      }),
    })
    const wtFiber = await ctx.plugin(WorktreeService)
    try {
      await expect(ctx.worktrees.create('/repo', 'task-o')).rejects.toThrow('no collected output')
    } finally {
      await wtFiber.dispose()
    }
  })
})

describe('entity getters and no-op mutations', () => {
  let h: Awaited<ReturnType<typeof harness>>
  afterEach(async () => { await h.dispose() })

  it('exposes createdAt/updatedAt and no-ops on idempotent removes', async () => {
    h = await harness()
    const ws = await h.registry.create('fleet')
    await ws.setRepo(REPO)
    expect(typeof ws.createdAt).toBe('string')
    expect(typeof ws.updatedAt).toBe('string')
    // Removing a repo not present is a no-op (no change event, no throw).
    await ws.removeRepo('ghost')
    // setTitle to the same value still writes (title is mutable display).
    await ws.setTitle('fleet')
    // setIdentity to the current value still writes.
    await ws.setIdentity(null)
    expect(ws.identity).toBeNull()
  })

  it('setContract to a value then to null, and removeRepo clearing contract, both persist', async () => {
    h = await harness()
    const ws = await h.registry.create('fleet')
    await ws.setRepo(REPO)
    await ws.setRepo({ id: 'client', path: '/repos/client', role: 'client' })
    await ws.setContract({ repoId: 'api', path: 'c.yaml' })
    expect(ws.contract).toEqual({ repoId: 'api', path: 'c.yaml' })
    await ws.setContract(null)
    expect(ws.contract).toBeNull()
    await ws.setContract({ repoId: 'client', path: 'c2.yaml' })
    // removing client clears it.
    await ws.removeRepo('client')
    expect(ws.contract).toBeNull()
  })
})
