/**
 * Model-facing multi-repo orchestration tool. A root agent drafts a cross-repo
 * plan plus a frozen contract and passes them as `run` args; this tool
 * validates the args against a persisted multi-repo registry, gets ONE human
 * approval (which freezes the contract), then runs a fixed wave script through
 * the workflow engine: materialize the contract, implement each repo in
 * parallel against the frozen contract, validate each repo, and auto-retry
 * failures. Each repo's subagent runs rooted in its own repo (via the
 * per-call `cwd` extension) and commits there. The user opens PRs manually.
 *
 * The orchestration logic is a deployment-owned, args-driven script — never
 * model-authored — so the model supplies data only and cannot alter the wave
 * order, contract, or retry policy. Modeled on `tool-ralph`'s fixed-script
 * shape; the durable run record reuses the `tool-workflow/*` events.
 *
 * @module @deepseek-ai/dsh-tool-multi-repo
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-session'
import type { Session, SessionEventMap } from '@deepseek-ai/dsh-session'
import { settingsNamespace, type SettingsScope } from '@deepseek-ai/dsh-settings'
import type { SubprocessSpawnSpec, SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import type {
  AskUserQuestionAnswer,
  AskUserQuestionAnswerItem,
  AskUserQuestionRequest,
} from '@deepseek-ai/dsh-user-questions'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolCallView, ToolResultView } from '@deepseek-ai/dsh-tools'
import type { WorkflowRun, WorkflowResult } from '@deepseek-ai/dsh-workflow'
import type { WorkflowRunId } from '@deepseek-ai/dsh-workflow'
// Declaration merge only: makes ctx.systemPrompt visible for section registration.
import type {} from '@deepseek-ai/dsh-system-prompt'
// Declaration merge only: brings the reused `tool-workflow/*` events into
// SessionEventMap so this package's recorder can append them without declaring
// its own event vocabulary.
import type {} from '@deepseek-ai/dsh-tool-workflow/types'
import type {
  ContractKind,
  ContractLocation,
  FrozenContract,
  MultiRepoArgsView,
  MultiRepoRegistry,
  MultiRepoRunResult,
  RepoAssignment,
  RepoRecord,
  RepoValidationResult,
  RepoWaveResult,
} from './types.ts'

export const name = 'tool-multi-repo'
export const inject = ['tools', 'workflowEngine', 'systemPrompt']

/** The persisted settings namespace. Not `workspace` — that noun is taken. */
const MULTI_REPO_NAMESPACE = settingsNamespace('multi-repo')

const APPROVE_LABEL = 'Approve'
const REVISE_LABEL = 'Revise plan'
const REVIEW_ID = 'multi-repo-plan-review'

/** Deployment policy for the multi-repo tool. */
export interface Config {
  /** Subagent provider used for every wave child (default `spawn`). */
  subagentProvider?: string
  /** Per-repo inspect output cap in bytes (default 65_536). */
  inspectMaxBytes?: number
  /** Per-repo inspect stderr cap in bytes (default 8_192). */
  inspectStderrMaxBytes?: number
  /** Subprocess terminate-escalation grace in ms (default 5_000). */
  subprocessGraceMs?: number
  /** Max characters of the plan+contract shown in the approval detail (default 12_000). */
  approvalDetailMaxChars?: number
  /** Max characters of the rendered terminal result text (default 16_384). */
  resultMaxChars?: number
}

/** Schemastery configuration for the multi-repo tool. */
export const Config: z<Config> = z.object({
  subagentProvider: z.string().default('spawn'),
  inspectMaxBytes: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(65_536),
  inspectStderrMaxBytes: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(8_192),
  subprocessGraceMs: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(5_000),
  approvalDetailMaxChars: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(12_000),
  resultMaxChars: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(16_384),
})

interface ResolvedConfig {
  readonly subagentProvider: string
  readonly inspectMaxBytes: number
  readonly inspectStderrMaxBytes: number
  readonly subprocessGraceMs: number
  readonly approvalDetailMaxChars: number
  readonly resultMaxChars: number
}

/** The registry schema stored under the `multi-repo` settings namespace. */
const REGISTRY_SCHEMA: z<MultiRepoRegistry> = z.object({
  repos: z.array(z.object({
    id: z.string(),
    path: z.string(),
    role: z.string(),
  })).default([]),
  // contract and identity are nullable; validateRegistry narrows and checks them.
  // schemastery has no `z.null()`, so these are `z.any()` validated by validateRegistry.
  contract: z.any().default(null),
  identity: z.any().default(null),
})

