/**
 * Type-only contracts for the multi-repo orchestration tool: the persisted
 * registry shape, the model-facing tool args, and the fixed wave script's
 * structured handoff. No runtime code lives here.
 *
 * @module @deepseek-ai/dsh-tool-multi-repo/types
 */

/** The kind of shared contract the multi-repo workspace coordinates around. */
export type ContractKind = 'openapi' | 'proto' | 'types'

/**
 * Where the shared contract lives, recorded once at onboarding. `repoId` names
 * a registered repo and `path` is the contract file's path relative to that
 * repo's root. The contract kind and content are per-run (in
 * {@link FrozenContract}); only the location is per-registry.
 */
export interface ContractLocation {
  readonly repoId: string
  readonly path: string
}

/**
 * Optional per-registry git authorship baked into each repo's implement prompt
 * as a `git -c user.name=… -c user.email=…` instruction. Soft enforcement: the
 * model may deviate; the repo's own git config is the fallback.
 */
export interface GitIdentity {
  readonly name: string
  readonly email: string
}

/** One registered repository in the multi-repo workspace. */
export interface RepoRecord {
  /** Stable identifier the model uses to name this repo in assignments. */
  readonly id: string
  /** Absolute path to the repository working tree. */
  readonly path: string
  /** Free-text role (e.g. `api`, `client`, `docs`). */
  readonly role: string
}

/**
 * The persisted multi-repo workspace registry. Stored under the `multi-repo`
 * settings namespace in `~/.dsh/settings.yaml`; editable (add/remove repos);
 * hot-reloaded. Not named `workspace` — that noun is taken by
 * `ctx.workspaceRegistry` (a session-grouping entity).
 */
export interface MultiRepoRegistry {
  readonly repos: RepoRecord[]
  /**
   * Where the shared contract lives, once onboarded. `null` until the
   * one-time onboarding question is answered; recorded thereafter.
   */
  readonly contract: ContractLocation | null
  /** Optional per-registry git authorship for commits; `null` when unset. */
  readonly identity: GitIdentity | null
}

/** One repo's task assignment within a `run` call. */
export interface RepoAssignment {
  readonly repoId: string
  readonly task: string
}

/** The frozen contract a `run` call lands across repos. */
export interface FrozenContract {
  readonly kind: ContractKind
  /** The contract content (e.g. OpenAPI YAML, proto text) to materialize verbatim. */
  readonly content: string
}

/** The model-facing `run` action args. */
export interface MultiRepoRunArgs {
  /** The cross-repo plan, in natural language. */
  readonly plan: string
  /** The contract frozen at approval, materialized into the contract repo first. */
  readonly contract: FrozenContract
  /** One task per repo that must implement against the frozen contract. */
  readonly repoAssignments: readonly RepoAssignment[]
}

/** The model-facing `inspect` action args. */
export interface MultiRepoInspectArgs {
  /** Restrict to these repo ids; omit for every registered repo. */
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
 * entry points where the registry is checked; `action` is a plain `string`
 * here (the schema enforces `inspect`/`run`) and narrowed inside `execute`.
 */
export interface MultiRepoArgsView {
  readonly action: string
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
