import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { CallId } from '@deepseek-ai/dsh-llm'
import { SettingsProvider, settingsNamespace, type SettingsNamespace } from '@deepseek-ai/dsh-settings'
import { SessionId } from '@deepseek-ai/dsh-session'
import SubagentRuntime, { type SubagentCapabilities, type SubagentProvider, type SubagentRun, type SubagentStartRequest } from '@deepseek-ai/dsh-subagent'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import UserQuestionService, { type AskUserQuestionRequest, type UserQuestionProvider } from '@deepseek-ai/dsh-user-questions'
import { WorkflowEngine, WorkflowRunId } from '@deepseek-ai/dsh-workflow'
import type { WorkflowResult, WorkflowRun, WorkflowStartRequest } from '@deepseek-ai/dsh-workflow'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import type { MultiRepoRegistry } from '../src/types.ts'
import * as toolMultiRepo from '../src/index.ts'

const APPROVE_LABEL = 'Approve'
const REVISE_LABEL = 'Revise plan'
const MULTI_REPO_NAMESPACE = settingsNamespace('multi-repo')

/** Writable in-memory settings provider (the permission-presets test pattern). */
class MemorySettings extends SettingsProvider {
  readonly doc: Record<string, unknown> = {}
  readonly writable = true
  protected load(): Promise<Record<string, unknown>> {
    return Promise.resolve(structuredClone(this.doc))
  }
  protected persist(ns: SettingsNamespace, section: Record<string, unknown>): Promise<void> {
    this.doc[ns] = structuredClone(section)
    return Promise.resolve()
  }
}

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

/** A user-questions provider that returns a fixed answer and records the ask. */
function answerProvider(answerLabel: string): UserQuestionProvider & { seen: AskUserQuestionRequest[] } {
  const seen: AskUserQuestionRequest[] = []
  return {
    seen,
    async ask(request) {
      seen.push(request)
      const id = request.questions[0]?.id ?? 'q'
      return { answers: [{ id, selected: [answerLabel] }] }
    },
  }
}

const REPOS = [{ id: 'api', path: '/repos/api', role: 'api' }, { id: 'client', path: '/repos/client', role: 'client' }]

/** Mount the tool over an in-memory settings provider (seeding the registry) and stubbed workflow + questions. */
async function mount(registry: Pick<MultiRepoRegistry, 'contract' | 'identity'>, provider: UserQuestionProvider) {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentRuntime)
  ctx.subagents.registerProvider(new StubProvider())
  await ctx.plugin(UserQuestionService)
  ctx.userQuestions.registerProvider(provider)
  await ctx.plugin(MemorySettings)
  await ctx.plugin(StubEngine)
  await ctx.plugin(toolMultiRepo, { subagentProvider: 'stub' } as toolMultiRepo.Config)
  await ctx.settings.update(MULTI_REPO_NAMESPACE, { repos: REPOS, contract: registry.contract, identity: registry.identity })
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

const CONTRACT = { kind: 'openapi' as const, repoId: 'api', path: 'openapi.yaml' }

describe('dsh-tool-multi-repo', () => {
  it('starts the wave after approval and returns the run result', async () => {
    const { ctx, engine, parent } = await mount({ contract: CONTRACT, identity: null }, answerProvider(APPROVE_LABEL))
    const pending = execute(ctx, {
      action: 'run',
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
  })

  it('throws when the user revises instead of approving', async () => {
    const reviseProvider: UserQuestionProvider & { seen: AskUserQuestionRequest[] } = {
      seen: [],
      async ask(request) {
        this.seen.push(request)
        return { answers: [{ id: request.questions[0]?.id ?? 'q', selected: [REVISE_LABEL] }] }
      },
    }
    const { ctx, engine, parent } = await mount({ contract: CONTRACT, identity: null }, reviseProvider)
    const result = await execute(ctx, {
      action: 'run',
      plan: 'A plan the user rejects.',
      contract: { kind: 'openapi', content: 'contract' },
      repoAssignments: [{ repoId: 'api', task: 'do it' }],
    }, parent)
    expect(result.isError).toBe(true)
    expect(engine.requests.length).toBe(0)
  })

  it('rejects a run assignment whose repo is not registered', async () => {
    const { ctx, parent } = await mount({ contract: CONTRACT, identity: null }, answerProvider(APPROVE_LABEL))
    const result = await execute(ctx, {
      action: 'run',
      plan: 'A plan.',
      contract: { kind: 'openapi', content: 'contract' },
      repoAssignments: [{ repoId: 'ghost', task: 'not registered' }],
    }, parent)
    expect(result.isError).toBe(true)
  })

  it('rejects a run with no repo assignments', async () => {
    const { ctx, parent } = await mount({ contract: CONTRACT, identity: null }, answerProvider(APPROVE_LABEL))
    const result = await execute(ctx, {
      action: 'run',
      plan: 'A plan.',
      contract: { kind: 'openapi', content: 'contract' },
      repoAssignments: [],
    }, parent)
    expect(result.isError).toBe(true)
  })
})
