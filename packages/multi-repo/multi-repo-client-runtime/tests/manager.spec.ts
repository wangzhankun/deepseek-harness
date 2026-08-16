import { describe, expect, it } from 'vitest'
import type { IApiClient, RpcError, RpcResponse } from '@deepseek-ai/dsh-api-remotes/client'
import { RpcId } from '@deepseek-ai/dsh-client-connection/client'
import type { MultiRepoWorkspaceView, MultiRepoWorktreeView } from '../src/types.ts'
import { MultiRepoManager } from '../src/manager.ts'

function wsView(id: string, over: Partial<MultiRepoWorkspaceView> = {}): MultiRepoWorkspaceView {
  return {
    workspaceId: id as never,
    title: id,
    repos: [],
    contract: null,
    identity: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

function ok<T>(value: T): RpcResponse<T> {
  return { rpcId: RpcId(`fake-${Math.random().toString(36).slice(2)}`), result: { ok: true, value } }
}

function err<T>(error: RpcError): RpcResponse<T> {
  return { rpcId: RpcId(`fake-${Math.random().toString(36).slice(2)}`), result: { ok: false, error } }
}

/** Build an IApiClient whose multiRepo namespace is a spy recording calls. */
function mockApi(handlers: {
  list?: () => RpcResponse<{ items: MultiRepoWorkspaceView[] }>
  create?: (title: string) => RpcResponse<{ workspace: MultiRepoWorkspaceView }>
  delete?: (workspaceId: string) => RpcResponse<{ deleted: true }>
  setRepo?: (
    workspaceId: string,
    repo: { repoId: string; path: string; role: string },
  ) => RpcResponse<{ workspace: MultiRepoWorkspaceView }>
  removeRepo?: (workspaceId: string, repoId: string) => RpcResponse<{ workspace: MultiRepoWorkspaceView }>
  setContract?: (
    workspaceId: string,
    location: { repoId: string; path: string } | null,
  ) => RpcResponse<{ workspace: MultiRepoWorkspaceView }>
  setIdentity?: (
    workspaceId: string,
    identity: { name: string; email: string } | null,
  ) => RpcResponse<{ workspace: MultiRepoWorkspaceView }>
  worktreeCreate?: (repoPath: string, name: string) => RpcResponse<{ path: string }>
  worktreeRemove?: (repoPath: string, name: string) => RpcResponse<{}>
  worktreeList?: (repoPath: string) => RpcResponse<{ worktrees: MultiRepoWorktreeView[] }>
} = {}): IApiClient {
  const calls: string[] = []
  const noop = (): RpcResponse<never> => err({ code: 'internal', message: 'unhandled', details: {} })
  const api = {
    multiRepo: {
      list: () => (handlers.list ?? noop)(),
      create: (p: { title: string }) => (handlers.create ?? noop)(p.title),
      delete: (p: { workspaceId: string }) => (handlers.delete ?? noop)(p.workspaceId),
      setRepo: (p: { workspaceId: string; repo: { repoId: string; path: string; role: string } }) =>
        (handlers.setRepo ?? noop)(p.workspaceId, p.repo),
      removeRepo: (p: { workspaceId: string; repoId: string }) => (handlers.removeRepo ?? noop)(p.workspaceId, p.repoId),
      setContract: (p: { workspaceId: string; location: { repoId: string; path: string } | null }) =>
        (handlers.setContract ?? noop)(p.workspaceId, p.location),
      setIdentity: (p: { workspaceId: string; identity: { name: string; email: string } | null }) =>
        (handlers.setIdentity ?? noop)(p.workspaceId, p.identity),
      worktreeCreate: (p: { repoPath: string; name: string }) => (handlers.worktreeCreate ?? noop)(p.repoPath, p.name),
      worktreeRemove: (p: { repoPath: string; name: string }) => (handlers.worktreeRemove ?? noop)(p.repoPath, p.name),
      worktreeList: (p: { repoPath: string }) => (handlers.worktreeList ?? noop)(p.repoPath),
    },
  }
  void calls
  return api as unknown as IApiClient
}

describe('MultiRepoManager', () => {
  it('starts empty and subscribe fires on refresh', async () => {
    let items: readonly MultiRepoWorkspaceView[] = []
    const api = mockApi({ list: () => ok({ items: [wsView('a')] }) })
    const manager = new MultiRepoManager(api)
    const unsub = manager.subscribe((snapshot) => { items = snapshot.items })
    expect(manager.current.state).toBe('idle')
    await manager.refresh()
    expect(manager.current.state).toBe('idle')
    expect(items.map(w => w.title)).toEqual(['a'])
    unsub()
  })

  it('refresh sets error state on a list failure', async () => {
    const api = mockApi({ list: () => err({ code: 'internal', message: 'boom', details: {} }) })
    const manager = new MultiRepoManager(api)
    const snapshot = await manager.refresh()
    expect(snapshot.state).toBe('error')
    expect(snapshot.error?.code).toBe('internal')
  })

  it('refresh captures a generic Error and a non-Error thrown from list', async () => {
    const apiErr = mockApi({ list: () => { throw new Error('boom-err') } })
    const mErr = new MultiRepoManager(apiErr)
    const sErr = await mErr.refresh()
    expect(sErr.error?.code).toBe('internal')
    expect(sErr.error?.message).toBe('boom-err')
    const apiStr = mockApi({ list: () => { throw 'boom-str' } })
    const mStr = new MultiRepoManager(apiStr)
    const sStr = await mStr.refresh()
    expect(sStr.error?.code).toBe('internal')
    expect(sStr.error?.message).toBe('boom-str')
  })

  it('create and delete refresh the list', async () => {
    let listed = 0
    const api = mockApi({
      list: () => { listed += 1; return ok({ items: [wsView('a')] }) },
      create: title => ok({ workspace: wsView('a', { title }) }),
      delete: () => ok({ deleted: true }),
    })
    const manager = new MultiRepoManager(api)
    await manager.refresh()
    expect(listed).toBe(1)
    const created = await manager.create('fleet')
    expect(created.title).toBe('fleet')
    expect(listed).toBe(2)
    await manager.delete('a' as never)
    expect(listed).toBe(3)
  })

  it('setRepo upserts the workspace into the snapshot', async () => {
    const api = mockApi({
      setRepo: (workspaceId, repo) => ok({ workspace: wsView(workspaceId, { repos: [repo] }) }),
    })
    const manager = new MultiRepoManager(api)
    const view = await manager.setRepo('a' as never, { repoId: 'api', path: '/r', role: 'api' })
    expect(view.repos.map(r => r.repoId)).toEqual(['api'])
    expect(manager.current.items.some(w => w.workspaceId === ('a' as never))).toBe(true)
  })

  it('removeRepo, setContract, setIdentity return their workspace', async () => {
    const api = mockApi({
      removeRepo: workspaceId => ok({ workspace: wsView(workspaceId, { repos: [] }) }),
      setContract: workspaceId => ok({ workspace: wsView(workspaceId, { contract: { repoId: 'api', path: 'c.yaml' } }) }),
      setIdentity: workspaceId => ok({ workspace: wsView(workspaceId, { identity: { name: 'n', email: 'e' } }) }),
    })
    const manager = new MultiRepoManager(api)
    const removed = await manager.removeRepo('a' as never, 'api')
    expect(removed.repos).toEqual([])
    const contracted = await manager.setContract('a' as never, { repoId: 'api', path: 'c.yaml' })
    expect(contracted.contract).toEqual({ repoId: 'api', path: 'c.yaml' })
    const identitied = await manager.setIdentity('a' as never, { name: 'n', email: 'e' })
    expect(identitied.identity).toEqual({ name: 'n', email: 'e' })
    // The snapshot holds the last-upserted workspace (identity set).
    const view = manager.current.items[0]!
    expect(view.identity).toEqual({ name: 'n', email: 'e' })
  })

  it('worktree create/remove/list', async () => {
    const api = mockApi({
      worktreeCreate: () => ok({ path: '/repo/.dsh-worktrees/task-a' }),
      worktreeRemove: () => ok({}),
      worktreeList: () => ok({ worktrees: [{ path: '/repo/.dsh-worktrees/task-a', main: false, branch: 'task-a', head: 'abc' }] }),
    })
    const manager = new MultiRepoManager(api)
    const path = await manager.createWorktree('/repo', 'task-a')
    expect(path).toContain('task-a')
    await manager.removeWorktree('/repo', 'task-a')
    const list = await manager.listWorktrees('/repo')
    expect(list.map(w => w.branch)).toEqual(['task-a'])
  })

  it('throws on a mutation failure (does not upsert)', async () => {
    const api = mockApi({
      setRepo: () => err({ code: 'multi-repo-invalid-repo', message: 'bad repo', details: { workspaceId: 'a', repoId: 'x' } }),
    })
    const manager = new MultiRepoManager(api)
    await expect(manager.setRepo('a' as never, { repoId: 'x', path: '/r', role: 'r' })).rejects.toMatchObject({ error: { code: 'multi-repo-invalid-repo' } })
    expect(manager.current.items).toEqual([])
  })

  it('the unused-handler noop path rejects (covers the unhandled default)', async () => {
    const api = mockApi()
    const manager = new MultiRepoManager(api)
    await expect(manager.createWorktree('/repo', 'x')).rejects.toMatchObject({ error: { code: 'internal' } })
  })

  it('unsubscribe stops further notifications', async () => {
    // Capture only ready (idle) snapshots so the loading-state push does not count.
    const ready: MultiRepoWorkspaceView[][] = []
    const api = mockApi({ list: () => ok({ items: [wsView('a')] }) })
    const manager = new MultiRepoManager(api)
    const unsub = manager.subscribe((s) => { if (s.state === 'idle') ready.push([...s.items]) })
    await manager.refresh()
    unsub()
    await manager.refresh()
    expect(ready.length).toBe(1)
  })
})