/** Validate a registry section after schemastery accepts it. */
function validateRegistry(value: MultiRepoRegistry): void {
  const seen = new Set<string>()
  for (const repo of value.repos) {
    if (repo.id.length === 0 || repo.id !== repo.id.trim()) {
      throw new Error(`multi-repo repo id must be a non-empty normalized string: ${JSON.stringify(repo.id)}`)
    }
    if (seen.has(repo.id)) {
      throw new Error(`multi-repo repo id is not unique: ${JSON.stringify(repo.id)}`)
    }
    seen.add(repo.id)
  }
  if (value.contract !== null) {
    if (value.contract.path.length === 0) {
      throw new Error('multi-repo contract path must be a non-empty string')
    }
    const contract = value.contract
    const contractRepo = value.repos.find(repo => repo.id === contract.repoId)
    if (contractRepo === undefined) {
      throw new Error(`multi-repo contract repoId ${JSON.stringify(contract.repoId)} is not a registered repo`)
    }
  }
  if (value.identity !== null) {
    const identity = value.identity
    if (identity.name.length === 0 || identity.email.length === 0) {
      throw new Error('multi-repo identity name and email must be non-empty')
    }
  }
}

/** Resolve config defaults even when a caller invokes apply() without Loader normalization. */
function resolveConfig(config: Config): ResolvedConfig {
  const subagentProvider = config.subagentProvider ?? 'spawn'
  const inspectMaxBytes = config.inspectMaxBytes ?? 65_536
  const inspectStderrMaxBytes = config.inspectStderrMaxBytes ?? 8_192
  const subprocessGraceMs = config.subprocessGraceMs ?? 5_000
  const approvalDetailMaxChars = config.approvalDetailMaxChars ?? 12_000
  const resultMaxChars = config.resultMaxChars ?? 16_384
  if (subagentProvider.length === 0 || subagentProvider !== subagentProvider.trim()) {
    throw new TypeError('subagentProvider must be a non-empty normalized string')
  }
  for (const [name, value] of [
    ['inspectMaxBytes', inspectMaxBytes],
    ['inspectStderrMaxBytes', inspectStderrMaxBytes],
    ['subprocessGraceMs', subprocessGraceMs],
    ['approvalDetailMaxChars', approvalDetailMaxChars],
    ['resultMaxChars', resultMaxChars],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new TypeError(`multi-repo ${name} must be a positive safe integer`)
    }
  }
  return { subagentProvider, inspectMaxBytes, inspectStderrMaxBytes, subprocessGraceMs, approvalDetailMaxChars, resultMaxChars }
}

/** Bound text to a cap, keeping a trailing truncation marker. */
function boundText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const NOTICE = '\n… [truncated]'
  if (maxChars <= NOTICE.length) return NOTICE.slice(0, maxChars)
  return `${text.slice(0, maxChars - NOTICE.length)}${NOTICE}`
}

/** True for a plain object with only the expected string-keyed fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Defensively decode the fixed wave script's terminal value across a worker boundary. */
function readRunResult(value: unknown): MultiRepoRunResult {
  if (!isRecord(value)
    || typeof value['rounds'] !== 'number'
    || !Number.isSafeInteger(value['rounds'])
    || value['rounds'] < 0
    || !Array.isArray(value['perRepo'])
    || !Array.isArray(value['failing'])) {
    throw new Error('multi-repo workflow returned a malformed terminal result')
  }
  const perRepo: RepoWaveResult[] = value['perRepo'].map((item, i) => {
    if (!isRecord(item) || typeof item['repoId'] !== 'string' || typeof item['output'] !== 'string') {
      throw new Error(`multi-repo workflow returned a malformed perRepo entry at index ${i}`)
    }
    return { repoId: item['repoId'], output: item['output'] }
  })
  const failing: RepoValidationResult[] = value['failing'].map((item, i) => {
    if (!isRecord(item)
      || typeof item['repoId'] !== 'string'
      || typeof item['passed'] !== 'boolean'
      || typeof item['report'] !== 'string') {
      throw new Error(`multi-repo workflow returned a malformed failing entry at index ${i}`)
    }
    return { repoId: item['repoId'], passed: item['passed'], report: item['report'] }
  })
  return { rounds: value['rounds'], perRepo, failing }
}

