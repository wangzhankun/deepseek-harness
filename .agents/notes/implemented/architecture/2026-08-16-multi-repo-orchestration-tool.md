# Agent Note: Multi-repo orchestration tool — frozen contract, one approval, per-repo cwd

Status: implemented

English | [中文](2026-08-16-multi-repo-orchestration-tool.zh.md)

## Problem

A cross-repo requirement (one feature touching an API repo, a client repo, and a docs repo) lands today as independent agent sessions the human steers separately, with no single owner of the shared contract that keeps them consistent. The harness had no orchestration primitive that fans one requirement out to one subagent per repository, holds a frozen contract as the single source of truth, and validates each repo against it.

Two constraints shaped the design. First, the contract must be frozen before execution: within one task the contract is immutable (the model cannot alter it mid-run), and it evolves only between tasks when a new plan is drafted. Second, the plan needs one human approval before any dispatch — the user sees the plan and the contract together and approves both at once.

## Decision

A new Consumer package `@deepseek-ai/dsh-tool-multi-repo` over existing services (`ctx.workflowEngine`, `ctx.userQuestions`, `ctx.settings`, `ctx.subagents`, `ctx.subprocess`), modeled on `tool-ralph`. It declares no new Service Definition and no new Provider: the orchestration logic is a fixed, args-driven wave script owned by the tool, not a service contract with multiple backends or consumers. A `ctx.multiRepo` seam is deferred until a second consumer or backend appears — splitting it now would violate "tie each abstraction to a current consumer" and "don't split preemptively."

The wave runs through the workflow engine's `parallel()` + `await` (which is the wave barrier; `pipeline()` is not used because it has no cross-stage barrier): materialize the frozen contract into the contract repo, then implement each repo in parallel against it, then validate each repo in parallel, then retry failures. The model supplies data only; it cannot alter the wave order, contract, or retry policy.

The one-time approval uses `ctx.userQuestions.ask` with `intent: { kind: 'plan-review', approve }`, the plan+contract as the review `detail`, and `agent: exec.agent` (the live root). This reuses the plan-review intent; no new intent kind is needed. The caller must be the live runtime root (`CALLER_NOT_LIVE` / `DELEGATED_CALLER`), so a dispatched subagent cannot ask.

The contract is frozen at approval: the root agent drafts `{ plan, contract, repoAssignments }` as args, the tool validates them, and once approved the contract is materialized verbatim into the contract repo first (mechanical, not evolving) before any repo implements. The contract evolves only between tasks, when the root agent drafts a new one.

## Per-call cwd extension

The single cross-cutting change is an optional per-call `cwd` on `SubagentStartRequest`, threaded through `childSessionMeta` (which prefers it over the parent session cwd), the in-process driver, the out-of-process providers' `resolveChildCwd` / ACP's local `resolveCwd`, and the workflow `agent()` opts passthrough chain (`SUPPORTED_AGENT_OPTIONS` → `ChildStartRequest` → host `startChild`). It is unconditional — no new `SubagentCapabilities` flag — because every provider can honor it.

This extension is justified beyond this one capability: multi-repo fan-out, multi-workspace child agents, and remote-sandbox children all need a child rooted in a directory other than the parent's. The worker↔host boundary does no field filtering (`ChildStartRequest` is the wire shape), so the new optional field crosses untouched; the host `startChild` is the one place that manually copies it. `childSessionMeta` has a second caller (continuable children) that stays valid unchanged via the optional trailing parameter.

This extension realizes "each repo's subagent commits in its own repo": with the child `header.cwd` set to the repo path, the bash-sandbox `workspace-write` fence (bound to the session cwd) naturally covers that repo, so the subagent commits with its ordinary bash tool — no raw-subprocess git, no `danger-full-access`.

## Durable record

The tool adds no new session event vocabulary. It reuses the existing `tool-workflow/*` events (`run-start`, `agent-start`, `agent-end`, `run-end`) by registering its own recorder that appends them for the runs it starts, mirroring `tool-workflow`'s recorder. Plan and contract are captured in the tool-call args (model-visible, logged by the tool framework); the approval is logged by `userQuestions`. The package invariant is an explained-empty companion: the tool owns no independent event stream.

## Limitations

Git authorship is soft: the registry `identity` is baked into the implement prompt as a `git -c user.name=… -c user.email=…` instruction, not enforced — the model may deviate and the repo's own git config is the fallback. Hard enforcement would require per-child env injection into the bash executor on the workflow `agent()` path, which has no existing hook. No automatic PRs: each repo commits to a local branch and the user opens PRs manually. Retry is unbounded; convergence is the orchestrator's decision and the user cancels via the parent step's signal.

## Consequences

- A new `cwd` field on `SubagentStartRequest` is now part of the subagent public contract, threaded through the in-process driver and every out-of-process provider. Any future subagent consumer can pin a child to a directory other than the parent's — the multi-repo tool, multi-workspace agents, and remote-sandbox children all rely on it.
- The `agent()` workflow hook accepts `cwd`, so any workflow script can root a child in a specific path. The worker↔host boundary carries it untouched because `ChildStartRequest` is the wire shape.
- The `multi-repo` settings namespace is a persisted, hot-reloadable registry under `~/.dsh/settings.yaml`, distinct from `ctx.workspaceRegistry` (a session-grouping entity). The noun `workspace` stays reserved.
- The tool adds no new session event vocabulary; it reuses `tool-workflow/*` through its own recorder. New durable multi-repo state is deferred until a consumer needs to reconstruct it from the log independently of the workflow run record.

## Alternatives considered

- A new `ctx.multiRepo` Service Definition with its own Provider was rejected: the orchestration logic is a fixed args-driven wave script owned by one Consumer, with no second backend or consumer. Splitting the seam now would violate "tie each abstraction to a current consumer." A seam is deferred until a real second role appears.
- Route B (self-built `ctx.agents.create({meta:{cwd}})` per repo with `Promise.all` barriers) was rejected: it re-implements the workflow engine's parallel/barrier/durable-record machinery that route A reuses for free. The only advantage of B — per-child `setup` customization — is not needed here because each repo's subagent commits with its ordinary bash tool under the cwd-pinned sandbox fence.
- Authoring new `orchestrator/*` session events for plan-proposed/approved/validation-failed was rejected: the plan and contract are captured in the tool-call args (model-visible, logged by the tool framework), the approval is logged by `userQuestions`, and the run record reuses `tool-workflow/*`. Per-round validation failures are operational (narrated via `log()`, surfaced in the final summary), not model-visible state that must be reconstructable.
- Hard git-identity enforcement via per-child bash env injection was deferred: there is no existing hook on the workflow `agent()` path to inject env into a child's bash executor, and soft prompt-based identity plus the repo's own git config is adequate for the pre-release foundation.
