import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { CallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SubagentRuntime, { type SubagentCapabilities, type SubagentProvider, type SubagentRun, type SubagentStartRequest } from '@deepseek-ai/dsh-subagent'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { MultiRepoWorkspaceRegistry } from '@deepseek-ai/dsh-multi-repo-workspace'
import WorktreeService from '@deepseek-ai/dsh-multi-repo-workspace/src/worktree.ts'
import { WorkflowEngine, WorkflowRunId } from '@deepseek-ai/dsh-workflow'
import type { WorkflowResult, WorkflowRun, WorkflowStartRequest } from '@deepseek-ai/dsh-workflow'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import * as toolMultiRepo from '../src/index.ts'

/** A workflow engine that records the start request, can fail start, and settles on demand. */
class StubEngine extends WorkflowEngine {
  requests: WorkflowStartRequest[] = []
  disposed = 0
  settle!: (result: WorkflowResult) => void
  startError: Error | undefined

  start(request: WorkflowStartRequest): WorkflowRun {
    if (this.startError !== undefined) throw this.startError
    this.requests.push(request)
    const result = new Promise<WorkflowResult>((resolve) => { this.settle = resolve })
    return {
      id: WorkflowRunId(`multi-repo-${this.requests.length}`),
      meta: request.meta,
      result,
      cancel: () => { this.settle({ value: null, stopReason: 'cancelled', agentsStarted: 0 }) },
      dispose: () => { this.disposed += 1; return Promise.resolve() },
    }
  }
}

class StubProvider implements SubagentProvider {
  readonly name = 'stub'
  readonly capabilities: SubagentCapabilities = { outputSchema: true, depthLimit: true, toolFilter: true, persona: true }
  readonly inheritsParentContext = false
  start(_request: SubagentStartRequest): Promise<SubagentRun> {
    throw new Error('StubProvider.start should not be reached: the workflow engine is stubbed')
  }
}

async function mount(config?: toolMultiRepo.Config) {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentRuntime)
  ctx.subagents.registerProvider(new StubProvider())
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(MultiRepoWorkspaceRegistry)
  await ctx.plugin(WorktreeService)
  await ctx.plugin(StubEngine)
  await ctx.plugin(toolMultiRepo, config ?? { subagentProvider: 'stub' })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  const parentHandle = await ctx.agents.create({
    sessionId: SessionId('multi-repo-parent'),
    agentOptions: { provider: 'mock', model: 'mock' },
  })
  return { ctx, engine: ctx.workflowEngine as StubEngine, parent: parentHandle.agent, fiber: parentHandle }
}

function execute(ctx: Context, args: unknown, agent: { id: unknown }): Promise<ToolExecutionResult> {
  return ctx.tools.execute({
    signal: new AbortController().signal,
    callId: CallId('multi-repo-call'),
    name: 'multi-repo',
    arguments: args,
    agent: agent as never,
  })
}

async function makeRepo(id: string, role: string): Promise<{ id: string; path: string; role: string }> {
  const dir = await mkdtemp(join(tmpdir(), `mr-cov-${id}-`))
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' })
  spawnSync('git', ['config', 'user.name', 'test'], { cwd: dir, stdio: 'ignore' })
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  await import('node:fs/promises').then(m => m.writeFile(join(dir, 'README.md'), `${id} repo\n`))
  spawnSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' })
  spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return { id, path: dir, role }
}

const RUN_BASE = {
  action: 'run',
  worktreeName: 'task',
  plan: 'Add a /health endpoint.',
  contract: { kind: 'openapi', content: 'paths:\n  /health:\n    get: {}\n' },
  repoAssignments: [{ repoId: 'api', task: 'Add the /health route.' }],
}