/** A non-clean workflow finish is an error, never a partial multi-repo success. */
function stopReasonError(result: WorkflowResult): string | undefined {
  switch (result.stopReason) {
    case 'completed':
      return undefined
    case 'cancelled':
      return `multi-repo workflow was cancelled${result.error === undefined ? '' : ` (${result.error})`}`
    case 'error':
      return `multi-repo workflow failed: ${result.error ?? 'unknown error'}`
    /* v8 ignore start -- WorkflowStopReason is closed; a future variant fails loud here. */
    default:
      return `multi-repo workflow ended abnormally (${String(result.stopReason satisfies never)})`
    /* v8 ignore stop */
  }
}

/** Render the fixed terminal summary. */
function renderResult(result: MultiRepoRunResult, maxChars: number): string {
  const passed = result.perRepo.filter(r => !result.failing.some(f => f.repoId === r.repoId))
  const lines = [
    `Multi-repo run settled after ${result.rounds} round${result.rounds === 1 ? '' : 's'}.`,
    `${passed.length}/${result.perRepo.length} repo(s) passed cross-repo validation.`,
  ]
  if (result.failing.length > 0) {
    lines.push('Still failing:')
    for (const fail of result.failing) {
      lines.push(`  ${fail.repoId}: ${fail.report}`)
    }
  }
  return boundText(lines.join('\n'), maxChars)
}

/** Project active multi-repo runs into their parent Session with the reused tool-workflow events. */
function createMultiRepoRecorder(ctx: Context): MultiRepoRecorder {
  const active = new Map<WorkflowRunId, Session>()
  const append = <Type extends 'tool-workflow/run-start' | 'tool-workflow/agent-start' | 'tool-workflow/agent-end' | 'tool-workflow/run-end'>(
    session: Session,
    type: Type,
    data: SessionEventMap[Type],
  ): boolean => {
    const appendRecord = session.append.bind(session) as <Event extends Type>(
      event: Event,
      value: SessionEventMap[Event],
    ) => void
    try {
      appendRecord(type, data)
      return true
    } catch (error: unknown) {
      ctx.logger.warn(`tool-multi-repo: disabled durable record after ${type} append failed: ${String(error)}`)
      return false
    }
  }

  ctx.on('workflow/agent-start', (info, agent) => {
    const session = active.get(info.id)
    if (session === undefined) return
    const data = {
      runId: info.id,
      seq: agent.seq,
      label: agent.label,
      ...agent.phase === undefined ? {} : { phase: agent.phase },
      childId: agent.childId,
    }
    if (!append(session, 'tool-workflow/agent-start', data)) active.delete(info.id)
  })
  ctx.on('workflow/agent-end', (info, agent) => {
    const session = active.get(info.id)
    if (session === undefined) return
    const data = { runId: info.id, seq: agent.seq, outcome: agent.outcome }
    if (!append(session, 'tool-workflow/agent-end', data)) active.delete(info.id)
  })

  return {
    start(session, run) {
      if (append(session, 'tool-workflow/run-start', { runId: run.id, name: run.meta.name })) {
        active.set(run.id, session)
      }
    },
    finish(runId, stopReason) {
      const session = active.get(runId)
      if (session !== undefined) append(session, 'tool-workflow/run-end', { runId, stopReason })
      active.delete(runId)
    },
  }
}

interface MultiRepoRecorder {
  start(session: Session, run: WorkflowRun): void
  finish(runId: WorkflowRunId, stopReason: 'completed' | 'cancelled' | 'error'): void
}

