/**
 * Type-only contracts for the multi-repo orchestration tool: the model-facing
 * tool args and the fixed wave script's structured handoff. The persisted
 * workspace shape (repos, contract location, git identity) lives in
 * `@deepseek-ai/dsh-multi-repo-workspace`; this tool reads it from there at
 * run time. No runtime code lives here.
 *
 * @module @deepseek-ai/dsh-tool-multi-repo/types
 */

/** The kind of shared contract the multi-repo workspace coordinates around. */
export type ContractKind = 'openapi' | 'proto' | 'types'

/** The frozen contract a `run` call lands across repos. */
export interface FrozenContract {
  readonly kind: ContractKind
  /** The contract content (e.g. OpenAPI YAML, proto text) to materialize verbatim. */
  readonly content: string
}

/** One repo's task assignment within a `run` call. */
export interface RepoAssignment {
  readonly repoId: string
  readonly task: string
}

/** The model-facing `run` action args. */
export interface MultiRepoRunArgs {
  /** The workspace to run against; resolves repos, contract location, and identity. */
  readonly workspaceId: string
  /**
   * The worktree name (branch) for this task. Each repo in the workspace gets its
   * own `git worktree add` under this name; the wave roots each child there.
   */
  readonly worktreeName: string
  /** The cross-repo plan, in natural language. */
  readonly plan: string
  /** The frozen contract, materialized into the contract repo's worktree first. */
  readonly contract: FrozenContract
  /** One task per repo that must implement against the frozen contract. */
  readonly repoAssignments: readonly RepoAssignment[]
}

/** The model-facing `inspect` action args. */
export interface MultiRepoInspectArgs {
  /** The workspace whose repos to inspect. */
  readonly workspaceId: string
  /** Restrict to these repo ids; omit for every repo in the workspace. */
  readonly repoIds?: readonly string[]
}

/** Discriminated model-facing tool args. */
export type MultiRepoArgs =
  | ({ action: 'inspect' } & MultiRepoInspectArgs)
  | ({ action: 'run' } & MultiRepoRunArgs)

/** Structured summary of one repo's implement wave outcome (wave-script handoff). */
export interface RepoWaveResult {
  readonly repoId: string
  /** The child's final assistant text (its own report of what it did). */
  readonly output: string
}

/**
 * The plain schema-derived view of the tool args, matching the parameters
 * `defineTool` infers. Used by `presentCall`/`presentResult`/`render`/`execute`
 * entry points; `action` is a plain `string` here (the schema enforces
 * `inspect`/`run`) and narrowed inside `execute`.
 */
export interface MultiRepoArgsView {
  readonly action: string
  readonly workspaceId?: string
  readonly worktreeName?: string
  readonly repoIds?: readonly string[]
  readonly plan?: string
  readonly contract?: { readonly kind?: string; readonly content?: string }
  readonly repoAssignments?: readonly { readonly repoId?: string; readonly task?: string }[]
}

/** Structured result of one repo's validation wave (wave-script handoff). */
export interface RepoValidationResult {
  readonly repoId: string
  readonly passed: boolean
  /** The validator's report when it failed (empty when passed). */
  readonly report: string
}

/** The fixed wave script's terminal value (wave-script handoff). */
export interface MultiRepoRunResult {
  readonly rounds: number
  readonly perRepo: readonly RepoWaveResult[]
  /** Repos still failing validation when the run settled. */
  readonly failing: readonly RepoValidationResult[]
}
