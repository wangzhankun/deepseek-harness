# @deepseek-ai/dsh-tool-multi-repo

English | [中文](README.zh.md)

The model-facing `multi-repo` tool coordinates one cross-repo requirement across pre-registered repositories. A root agent inspects each repository, then drafts a plan plus a frozen contract and submits them; the tool gets ONE human approval (which freezes the contract), then runs a fixed wave script through [`ctx.workflowEngine`](../../workflow/workflow/README.md): materialize the contract, implement each repo in parallel against the frozen contract, validate each repo, and auto-retry failures. Each repo's subagent runs rooted in its own repository (via the per-call `cwd` extension) and commits there; the user opens PRs manually. The [multi-repo Agent Note](../../../.agents/notes/implemented/architecture/2026-08-16-multi-repo-orchestration-tool.md) owns the design.

## Contract

`multi-repo({ action, ... })` has two actions:

- **`inspect`** — runs read-only `git status` / `git ls-files` in each registered repo (via raw `ctx.subprocess.spawn`, unfenced like `tool-fs-search`'s ripgrep) and returns each repo's branch, dirty flag, and tracked files. The root agent uses this to draft a plan and contract.
- **`run`** — takes `{ plan, contract: { kind, content }, repoAssignments: [{ repoId, task }] }`, validates every assignment repo is registered, asks for ONE plan approval, then runs the fixed wave script.

The plan and contract are the approval review detail. The contract is **frozen at approval**: it is immutable within one run, materialized verbatim into the contract repo first, and each repo implements against the frozen text. The contract evolves only between tasks, when the root agent drafts a new one for the next `run`.

The wave order is fixed and deployment-owned: contract-materialize → per-repo implement (parallel) → per-repo validate (parallel) → retry failing repos. The model supplies data only; it cannot alter the wave order, contract, or retry policy. `parallel()` + `await` is the wave barrier; `pipeline()` is not used.

Validation failures auto-retry with no hard round cap; convergence is the orchestrator's call and the user may cancel via the parent step's signal. The terminal result reports rounds, per-repo implement output, and repos still failing validation.

The persisted registry lives under the `multi-repo` settings namespace in `~/.dsh/settings.yaml`: `{ repos: [{ id, path, role }], contract: { repoId, path }, identity: { name, email } }`. It is editable (add/remove repos) and hot-reloaded. The namespace is `multi-repo`, not `workspace` — that noun is taken by `ctx.workspaceRegistry`.

## Commits

Each repo's implement subagent runs with its `header.cwd` set to that repo's path (the per-call `cwd` extension). The bash-sandbox `workspace-write` fence is bound to the session cwd, so it naturally covers that repo; the subagent commits with its ordinary bash tool. Git authorship is soft: the registry `identity` is baked into the implement prompt as a `git -c user.name=… -c user.email=…` instruction; the model may deviate and the repo's own git config is the fallback.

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
| `approvalDetailMaxChars` | `12000` | Max characters of the plan+contract in the approval detail. |
| `resultMaxChars` | `16384` | Max characters of the rendered terminal result text. |

All config values are normalized and validated when the plugin applies, including direct application outside Loader schema normalization.

## Model Experience

### System prompt

#### What the model sees

Every parent request in this plugin's registration scope receives the fixed guidance below.

##### multi-repo guidance

```markdown
Use the multi-repo tool ONLY when the user asks for cross-repo coordinated work spanning multiple pre-registered repositories. First call it with action "inspect" to gather each repo's structure, then draft a plan plus a frozen contract and call it with action "run". The run asks for ONE plan approval before dispatch; the contract is frozen at approval and materialized first, then each repo implements in parallel and is validated against the contract. Each repo commits its own work; the user opens PRs manually.
```

#### Token effect

Small fixed guidance cost per request while the plugin is active.

#### KV Cache effect

Prefix-stable while the plugin scope and guidance text are unchanged.

### Tool schema

#### What the model sees

The generated [`multi-repo` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-multi-repo) exposes `action` (required), plus `repoIds` (inspect), and `plan` / `contract` / `repoAssignments` (run). The wave script, retry policy, registry schema, and approval flow are deployment-owned and absent from the call schema.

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

- **Git identity is soft** — the registry `identity` is a prompt instruction, not enforced; the model may deviate and the repo's own git config is the fallback. Hard enforcement would require per-child env injection into the bash executor on the workflow `agent()` path, which has no existing hook.
- **No automatic PRs** — each repo commits to a local branch; opening PRs is the user's manual step.
- **Unbounded retry** — validation failures retry with no hard round cap; convergence is the orchestrator's decision and the user cancels via the parent step's signal.
- **Contract location is per-registry** — the one-time onboarding picks one registered repo to host the contract; cross-repo contract distribution beyond the contract repo is deferred.
- **No durable orchestration state beyond the run record** — plan/contract are captured in the tool-call args; the run record reuses `tool-workflow/*`; there is no resumable multi-wave checkpoint across process restart.
- **Inspect is git-only** — structure probing runs `git status` / `git ls-files`; language-specific structure (LSP, manifest parsing) is deferred.