/** The fixed wave script body (deployment-owned; args-driven, never model-authored). */
const WAVE_SCRIPT = String.raw`
const contracts = args.contract
const repos = args.repos
const identity = args.identity
const contractFilePath = args.contractFilePath

function gitFlags(identity) {
  if (identity == null) return '(no per-registry git identity; use the repo\'s own git config)'
  return 'git -c user.name=' + identity.name + ' -c user.email=' + identity.email
}

function materializePrompt(contract, contractFilePath, identity) {
  return [
    'You are materializing a FROZEN contract into this repository. The contract is already approved and immutable — write it verbatim, do not redesign it.',
    'Contract kind: ' + contract.kind,
    'Write the contract content verbatim to this file path (relative to the repo root): ' + contractFilePath,
    'Contract content:',
    contract.content,
    'After writing, commit it with: ' + gitFlags(identity),
  ].join('\n\n')
}

function implementPrompt(repo, contract, identity) {
  return [
    'You are implementing one repo against a FROZEN contract. Implement to satisfy it; do not modify the contract.',
    'Repo role: ' + repo.role,
    'Your task: ' + repo.task,
    'Contract kind: ' + contract.kind,
    'Contract:',
    contract.content,
    'When done, commit your work with: ' + gitFlags(identity),
    'Return a one-paragraph summary of what you changed and committed.',
  ].join('\n\n')
}

function validatePrompt(repo, contract) {
  return [
    'You are validating one repo against the FROZEN contract. Run this repo\'s typecheck and tests, and check the repo is consistent with the contract.',
    'Repo role: ' + repo.role,
    'Contract kind: ' + contract.kind,
    'Contract:',
    contract.content,
    'Return JSON: {"passed": boolean, "report": string}. report is empty when passed, else the concrete failures.',
  ].join('\n\n')
}

const validateSchema = {
  type: 'object',
  properties: {
    passed: { type: 'boolean' },
    report: { type: 'string' },
  },
  required: ['passed', 'report'],
  additionalProperties: false,
}

phase('contract')
await agent(materializePrompt(contracts, contractFilePath, identity), {
  cwd: args.contractRepoPath,
  label: 'contract',
  phase: 'contract',
})

const perRepo = []
let pending = repos
let round = 0
while (pending.length > 0) {
  round += 1
  log('implement round ' + round + ': ' + pending.length + ' repo(s)')
  phase('implement-r' + round)
  const implemented = await parallel(pending.map(function (repo) {
    return function () {
      return agent(implementPrompt(repo, contracts, identity), {
        cwd: repo.path,
        label: repo.id,
        phase: 'implement-r' + round,
      }).then(function (output) {
        perRepo.push({ repoId: repo.id, output: typeof output === 'string' ? output : '' })
        return repo
      })
    }
  }))

  phase('validate-r' + round)
  const checks = await parallel(pending.map(function (repo) {
    return function () {
      return agent(validatePrompt(repo, contracts), {
        cwd: repo.path,
        label: 'validate:' + repo.id,
        phase: 'validate-r' + round,
        schema: validateSchema,
      }).then(function (v) {
        return v === null
          ? { repoId: repo.id, passed: false, report: 'validator child failed' }
          : { repoId: repo.id, passed: v.passed, report: v.report }
      })
    }
  }))

  pending = checks.filter(function (c) { return !c.passed })
  if (pending.length === 0) break
}

return { rounds: round, perRepo: perRepo, failing: checks ? checks.filter(function (c) { return !c.passed }) : [] }
`

const WAVE_META = {
  name: 'multi-repo-waves',
  description: 'Materialize a frozen contract, then implement each repo in parallel and validate each repo against the contract, retrying failures.',
  phases: [
    { title: 'contract', detail: 'Materialize the frozen contract into the contract repo and commit.' },
    { title: 'implement', detail: 'Each repo implements against the frozen contract in parallel.' },
    { title: 'validate', detail: 'Each repo runs typecheck/tests and contract consistency in parallel.' },
  ],
}

function presentCall(args: MultiRepoArgsView): ToolCallView {
  if (args.action === 'inspect') {
    return { card: 'generic', title: 'multi-repo: inspect', rawInput: args.repoIds === undefined ? '(all repos)' : JSON.stringify(args.repoIds) }
  }
  return { card: 'generic', title: 'multi-repo: run', rawInput: args.plan ?? '' }
}

function presentResult(args: MultiRepoArgsView, result: { content: ContentBlock[]; isError: boolean }): ToolResultView {
  void args
  void result
  return { card: 'generic' }
}

