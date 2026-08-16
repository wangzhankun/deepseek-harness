# @deepseek-ai/dsh-tool-multi-repo

English | [中文](README.zh.md)

The model-facing `multi-repo` tool fans one task's frozen contract across the
repos of one multi-repo workspace, running a fixed wave script through
[`ctx.workflowEngine`](../../workflow/workflow/README.md): materialize the contract, implement each
repo in parallel against it, validate each repo, and auto-retry failures. Each
repo's subagent runs rooted in its own git worktree (created under the task's
worktree name, via [`ctx.worktrees`](../multi-repo-workspace/README.md)) and commits there; the user
opens PRs manually. The [multi-repo Agent Note](../../../.agents/notes/implemented/architecture/2026-08-16-multi-repo-orchestration-tool.md) owns the design.

The wave order is fixed and deployment-owned: contract-materialize → per-repo implement (parallel) → per-repo validate (parallel) → retry failing repos. The model supplies data only (workspace id, worktree name, plan, contract, assignments); it cannot alter the wave order, contract, or retry policy. `parallel()` + `await` is the wave barrier; `pipeline()` is not used.

This tool reads the workspace (repos, contract location, git identity) from `ctx.multiRepoWorkspaces` at run time and mutates no persisted state itself — the workspace is UI-owned and persisted by [`@deepseek-ai/dsh-multi-repo-workspace`](../multi-repo-workspace/README.md). It creates the per-repo worktrees (idempotent) before dispatching the wave. There is no plan-approval gate here — the main agent that calls this tool owns design; the contract is frozen by being passed in `args` and materialized verbatim.

Validation failures auto-retry with no hard round cap; convergence is the orchestrator's call and the user may cancel via the parent step's signal. The terminal result reports rounds, per-repo implement output, and repos still failing validation.

## Contract

`multi-repo({ action, ... })` has two actions:

- **`inspect`** — runs read-only `git status` / `git ls-files` in each repo of the workspace (via raw `ctx.subprocess.spawn`, unfenced like `tool-fs-search`'s ripgrep) and returns each repo's branch, dirty flag, and tracked files. The main agent uses this to draft a plan and contract.
- **`run`** — takes `{ workspaceId, worktreeName, plan, contract: { kind, content }, repoAssignments: [{ repoId, task }] }`, validates every assignment repo is registered in the workspace, resolves the contract location from the workspace, creates one worktree per repo under `worktreeName`, then runs the fixed wave script.

The contract is **frozen within one run**: it is immutable, materialized verbatim into the contract repo's worktree first, and each repo implements against the frozen text. The contract evolves only between tasks, when the main agent drafts a new one for the next `run`.

The workspace must have a contract location set before `run` (`setContract` on the workspace entity); otherwise the tool fails loud.

## Commits

Each repo's implement subagent runs with its `header.cwd` set to that repo's worktree path (`<repo>/.dsh-worktrees/<worktreeName>`), resolved through the per-call `cwd` extension from `SubagentStartRequest`. The bash-sandbox `workspace-write` fence is bound to the session cwd, so it naturally covers that worktree; the subagent commits with its ordinary bash tool. Git authorship is soft: the workspace `identity` is baked into the implement prompt as a `git -c user.name=… -c user.email=…` instruction; the model may deviate and the repo's own git config is the fallback.

Parallel tasks use distinct `worktreeName` values, so each repo's worktrees never interfere.

## Lifecycle and cancellation

The caller's agent is the parent of every wave child. `exec.signal` enters the workflow engine and is bridged to `run.cancel()`. The tool awaits `run.result` and calls `run.dispose()` in `finally`. The run record reuses the existing `tool-workflow/*` session events (run-start / agent-start / agent-end / run-end); this tool registers its own recorder that appends them for the runs it starts, so it adds no new session event vocabulary.

## Render intent

The pending call is a `generic` card titled `multi-repo: inspect` or `multi-repo: run`. The result keeps the generic card. Both presentation functions depend only on tool arguments and the settled tool envelope.

## Config

| Key | Default | Meaning |
|---|---|---|
| `subagentProvider` | `spawn` | Subagent provider used for every wave child. |
| `inspectMaxBytes` | `65536` | Per-repo inspect stdout cap in bytes. |
| `inspectStderrMaxBytes` | `8192` | Per-repo inspect stderr cap in bytes. |
| `subprocessGraceMs` | `5000` | Subprocess terminate-escalation grace in ms. |
| `resultMaxChars` | `16384` | Max characters of the rendered terminal result text. |

All config values are normalized and validated when the plugin applies, including direct application outside Loader schema normalization.

## Model Experience

### System prompt

#### What the model sees

Every parent request in this plugin's registration scope receives the fixed guidance below.

##### multi-repo guidance

```markdown
Use the multi-repo tool ONLY when the user asks for cross-repo coordinated work spanning the repos of one multi-repo workspace. First call it with action "inspect" to gather each repo's structure, then draft a plan plus a frozen contract and call it with action "run" with a worktree name. Each repo's subagent runs rooted in its own worktree under that name; the contract is materialized into the contract repo's worktree first, then each repo implements in parallel and is validated against the contract. The wave order, contract, and retry policy are fixed and deployment-owned; supply data only.
```

#### Token effect

Small fixed guidance cost per request while the plugin is active.

#### KV Cache effect

Prefix-stable while the plugin scope and guidance text are unchanged.

### Tool schema

#### What the model sees

The generated [`multi-repo` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-multi-repo) exposes `action` (required), `workspaceId` (required), plus `worktreeName` (run), `repoIds` (inspect), and `plan` / `contract` / `repoAssignments` (run). The wave script, retry policy, and workspace model are deployment-owned and absent from the call schema.

#### Token effect

Small fixed schema cost on each request where the tool is visible.

#### KV Cache effect

Prefix-stable while the definition and visibility are unchanged.

### Child requests and parent result

#### What the model sees

Each implement/validate child sees a standalone prompt carrying the frozen contract and its task; the contract repo's materialize child sees the contract content to write verbatim. The parent sees only the original call and one terminal result with the round count, per-repo output, and failing repos.

#### Token effect

Every wave pays for N fresh child contexts (one per repo per wave). The frozen contract is repeated in each child prompt; `inspectMaxBytes` and `resultMaxChars` bound inspect and terminal text.

#### KV Cache effect

Each fresh child has an independent request cache. The parent result appends after the reusable request prefix.

## Known Limitations and Deferred Work

- **Git identity is soft** — the workspace `identity` is a prompt instruction, not enforced; the model may deviate and the repo's own git config is the fallback. Hard enforcement would require per-child env injection into the bash executor on the workflow `agent()` path, which has no existing hook.
- **No automatic PRs** — each repo commits to a worktree branch; opening PRs is the user's manual step.
- **Unbounded retry** — validation failures retry with no hard round cap; convergence is the orchestrator's decision and the user cancels via the parent step's signal.
- **Contract location is per-workspace** — one repo hosts the contract; cross-repo contract distribution beyond the contract repo is deferred (the wave inlines the contract content into each implement prompt, so other repos read it from there).
- **No durable orchestration state beyond the run record** — plan/contract are captured in the tool-call args; the run record reuses `tool-workflow/*`; there is no resumable multi-wave checkpoint across process restart. Worktrees survive a restart as ordinary git state, rediscoverable via `ctx.worktrees.list()`.
- **Inspect is git-only** — structure probing runs `git status` / `git ls-files`; language-specific structure (LSP, manifest parsing) is deferred.
