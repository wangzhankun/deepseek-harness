# Agent Note: Multi-repo workspace entity + git worktree service — durable multi-repo workspace records

Status: implemented

English | [中文](2026-08-16-multi-repo-workspace-package.zh.md)

## Problem

The multi-repo orchestration tool ([note](2026-08-16-multi-repo-orchestration-tool.md)) persisted its registry of configured repos under a `multi-repo` settings namespace and ran each repo's implement subagent rooted at `repo.path` — the repo's own working tree. That had two limits the UI-driven design removes:

1. The registry was a flat, human-edited YAML section with no transactional mutation marker; add/remove repo and set-contract had no recovery story across an interrupted write.
2. A task that needed parallel development on the same repo (two features at once) could not: every run worked the repo's main working tree, so concurrent tasks stomped each other's branch. There was no `git worktree` primitive anywhere in the harness.

The UI-driven multi-repo design (human creates a workspace, configures repos, submits a task that names a worktree) needs both a durable, recoverable workspace entity and a per-task git worktree service. Neither existed.

## Decision

A new Consumer package `@deepseek-ai/dsh-multi-repo-workspace` over existing services (`ctx.storageDomain`, `ctx.subprocess`), mirroring `@deepseek-ai/dsh-workspace`'s domain-entity skeleton. It declares two host services, no new Service Definition:

- `ctx.multiRepoWorkspaces` (`MultiRepoWorkspaceRegistry extends Service`, `inject: ['storageDomain']`) — a `MultiRepoWorkspace` entity that is **not** the session-grouping `ctx.workspaceRegistry` workspace. A workspace = a titled set of `{ id, path, role }` repos plus an optional `ContractLocation` and `GitIdentity`. It persists through a storage-domain (`defineDomain` + zod record schema + a `pendingMutation` marker + startup `validateStoredState`), not a settings namespace. The pending marker gives create/delete a recoverable two-write story the settings namespace lacked; startup validates the stored state (duplicate repo ids, contract repoId must resolve, order/table divergence) and fails loud.
- `ctx.worktrees` (`WorktreeService extends Service`, resolves `ctx.subprocess` lazily per call) — the new git worktree primitive. `create(repoPath, name)` runs `git -C <repo> worktree add -b <name> <repo>/.dsh-worktrees/<name>` idempotently; `remove` and `list` round it out. The name becomes both branch and directory, so it must be a normalized string with no path separators. Parallel tasks use distinct names, so each repo's worktrees never interfere.

The package adds no session event vocabulary and no model-facing tool. It reuses `tool-workflow/*` through the orchestration tool's recorder (unchanged). The package invariant companion cross-checks the registry cache against the durable `workspaces` table on every `domain/changed`, mirroring the workspace package's companion.

This is the persistence + worktree foundation the upcoming `multi-repo-host` bundle and the `tool-multi-repo` refactor depend on; it carries no multi-repo orchestration behavior itself.

## Alternatives considered

- **Extend the existing `ctx.workspaceRegistry` (session-grouping) workspace to carry a `repos` field.** Rejected: it conflates two responsibilities (a session account vs a repo set) and forces a schema migration on the session entity. The session `workspace` noun is reserved (the orchestration-tool note calls this out). A separate entity keeps each abstraction tied to one current consumer.
- **Keep the multi-repo registry in a settings namespace.** Rejected: a human-editable YAML section with no recovery story is the wrong primitive for a UI-owned workspace whose add/remove/set-contract mutations must survive an interrupted write. The storage-domain's `pendingMutation` marker + startup validation is the workspace package's proven pattern; it fits transactional/recoverable mutation, which is exactly what the UI CRUD path needs.
- **Make `ctx.worktrees` a workflow-agent isolation mode (like the existing `isolation: 'worktree'` workflow option).** Rejected: that mode is a workflow-agent concern scoped to one `agent()` call. The multi-repo design needs the worktree created *before* the wave starts (so every repo's child is rooted in its worktree) and named consistently across repos for one task. A host service the bundle's task-boot path calls is the right altitude.

## Consequences

- A new `multi-repo-workspace` storage domain (name `multirepo`, version 1) holds durable workspace records. Adding/removing repos, setting the contract, and reordering all funnel through one `mutate` per write that stamps `updatedAt`; removing the contract's host repo clears the contract (a contract cannot live in an unregistered repo).
- The `multi-repo` settings namespace is retired from the orchestration tool in the upcoming refactor (PR 2); this package replaces it. The tool reads contract/identity from `ctx.multiRepoWorkspaces.get(workspaceId)` instead.
- A `git worktree` primitive now exists in the harness, usable by any host. The orchestration tool's `run` resolves per-repo worktree paths (`<repo>/.dsh-worktrees/<task-name>`) into `scriptArgs` via `ctx.worktrees.create` (idempotent), so each repo's implement/validate child runs rooted in its own worktree — the per-call `cwd` extension carries it through.
- The package owns no durable run/orchestration state beyond the workspace record; worktrees are git state on disk, rediscoverable via `list()` but not tracked in the durable record.