/** Register the multi-repo tool, its settings namespace, and usage policy. */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  const recorder = createMultiRepoRecorder(ctx)

  // The registry lives under the `multi-repo` settings namespace (default the
  // composition entry). It is read at each tool call through the source thunk
  // so external edits to ~/.dsh/settings.yaml are live without a reload.
  // The settings service is optional: when composed, the namespace is registered
  // and the source thunk reads the live scope; otherwise the composition entry
  // is the source so the tool still loads (the entry is empty by deployment
  // default). Registration is deferred to first tool call because the settings
  // service's fiber is not yet ACTIVE during apply() (boot), so ctx.get('settings')
  // returns undefined at that point; by execute() time the fiber is active.
  const entry: MultiRepoRegistry = { repos: [], contract: null, identity: null }
  // The settings service is optional. Use non-strict ctx.get so the namespace
  // registers during apply() even before the settings fiber is ACTIVE (boot);
  // the scope reads the live document by the time execute() runs. When no
  // settings service is composed, the composition entry is the source so the
  // tool still loads (the entry is empty by deployment default).
  const settings = ctx.get('settings', false)
  let scope: SettingsScope<MultiRepoRegistry> | undefined
  if (settings !== undefined) {
    scope = settings.register(MULTI_REPO_NAMESPACE, REGISTRY_SCHEMA, { base: entry, validate: validateRegistry })
    // Re-judge nothing on change: the source thunk reads the live scope at each call.
    scope.watch(() => {})
  }
  const registrySource: () => MultiRepoRegistry = () => scope?.get() ?? entry

  ctx.systemPrompt.section({
    name: 'tool:multi-repo',
    order: 117,
    text: 'Use the multi-repo tool ONLY when the user asks for cross-repo coordinated work spanning multiple pre-registered repositories. First call it with action "inspect" to gather each repo\'s structure, then draft a plan plus a frozen contract and call it with action "run". The run asks for ONE plan approval before dispatch; the contract is frozen at approval and materialized first, then each repo implements in parallel and is validated against the contract. Each repo commits its own work; the user opens PRs manually.',
  })

  ctx.tools.register(defineTool({
    name: 'multi-repo',
    description: 'Orchestrate one cross-repo requirement across pre-registered repositories: inspect their structure, or run an approved plan + frozen contract that materializes the contract, implements each repo in parallel, validates each repo, and auto-retries failures. Each repo commits its own work.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        description: '"inspect" (read each registered repo\'s structure) or "run" (execute an approved plan + frozen contract across repos).',
      },
      repoIds: {
        type: 'array',
        description: 'For "inspect": restrict to these repo ids. Omit for every registered repo.',
        items: { type: 'string' },
      },
      plan: {
        type: 'string',
        description: 'For "run": the cross-repo plan in natural language.',
      },
      contract: {
        type: 'object',
        additionalProperties: true,
        description: 'For "run": the frozen contract to materialize into the contract repo before implementation.',
        properties: {
          kind: { type: 'string', description: 'openapi | proto | types' },
          content: { type: 'string', description: 'The contract content to write verbatim.' },
        },
      },
      repoAssignments: {
        type: 'array',
        description: 'For "run": one task per repo that implements against the frozen contract.',
        items: {
          type: 'object',
          additionalProperties: true,
          properties: {
            repoId: { type: 'string' },
            task: { type: 'string' },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true },
          runId: { type: 'string' },
          agentsStarted: { type: 'integer' },
          result: { type: 'json' },
          repos: { type: 'json' },
        },
      },
      render: (args, value) => {
        const a = args as MultiRepoArgsView
        if (a.action === 'inspect') {
          return [{ type: 'text', text: JSON.stringify((value as { repos: unknown }).repos, null, 2) }]
        }
        const v = value as unknown as { runId?: string; agentsStarted?: number; result?: MultiRepoRunResult }
        const text = v.result === undefined ? 'multi-repo run produced no result' : renderResult(v.result, resolved.resultMaxChars)
        return [{ type: 'text', text }]
      },
    },
    async execute(rawArgs, exec) {
      const args = rawArgs as MultiRepoArgsView
      if (args.action !== 'inspect' && args.action !== 'run') {
        throw new Error('multi-repo action must be "inspect" or "run"')
      }
      const registry = registrySource()

      if (args.action === 'inspect') {
        const repos = args.repoIds === undefined ? registry.repos : filterRepos(registry.repos, args.repoIds)
        const summaries = await inspectRepos(ctx, repos, resolved, exec.signal)
        return { action: 'inspect', repos: summaries as unknown as JsonValue }
      }

      // run
      const parent = exec.agent
      if (parent === undefined) {
        throw new Error('multi-repo tool requires a calling agent (exec.agent was undefined)')
      }
      const runArgs = validateRunArgs(args, registry)

      // One-time contract onboarding: ask once where the contract lives, then
      // persist. This MUST precede requireContractRepoPath, which throws when
      // the contract location is still null. Re-read the live registry after the
      // write so the freshly-onboarded location is used, not the stale snapshot.
      let activeRegistry = registry
      if (activeRegistry.contract === null) {
        const onboarded = await askContractOnboarding(ctx, exec, activeRegistry.repos)
        if (onboarded === undefined) {
          throw new Error('multi-repo contract onboarding was cancelled before a contract location was chosen')
        }
        if (scope === undefined) {
          throw new Error('multi-repo contract onboarding needs the settings service to persist the contract location')
        }
        await scope.update({ contract: onboarded })
        activeRegistry = registrySource()
      }

      const contractRepoPath = requireContractRepoPath(activeRegistry)
      const contract = activeRegistry.contract
      // `requireContractRepoPath` throws when contract is null, so this narrows
      // the type after the guard without a non-null assertion.
      if (contract === null) {
        throw new Error('multi-repo contract location is unset')
      }
      const contractFilePath = contract.path
      const identity = activeRegistry.identity

      // One-time approval gate: the plan + contract are the review detail.
      const detail = buildApprovalDetail(runArgs.plan, runArgs.contract, runArgs.assignments, resolved.approvalDetailMaxChars)
      const answer = await askApproval(ctx, parent, exec.signal, detail)
      if (!isApproved(answer)) {
        throw new Error(`multi-repo plan was not approved: ${extractReviseFeedback(answer)}`)
      }

      const scriptArgs = {
        contract: runArgs.contract,
        contractRepoPath,
        contractFilePath,
        repos: runArgs.assignments.map((a) => {
          const repo = activeRegistry.repos.find(r => r.id === a.repoId)
          if (repo === undefined) {
            throw new Error(`multi-repo assignment repo ${JSON.stringify(a.repoId)} is no longer registered`)
          }
          return { id: a.repoId, path: repo.path, role: repo.role, task: a.task }
        }),
        identity,
      }

      const run = ctx.workflowEngine.start({
        script: WAVE_SCRIPT,
        meta: WAVE_META,
        args: scriptArgs,
        subagentProvider: resolved.subagentProvider,
        parent,
        signal: exec.signal,
      })
      const onAbort = (): void => { run.cancel('parent step aborted') }
      exec.signal.addEventListener('abort', onAbort, { once: true })
      if (exec.signal.aborted) run.cancel('parent step aborted')

      recorder.start(parent.session, run)
      try {
        const settled = await run.result
        recorder.finish(run.id, settled.stopReason)
        const error = stopReasonError(settled)
        if (error !== undefined) throw new Error(error)
        const value = readRunResult(settled.value)
        return { action: 'run', runId: run.id, agentsStarted: settled.agentsStarted, result: value as unknown as JsonValue }
      } finally {
        exec.signal.removeEventListener('abort', onAbort)
        await run.dispose()
      }
    },
    presentCall,
    presentResult,
  }))
}

