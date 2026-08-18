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

/** A workflow engine that records the start request and settles on demand. */
class StubEngine extends WorkflowEngine {
  requests: WorkflowStartRequest[] = []
  disposed = 0
  settle!: (result: WorkflowResult) => void

  start(request: WorkflowStartRequest): WorkflowRun {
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

/** A no-op subagent provider so the tool loads without the spawn/worker stack. */
class StubProvider implements SubagentProvider {
  readonly name = 'stub'
  readonly capabilities: SubagentCapabilities = { outputSchema: true, depthLimit: true, toolFilter: true, persona: true }
  readonly inheritsParentContext = false
  start(_request: SubagentStartRequest): Promise<SubagentRun> {
    throw new Error('StubProvider.start should not be reached: the workflow engine is stubbed')
  }
}

/** Mount the tool over the workspace registry, worktree service, and a stubbed workflow engine. */
async function mount() {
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
  await ctx.plugin(toolMultiRepo, { subagentProvider: 'stub' })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  const parentHandle = await ctx.agents.create({
    sessionId: SessionId('multi-repo-parent'),
    agentOptions: { provider: 'mock', model: 'mock' },
  })
  return { ctx, engine: ctx.workflowEngine as StubEngine, parent: parentHandle.agent }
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

/** Create a real git repo at a temp dir with one initial commit. */
async function makeRepo(id: string, role: string): Promise<{ id: string; path: string; role: string }> {
  const dir = await mkdtemp(join(tmpdir(), `mr-tool-${id}-`))
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' })
  spawnSync('git', ['config', 'user.name', 'test'], { cwd: dir, stdio: 'ignore' })
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  spawnSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return { id, path: dir, role }
}

describe('dsh-tool-multi-repo', () => {
  let repos: { id: string; path: string; role: string }[] = []
  afterEach(async () => {
    await Promise.all(repos.map(repo => rm(repo.path, { recursive: true, force: true })))
    repos = []
  })

  async function mountWithWorkspace(reposConfig: { id: string; path: string; role: string }[], contractRepoId: string) {
    const mounted = await mount()
    const ws = await mounted.ctx.multiRepoWorkspaces.create('fleet')
    for (const repo of reposConfig) {
      await ws.setRepo(repo)
    }
    await ws.setContract({ repoId: contractRepoId, path: 'contract.yaml' })
    return { ...mounted, ws }
  }

  it('starts the wave after resolving worktrees and returns the run result', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const client = await makeRepo('client', 'client'); repos.push(client)
    const { ctx, engine, parent, ws } = await mountWithWorkspace([api, client], 'api')
    const pending = execute(ctx, {
      action: 'run',
      workspaceId: ws.id,
      worktreeName: 'add-health',
      plan: 'Add a /health endpoint and its client call.',
      contract: { kind: 'openapi', content: 'paths:\n  /health:\n    get:\n      responses: { "200": { description: ok } }' },
      repoAssignments: [{ repoId: 'api', task: 'Add the /health route.' }, { repoId: 'client', task: 'Call /health.' }],
    }, parent)
    await vi.waitFor(() => { expect(engine.requests.length).toBe(1) })
    engine.settle({
      value: { rounds: 1, perRepo: [{ repoId: 'api', output: 'added' }, { repoId: 'client', output: 'added' }], failing: [] },
      stopReason: 'completed',
      agentsStarted: 3,
    })
    const result = await pending
    expect(result.isError).toBe(false)
    const value = result.value as { action: string; result: { rounds: number; failing: unknown[] } }
    expect(value.action).toBe('run')
    expect(value.result.rounds).toBe(1)
    expect(value.result.failing).toEqual([])
    expect(engine.disposed).toBe(1)
    // Each repo got a worktree under the task name.
    const scriptArgs = engine.requests[0]!.args as { repos: { id: string; path: string }[]; contractRepoPath: string }
    expect(scriptArgs.contractRepoPath).toContain('.dsh-worktrees/add-health')
    expect(scriptArgs.repos.map(r => r.id)).toEqual(['api', 'client'])
    for (const repo of scriptArgs.repos) expect(repo.path).toContain('.dsh-worktrees/add-health')
  })

  it('rejects a run whose repo is not registered in the workspace', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const { ctx, engine, parent, ws } = await mountWithWorkspace([api], 'api')
    const result = await execute(ctx, {
      action: 'run',
      workspaceId: ws.id,
      worktreeName: 'task-1',
      plan: 'A plan.',
      contract: { kind: 'openapi', content: 'contract' },
      repoAssignments: [{ repoId: 'ghost', task: 'not registered' }],
    }, parent)
    expect(result.isError).toBe(true)
    expect(engine.requests.length).toBe(0)
  })

  it('rejects a run with no repo assignments', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const { ctx, parent, ws } = await mountWithWorkspace([api], 'api')
    const result = await execute(ctx, {
      action: 'run',
      workspaceId: ws.id,
      worktreeName: 'task-2',
      plan: 'A plan.',
      contract: { kind: 'openapi', content: 'contract' },
      repoAssignments: [],
    }, parent)
    expect(result.isError).toBe(true)
  })

  it('rejects a run with no contract location set', async () => {
    const api = await makeRepo('api', 'api'); repos.push(api)
    const mounted = await mount()
    const ws = await mounted.ctx.multiRepoWorkspaces.create('fleet')
    await ws.setRepo(api)
    const result = await execute(mounted.ctx, {
      action: 'run',
      workspaceId: ws.id,
      worktreeName: 'task-3',
      plan: 'A plan.',
      contract: { kind: 'openapi', content: 'contract' },
      repoAssignments: [{ repoId: 'api', task: 'do it' }],
    }, mounted.parent)
    expect(result.isError).toBe(true)
  })

  it('rejects an unknown workspaceId', async () => {
    const { ctx, parent } = await mount()
    const result = await execute(ctx, {
      action: 'inspect',
      workspaceId: '00000000-0000-4000-8000-000000000000',
    }, parent)
    expect(result.isError).toBe(true)
  })
})
