import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { MultiRepoWorkspaceRegistry } from '@deepseek-ai/dsh-multi-repo-workspace'
import WorktreeService from '@deepseek-ai/dsh-multi-repo-workspace/src/worktree.ts'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import UserQuestionService from '@deepseek-ai/dsh-user-questions'
import type { RpcRequest, RpcResponse } from '@deepseek-ai/dsh-host-apiproxy/api/rpc'
import { RpcId } from '@deepseek-ai/dsh-host-apiproxy/api/rpc'
import { createApiProxy } from '@deepseek-ai/dsh-host-apiproxy'
import { multiRepoCreateRequestSchema } from '@deepseek-ai/dsh-host-apiproxy/api/multi-repo.schema'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'

let nextRpc = 1

function request<P>(payload: P): RpcRequest<P> {
  return { rpcId: RpcId(`multi-repo-${String(nextRpc++)}`), payload }
}

function expectOk<T>(response: RpcResponse<T>): T {
  expect(response.result.ok).toBe(true)
  if (!response.result.ok) throw new Error('unreachable')
  return response.result.value
}

function expectErr<T>(response: RpcResponse<T>): string {
  expect(response.result.ok).toBe(false)
  if (response.result.ok) throw new Error('unreachable')
  return response.result.error.code
}

/** Compose the API over real Storage, Domain, MultiRepoWorkspace, and Worktree services. */
async function harness() {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const storageDomain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', storageDomain)
  ctx.provide('storageDomain', storageDomain)
  await ctx.plugin(MultiRepoWorkspaceRegistry)
  await ctx.plugin(UserQuestionService)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(WorktreeService)
  const api = createApiProxy(ctx, {
    defaultModelSelection: () => ({ provider: 'test', model: 'test-model' }),
    cwd: process.cwd(),
  })
  return { ctx, api }
}

/** Create a real git repo at a temp dir with one initial commit. */
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-apiproxy-multirepo-'))
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' })
  spawnSync('git', ['config', 'user.name', 'test'], { cwd: dir, stdio: 'ignore' })
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  spawnSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return realpathSync.native(dir)
}

const REPO = { repoId: 'api', path: '/repos/api', role: 'api' }