/** Filter registered repos to the requested ids, failing loud on an unknown id. */
function filterRepos(repos: readonly RepoRecord[], repoIds: readonly string[]): RepoRecord[] {
  const byId = new Map(repos.map(r => [r.id, r]))
  const out: RepoRecord[] = []
  for (const id of repoIds) {
    const repo = byId.get(id)
    if (repo === undefined) {
      throw new Error(`multi-repo repo id ${JSON.stringify(id)} is not registered`)
    }
    out.push(repo)
  }
  return out
}

/** Run a read-only structure probe (git status + tree + package manifest) in each repo. */
async function inspectRepos(
  ctx: Context,
  repos: readonly RepoRecord[],
  resolved: ResolvedConfig,
  signal: AbortSignal,
): Promise<unknown[]> {
  const subprocess = ctx.get('subprocess')
  if (subprocess === undefined) {
    throw new Error('multi-repo inspect needs the subprocess service')
  }
  const summaries = await Promise.all(repos.map(async (repo): Promise<unknown> => {
    const gitStatus = await runGit(subprocess, repo.path, ['status', '--porcelain=v1', '-b'], resolved, signal)
    const tree = await runGit(subprocess, repo.path, ['ls-files'], resolved, signal)
    return {
      id: repo.id,
      path: repo.path,
      role: repo.role,
      branch: parseBranch(gitStatus),
      dirty: parseDirty(gitStatus),
      trackedFiles: tree.split('\n').filter(Boolean).slice(0, 200),
    }
  }))
  return summaries
}