describe('dsh-tool-multi-repo config and presentation', () => {
  let repos: { id: string; path: string; role: string }[] = []
  afterEach(async () => {
    // Worktrees are git worktrees; remove them via git before rmtree, then clean dirs.
    for (const repo of repos) {
      spawnSync('git', ['-C', repo.path, 'worktree', 'remove', '--force', join(repo.path, '.dsh-worktrees', 'task')], { stdio: 'ignore' })
      spawnSync('git', ['-C', repo.path, 'branch', '-D', 'task'], { stdio: 'ignore' })
      await rm(repo.path, { recursive: true, force: true }).catch(() => {})
    }
    repos = []
  })

  /** Wait for the stub engine to have received a start, then settle the run. */
  async function settle(engine: StubEngine, value: unknown, stopReason: 'completed' | 'error' | 'cancelled' = 'completed', agentsStarted = 1, error?: string): Promise<void> {
    await vi.waitFor(() => { expect(engine.requests.length).toBe(1) })
    engine.settle({ value, stopReason, agentsStarted, ...(error === undefined ? {} : { error }) })
  }

  it('rejects invalid direct-apply config before touching injected services', () => {
    expect(() => { toolMultiRepo.apply(new Context(), { subagentProvider: ' ' }) }).toThrow('non-empty normalized')
    expect(() => { toolMultiRepo.apply(new Context(), { inspectMaxBytes: 0 }) }).toThrow('positive safe integer')
    expect(() => { toolMultiRepo.apply(new Context(), { subprocessGraceMs: 1.5 }) }).toThrow('positive safe integer')
    expect(() => { toolMultiRepo.apply(new Context(), { resultMaxChars: 0 }) }).toThrow('positive safe integer')
  })

  it('registers scoped guidance and pure replay-safe generic presentation', async () => {
    const { ctx } = await mount()
    const section = (await ctx.systemPrompt.assemble()).sections.find(candidate => candidate.name === 'tool:multi-repo')
    expect(section?.text).toContain('ONLY when the user asks for cross-repo coordinated work')
    const tool = ctx.tools.get('multi-repo')!
    expect(tool.description).toContain('per-repo worktrees')
    // presentCall requires a schema-valid args set (workspaceId is required).
    expect(tool.presentCall!({ action: 'inspect', workspaceId: 'w' })).toEqual({
      card: 'generic', title: 'multi-repo: inspect', rawInput: '(all repos)',
    })
    expect(tool.presentCall!({ action: 'inspect', workspaceId: 'w', repoIds: ['api'] })).toEqual({
      card: 'generic', title: 'multi-repo: inspect', rawInput: '["api"]',
    })
    expect(tool.presentCall!({ action: 'run', workspaceId: 'w', worktreeName: 't', plan: 'Do it.' })).toEqual({
      card: 'generic', title: 'multi-repo: run', rawInput: 'Do it.',
    })
    // A run call with no plan renders an empty rawInput (covers the ?? '' fallback).
    expect(tool.presentCall!({ action: 'run', workspaceId: 'w', worktreeName: 't' })).toEqual({
      card: 'generic', title: 'multi-repo: run', rawInput: '',
    })
    expect(tool.presentResult!({ action: 'run', workspaceId: 'w' }, { content: [], isError: false })).toEqual({ card: 'generic' })
    // A schema-invalid args set yields no presentation (replay-safe).
    expect(tool.presentCall!({ nope: true })).toBeUndefined()
  })

  it('renders the inspect result as the repos JSON', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const { ctx, parent } = await mount()
    const ws = await ctx.multiRepoWorkspaces.create('fleet')
    await ws.setRepo(api)
    const result = await execute(ctx, { action: 'inspect', workspaceId: ws.id }, parent)
    expect(result.isError).toBe(false)
    const text = (result.content[0] as { text: string }).text
    expect(text).toContain('"id": "api"')
    expect(text).toContain('"dirty": false')
    expect(text).toContain('README.md')
  })

  it('inspects a subset of repos by id and rejects an unknown repo id', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const client = await makeRepo('client', 'client'); repos.push(client)
    const { ctx, parent } = await mount()
    const ws = await ctx.multiRepoWorkspaces.create('fleet')
    await ws.setRepo(api)
    await ws.setRepo(client)
    const result = await execute(ctx, { action: 'inspect', workspaceId: ws.id, repoIds: ['client'] }, parent)
    expect(result.isError).toBe(false)
    expect((result.content[0] as { text: string }).text).toContain('"id": "client"')
    const bad = await execute(ctx, { action: 'inspect', workspaceId: ws.id, repoIds: ['ghost'] }, parent)
    expect(bad.isError).toBe(true)
  })

  it('maps a cancellation reason to a tool error', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const { ctx, engine, parent } = await mount()
    const ws = await ctx.multiRepoWorkspaces.create('fleet')
    await ws.setRepo(api)
    await ws.setContract({ repoId: 'api', path: 'contract.yaml' })
    const pending = execute(ctx, { ...RUN_BASE, workspaceId: ws.id }, parent)
    await settle(engine, null, 'cancelled', 0)
    const result = await pending
    expect(result.isError).toBe(true)
    expect((result.content[0] as { text: string }).text).toContain('multi-repo workflow was cancelled')
    expect(engine.disposed).toBe(1)
  })

  it('maps workflow error and cancellation reasons to tool errors and always disposes', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const { ctx, engine, parent } = await mount()
    const ws = await ctx.multiRepoWorkspaces.create('fleet')
    await ws.setRepo(api)
    await ws.setContract({ repoId: 'api', path: 'contract.yaml' })
    const pending = execute(ctx, { ...RUN_BASE, workspaceId: ws.id }, parent)
    await settle(engine, null, 'error', 0, 'script threw')
    const result = await pending
    expect(result.isError).toBe(true)
    expect((result.content[0] as { text: string }).text).toContain('multi-repo workflow failed: script threw')
    expect(engine.disposed).toBe(1)
  })

  it('maps an error with no message and a cancellation with a message', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    // Error with no `error` field → 'unknown error'.
    {
      const { ctx, engine, parent } = await mount()
      const ws = await ctx.multiRepoWorkspaces.create('fleet')
      await ws.setRepo(api)
      await ws.setContract({ repoId: 'api', path: 'contract.yaml' })
      const pending = execute(ctx, { ...RUN_BASE, workspaceId: ws.id }, parent)
      await settle(engine, null, 'error', 0)
      const result = await pending
      expect(result.isError).toBe(true)
      expect((result.content[0] as { text: string }).text).toContain('multi-repo workflow failed: unknown error')
    }
    // Cancellation with an `error` field → includes the parenthesized error.
    {
      const { ctx, engine, parent } = await mount()
      const ws = await ctx.multiRepoWorkspaces.create('fleet')
      await ws.setRepo(api)
      await ws.setContract({ repoId: 'api', path: 'contract.yaml' })
      const pending = execute(ctx, { ...RUN_BASE, workspaceId: ws.id }, parent)
      await settle(engine, null, 'cancelled', 0, 'aborted by user')
      const result = await pending
      expect(result.isError).toBe(true)
      expect((result.content[0] as { text: string }).text).toContain('multi-repo workflow was cancelled (aborted by user)')
    }
  })

  it('turns malformed fixed-workflow terminal values into errors', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const cases: { value: unknown; message: string }[] = [
      { value: null, message: 'malformed terminal result' },
      { value: { rounds: 'x' }, message: 'malformed terminal result' },
      { value: { rounds: -1, perRepo: [], failing: [] }, message: 'malformed terminal result' },
      { value: { rounds: 1, perRepo: [], failing: 'x' }, message: 'malformed terminal result' },
      { value: { rounds: 1, perRepo: [{}], failing: [] }, message: 'malformed perRepo entry at index 0' },
      { value: { rounds: 1, perRepo: [{ repoId: 'api', output: 'ok' }], failing: [{}] }, message: 'malformed failing entry at index 0' },
      { value: { rounds: 1, perRepo: [{ repoId: 'api', output: 'ok' }], failing: [{ repoId: 'api', passed: 'no', report: '' }] }, message: 'malformed failing entry at index 0' },
    ]
    for (const testCase of cases) {
      const { ctx, engine, parent } = await mount()
      const ws = await ctx.multiRepoWorkspaces.create('fleet')
      await ws.setRepo(api)
      await ws.setContract({ repoId: 'api', path: 'contract.yaml' })
      const pending = execute(ctx, { ...RUN_BASE, worktreeName: `task-${Math.random().toString(36).slice(2)}`, workspaceId: ws.id }, parent)
      await settle(engine, testCase.value, 'completed', 1)
      const result = await pending
      expect(result.isError).toBe(true)
      expect((result.content[0] as { text: string }).text).toContain(testCase.message)
    }
  })

  it('renders failing repos in the terminal summary', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const { ctx, engine, parent } = await mount({ subagentProvider: 'stub', resultMaxChars: 200 })
    const ws = await ctx.multiRepoWorkspaces.create('fleet')
    await ws.setRepo(api)
    await ws.setContract({ repoId: 'api', path: 'contract.yaml' })
    const pending = execute(ctx, { ...RUN_BASE, workspaceId: ws.id }, parent)
    await settle(engine, {
      rounds: 2,
      perRepo: [{ repoId: 'api', output: 'attempted' }],
      failing: [{ repoId: 'api', passed: false, report: 'typecheck failed' }],
    }, 'completed', 3)
    const result = await pending
    expect(result.isError).toBe(false)
    const text = (result.content[0] as { text: string }).text
    expect(text).toContain('settled after 2 rounds')
    expect(text).toContain('Still failing:')
    expect(text).toContain('api: typecheck failed')
  })

  it('bounds the terminal result text to resultMaxChars (cap below the truncation marker)', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const { ctx, engine, parent } = await mount({ subagentProvider: 'stub', resultMaxChars: 10 })
    const ws = await ctx.multiRepoWorkspaces.create('fleet')
    await ws.setRepo(api)
    await ws.setContract({ repoId: 'api', path: 'contract.yaml' })
    const pending = execute(ctx, { ...RUN_BASE, workspaceId: ws.id }, parent)
    await settle(engine, {
      rounds: 1,
      perRepo: [{ repoId: 'api', output: 'ok' }],
      failing: [{ repoId: 'api', passed: false, report: 'x'.repeat(500) }],
    }, 'completed', 1)
    const result = await pending
    const text = (result.content[0] as { text: string }).text
    // resultMaxChars is below the truncation marker's own length, so the marker itself is sliced to the cap.
    expect(text.length).toBeLessThanOrEqual(10)
  })

  it('bounds the terminal result text to resultMaxChars (cap above the truncation marker)', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const { ctx, engine, parent } = await mount({ subagentProvider: 'stub', resultMaxChars: 60 })
    const ws = await ctx.multiRepoWorkspaces.create('fleet')
    await ws.setRepo(api)
    await ws.setContract({ repoId: 'api', path: 'contract.yaml' })
    const pending = execute(ctx, { ...RUN_BASE, workspaceId: ws.id }, parent)
    await settle(engine, {
      rounds: 1,
      perRepo: [{ repoId: 'api', output: 'ok' }],
      failing: [{ repoId: 'api', passed: false, report: 'x'.repeat(500) }],
    }, 'completed', 1)
    const result = await pending
    const text = (result.content[0] as { text: string }).text
    expect(text.length).toBeLessThanOrEqual(60)
    expect(text).toContain('truncated')
  })

  it('rejects a missing worktreeName, an unknown action, and a missing workspaceId', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const { ctx, parent } = await mount()
    const ws = await ctx.multiRepoWorkspaces.create('fleet')
    await ws.setRepo(api)
    await ws.setContract({ repoId: 'api', path: 'contract.yaml' })
    const emptyWorktree = await execute(ctx, { ...RUN_BASE, worktreeName: '', workspaceId: ws.id }, parent)
    expect(emptyWorktree.isError).toBe(true)
    // A run with worktreeName omitted (the schema does not require it).
    const { worktreeName, ...withoutWorktree } = { ...RUN_BASE, workspaceId: ws.id }
    void worktreeName
    const noWorktree = await execute(ctx, withoutWorktree, parent)
    expect(noWorktree.isError).toBe(true)
    const badAction = await execute(ctx, { action: 'bogus', workspaceId: ws.id }, parent)
    expect(badAction.isError).toBe(true)
    const noWorkspace = await execute(ctx, { action: 'inspect', workspaceId: undefined as unknown as string }, parent)
    expect(noWorkspace.isError).toBe(true)
  })

  it('cancels the run when the parent signal is already aborted at start', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const { ctx, parent } = await mount()
    const ws = await ctx.multiRepoWorkspaces.create('fleet')
    await ws.setRepo(api)
    await ws.setContract({ repoId: 'api', path: 'contract.yaml' })
    const controller = new AbortController()
    controller.abort()
    const result = await ctx.tools.execute({
      signal: controller.signal, callId: CallId('aborted'), name: 'multi-repo',
      arguments: { ...RUN_BASE, workspaceId: ws.id }, agent: parent,
    })
    expect(result.isError).toBe(true)
  })

  it('rejects a run whose contract repo is no longer registered in the workspace', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const { ctx, parent } = await mount()
    const ws = await ctx.multiRepoWorkspaces.create('fleet')
    await ws.setRepo(api)
    await ws.setRepo({ id: 'client', path: '/repos/client', role: 'client' })
    await ws.setContract({ repoId: 'client', path: 'contract.yaml' })
    // Remove the contract host repo; the persisted contract now points at an unregistered repo.
    await ws.removeRepo('client')
    const result = await execute(ctx, { ...RUN_BASE, workspaceId: ws.id }, parent)
    expect(result.isError).toBe(true)
  })

  it('inspecting with no subprocess service fails loud', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    // Mount without the subprocess provider.
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(SubagentRuntime)
    ctx.subagents.registerProvider(new StubProvider())
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
    const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(MultiRepoWorkspaceRegistry)
    await ctx.plugin(WorktreeService)
    await ctx.plugin(StubEngine)
    await ctx.plugin(toolMultiRepo, { subagentProvider: 'stub' })
    ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
    const parentHandle = await ctx.agents.create({ sessionId: SessionId('p'), agentOptions: { provider: 'mock', model: 'mock' } })
    const ws = await ctx.multiRepoWorkspaces.create('fleet')
    await ws.setRepo(api)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal, callId: CallId('c'), name: 'multi-repo',
      arguments: { action: 'inspect', workspaceId: ws.id }, agent: parentHandle.agent,
    })
    expect(result.isError).toBe(true)
    expect((result.content[0] as { text: string }).text).toContain('needs the subprocess service')
  })
})