describe('multiRepo.* RPC namespace', () => {
  let repos: string[] = []
  afterEach(() => {
    for (const repo of repos) {
      spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', join(repo, '.dsh-worktrees', 'task-a')], { stdio: 'ignore' })
      rmSync(repo, { recursive: true, force: true })
    }
    repos = []
  })
  it('creates, lists, and deletes a workspace', async () => {
    const { api } = await harness()
    expect(expectOk(await api.multiRepo.list(request({})))).toEqual({ items: [] })
    const created = expectOk(await api.multiRepo.create(request({ title: 'fleet' })))
    expect(created.workspace.title).toBe('fleet')
    expect(created.workspace.repos).toEqual([])
    const listed = expectOk(await api.multiRepo.list(request({})))
    expect(listed.items.map(w => w.title)).toEqual(['fleet'])
    const deleted = expectOk(await api.multiRepo.delete(request({ workspaceId: created.workspace.workspaceId })))
    expect(deleted).toEqual({ deleted: true })
    expectErr(await api.multiRepo.delete(request({ workspaceId: created.workspace.workspaceId })))
  })

  it('rejects an unknown workspace', async () => {
    const { api } = await harness()
    const code = expectErr(await api.multiRepo.setRepo(request({ workspaceId: '00000000-0000-4000-8000-000000000099' as never, repo: REPO })))
    expect(code).toBe('multi-repo-workspace-not-found')
  })

  it('rejects a blank title at create (schema refine)', () => {
    // The request schema's refine rejects a blank title before the RPC reaches the registry.
    const parsed = multiRepoCreateRequestSchema.safeParse({ title: '   ' })
    expect(parsed.success).toBe(false)
    const ok = multiRepoCreateRequestSchema.safeParse({ title: 'fleet' })
    expect(ok.success).toBe(true)
  })

  it('adds, replaces, and removes repos', async () => {
    const { api } = await harness()
    const ws = expectOk(await api.multiRepo.create(request({ title: 'fleet' }))).workspace
    expectOk(await api.multiRepo.setRepo(request({ workspaceId: ws.workspaceId, repo: REPO })))
    let view = expectOk(await api.multiRepo.setRepo(request({ workspaceId: ws.workspaceId, repo: { repoId: 'client', path: '/repos/client', role: 'client' } }))).workspace
    expect(view.repos.map(r => r.repoId)).toEqual(['api', 'client'])
    view = expectOk(await api.multiRepo.removeRepo(request({ workspaceId: ws.workspaceId, repoId: 'client' }))).workspace
    expect(view.repos.map(r => r.repoId)).toEqual(['api'])
  })

  it('setContract and removeRepo clearing the contract', async () => {
    const { api } = await harness()
    const ws = expectOk(await api.multiRepo.create(request({ title: 'fleet' }))).workspace
    await api.multiRepo.setRepo(request({ workspaceId: ws.workspaceId, repo: REPO }))
    await api.multiRepo.setRepo(request({ workspaceId: ws.workspaceId, repo: { repoId: 'client', path: '/repos/client', role: 'client' } }))
    const set = expectOk(await api.multiRepo.setContract(request({ workspaceId: ws.workspaceId, location: { repoId: 'api', path: 'contract.yaml' } }))).workspace
    expect(set.contract).toEqual({ repoId: 'api', path: 'contract.yaml' })
    const cleared = expectOk(await api.multiRepo.setContract(request({ workspaceId: ws.workspaceId, location: null }))).workspace
    expect(cleared.contract).toBeNull()
    await api.multiRepo.setContract(request({ workspaceId: ws.workspaceId, location: { repoId: 'api', path: 'contract.yaml' } }))
    const removedHost = expectOk(await api.multiRepo.removeRepo(request({ workspaceId: ws.workspaceId, repoId: 'api' }))).workspace
    expect(removedHost.contract).toBeNull()
  })

  it('setContract rejects an unknown repoId', async () => {
    const { api } = await harness()
    const ws = expectOk(await api.multiRepo.create(request({ title: 'fleet' }))).workspace
    await api.multiRepo.setRepo(request({ workspaceId: ws.workspaceId, repo: REPO }))
    const code = expectErr(await api.multiRepo.setContract(request({ workspaceId: ws.workspaceId, location: { repoId: 'ghost', path: 'c.yaml' } })))
    expect(code).toBe('multi-repo-invalid-contract')
  })

  it('sets and clears the git identity', async () => {
    const { api } = await harness()
    const ws = expectOk(await api.multiRepo.create(request({ title: 'fleet' }))).workspace
    const set = expectOk(await api.multiRepo.setIdentity(request({ workspaceId: ws.workspaceId, identity: { name: 'snap', email: 'snap@example.com' } }))).workspace
    expect(set.identity).toEqual({ name: 'snap', email: 'snap@example.com' })
    const cleared = expectOk(await api.multiRepo.setIdentity(request({ workspaceId: ws.workspaceId, identity: null }))).workspace
    expect(cleared.identity).toBeNull()
  })

  it('worktree create/remove/list over a real git repo', async () => {
    const { api } = await harness()
    const repoPath = makeRepo(); repos.push(repoPath)
    const created = expectOk(await api.multiRepo.worktreeCreate(request({ repoPath, name: 'task-a' })))
    expect(created.path).toContain('.dsh-worktrees/task-a')
    const listed = expectOk(await api.multiRepo.worktreeList(request({ repoPath })))
    expect(listed.worktrees.some(w => w.path === created.path)).toBe(true)
    expectOk(await api.multiRepo.worktreeRemove(request({ repoPath, name: 'task-a' })))
    const after = expectOk(await api.multiRepo.worktreeList(request({ repoPath })))
    expect(after.worktrees.some(w => w.path === created.path)).toBe(false)
  })

  it('worktreeCreate rejects a non-repo path', async () => {
    const { api } = await harness()
    const dir = mkdtempSync(join(tmpdir(), 'dsh-multirepo-notrepo-')); repos.push(dir)
    const code = expectErr(await api.multiRepo.worktreeCreate(request({ repoPath: dir, name: 'task-b' })))
    expect(code).toBe('multi-repo-worktree-failed')
  })

  it('rejects workspace mutations when the multi-repo service is absent', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'test', model: 'test-model' }),
      cwd: process.cwd(),
    })
    const code = expectErr(await api.multiRepo.list(request({})))
    expect(code).toBe('multi-repo-unavailable')
  })
})