/** Run one git command in `cwd` via raw subprocess (unfenced; argv never shell-interpreted). */
async function runGit(
  subprocess: { spawn(spec: SubprocessSpawnSpec): SubprocessHandle },
  cwd: string,
  gitArgs: readonly string[],
  resolved: ResolvedConfig,
  signal: AbortSignal,
): Promise<string> {
  if (signal.aborted) {
    throw new Error('multi-repo inspect was aborted before completion')
  }
  let handle: SubprocessHandle
  try {
    const spec: SubprocessSpawnSpec = {
      argv: ['git', '-C', cwd, ...gitArgs],
      cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: resolved.inspectMaxBytes },
        stderr: { maxBytes: resolved.inspectStderrMaxBytes },
      },
      graceMs: resolved.subprocessGraceMs,
      signal,
    }
    handle = subprocess.spawn(spec)
  } catch (error: unknown) {
    // The full oxlint config sees the spawn as pure and flags this as always-false;
    // it cannot model that spawn() consumed the abort before throwing.
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (signal.aborted) throw new Error('multi-repo inspect was aborted before completion')
    throw new Error(`multi-repo inspect could not start git (cwd ${cwd}): ${String(error)}`)
  }
  let outcome: { exitCode: number | null; signal: NodeJS.Signals | null }
  try {
    outcome = await handle.done
  } catch (error: unknown) {
    throw new Error(`multi-repo inspect git failed to spawn (cwd ${cwd}): ${String(error)}`)
  }
  const stdout = handle.collected.stdout?.readFrom(0)
  const stderr = handle.collected.stderr?.readFrom(0)
  if (stdout === undefined || stderr === undefined) {
    throw new Error(`multi-repo inspect git produced no collected output (cwd ${cwd})`)
  }
  if (outcome.exitCode !== 0) {
    throw new Error(`multi-repo inspect git failed (cwd ${cwd}, exit ${String(outcome.exitCode)}): ${stderr.text}`)
  }
  return stdout.text
}

/** Parse the branch line out of `git status --porcelain=v1 -b` output. */
function parseBranch(status: string): string {
  const firstLine = status.split('\n', 1)[0] ?? ''
  const match = firstLine.match(/^## ([^.]+)(\.\.\.)?/)
  return match === null ? firstLine : (match[1] ?? firstLine)
}

/** Whether `git status --porcelain=v1 -b` reports any uncommitted changes. */
function parseDirty(status: string): boolean {
  const lines = status.split('\n').slice(1)
  return lines.some(line => line.length > 0)
}

/** The narrowed `run` args returned by {@link validateRunArgs}. */
interface ValidatedRunArgs {
  readonly plan: string
  readonly contract: FrozenContract
  readonly assignments: RepoAssignment[]
}

/** Validate the `run` args against the registry; returns the narrowed plan, contract, and assignments. */
function validateRunArgs(args: MultiRepoArgsView, registry: MultiRepoRegistry): ValidatedRunArgs {
  if (args.plan === undefined || args.plan.trim().length === 0) {
    throw new Error('multi-repo run requires a non-empty plan')
  }
  const contract = args.contract
  if (contract === undefined || contract.kind === undefined || contract.content === undefined || typeof contract.content !== 'string') {
    throw new Error('multi-repo run requires a contract with kind and content')
  }
  const rawAssignments = args.repoAssignments
  if (rawAssignments === undefined || rawAssignments.length === 0) {
    throw new Error('multi-repo run requires at least one repo assignment')
  }
  const byId = new Map(registry.repos.map(r => [r.id, r]))
  const assignments: RepoAssignment[] = rawAssignments.map((a) => {
    if (a.repoId === undefined || !byId.has(a.repoId)) {
      throw new Error(`multi-repo assignment repo id ${JSON.stringify(a.repoId)} is not registered`)
    }
    if (a.task === undefined || a.task.trim().length === 0) {
      throw new Error(`multi-repo assignment for repo ${JSON.stringify(a.repoId)} requires a non-empty task`)
    }
    return { repoId: a.repoId, task: a.task }
  })
  const frozen: FrozenContract = { kind: contract.kind as ContractKind, content: contract.content }
  return { plan: args.plan, contract: frozen, assignments }
}

/** Resolve the contract repo's path from the registry's recorded contract location. */
function requireContractRepoPath(registry: MultiRepoRegistry): string {
  if (registry.contract === null) {
    throw new Error('multi-repo contract location is unset')
  }
  const contract = registry.contract
  const repo = registry.repos.find(r => r.id === contract.repoId)
  if (repo === undefined) {
    throw new Error(`multi-repo contract repo ${JSON.stringify(contract.repoId)} is not registered`)
  }
  return repo.path
}

/** Ask the user where the contract lives; returns the chosen location or undefined if cancelled. */
async function askContractOnboarding(
  ctx: Context,
  exec: { signal: AbortSignal },
  repos: readonly RepoRecord[],
): Promise<ContractLocation | undefined> {
  const userQuestions = ctx.get('userQuestions')
  if (userQuestions === undefined) {
    throw new Error('multi-repo contract onboarding needs the user-questions service')
  }
  const options = repos.slice(0, 4).map(repo => ({
    label: repo.id,
    description: `Use ${repo.id} (${repo.role}) as the contract repo`,
  }))
  const answer = await userQuestions.ask({
    questions: [{
      id: 'multi-repo-contract-location',
      header: 'Contract location',
      question: 'Where should the shared contract live?',
      detail: 'Pick one registered repository to host the shared contract. The contract file is written to `contract.yaml` in that repo; this is asked once and remembered.',
      options: options.length > 0 ? options : [{ label: '(no repos registered)', description: 'Register repos in the multi-repo settings first' }],
    }],
    signal: exec.signal,
  })
  const item: AskUserQuestionAnswerItem | undefined = answer.answers[0]
  if (item === undefined || (item.selected.length === 0 && (item.custom === undefined || item.custom.length === 0))) {
    return undefined
  }
  const chosen = item.selected[0] ?? item.custom
  if (chosen === undefined) {
    return undefined
  }
  const repo = repos.find(r => r.id === chosen)
  if (repo === undefined) {
    return undefined
  }
  return { repoId: repo.id, path: 'contract.yaml' }
}

/** Build the approval review detail from the plan, contract, and assignments. */
function buildApprovalDetail(plan: string, contract: FrozenContract, assignments: RepoAssignment[], maxChars: number): string {
  const lines = [
    'PLAN:',
    plan,
    '',
    'CONTRACT (frozen at approval):',
    `kind: ${contract.kind}`,
    contract.content,
    '',
    'REPO ASSIGNMENTS:',
    ...assignments.map(a => `- ${a.repoId}: ${a.task}`),
  ]
  return boundText(lines.join('\n'), maxChars)
}

/** Ask the one-time approval through userQuestions; caller must be the live root. */
async function askApproval(
  ctx: Context,
  parent: { id: unknown },
  signal: AbortSignal,
  detail: string,
): Promise<AskUserQuestionAnswer> {
  const userQuestions = ctx.get('userQuestions')
  if (userQuestions === undefined) {
    throw new Error('multi-repo approval needs the user-questions service')
  }
  const request: AskUserQuestionRequest = {
    questions: [{
      id: REVIEW_ID,
      header: 'Multi-repo plan review',
      question: 'Approve this plan and freeze the contract?',
      detail,
      options: [
        { label: APPROVE_LABEL, description: 'Freeze the contract and dispatch the wave execution.' },
        { label: REVISE_LABEL, description: 'Decline so the root agent revises the plan or contract.' },
      ],
      intent: { kind: 'plan-review', approve: APPROVE_LABEL },
    }],
    agent: parent as never,
    signal,
  }
  return userQuestions.ask(request)
}

/** Whether the approval answer selected the Approve option. */
function isApproved(answer: AskUserQuestionAnswer): boolean {
  const item = answer.answers[0]
  return item !== undefined && item.selected.includes(APPROVE_LABEL)
}

/** Extract the user's revise feedback (custom text or the label) for the thrown message. */
function extractReviseFeedback(answer: AskUserQuestionAnswer): string {
  const item = answer.answers[0]
  if (item === undefined) return 'no answer'
  if (item.custom !== undefined && item.custom.length > 0) return item.custom
  return item.selected[0] ?? 'declined'
}
