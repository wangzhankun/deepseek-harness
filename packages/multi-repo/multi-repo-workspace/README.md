# @deepseek-ai/dsh-multi-repo-workspace

English | [中文](README.zh.md)

Multi-repo workspace entity registry (`ctx.multiRepoWorkspaces`) plus git worktree service (`ctx.worktrees`) for the DeepSeek Harness. A multi-repo workspace is **not** the session-grouping `ctx.workspaceRegistry` workspace: it owns a titled set of configured repositories plus an optional contract location and git identity, persisted through the domain data form. Consumers see the `MultiRepoWorkspace` interface; the entity implementation stays package-private.

The orchestration tool (`@deepseek-ai/dsh-tool-multi-repo`) and the UI bundle (`@deepseek-ai/dsh-multi-repo-host`) consume this package. The design rationale lives in the [multi-repo Agent Note](../../../.agents/notes/implemented/architecture/2026-08-16-multi-repo-orchestration-tool.md).

## Shape

- `ctx.multiRepoWorkspaces.create(title)` — creates a new workspace with no repos, prepended to durable registry order. The title is display only; duplicates across workspaces are allowed.
- `ctx.multiRepoWorkspaces.get(id)` / `list()` — cache-served lookups. `list()` is synchronous and follows durable registry order.
- `ctx.multiRepoWorkspaces.delete(id)` — removes the workspace registration and its order entry. Unknown ids return `false`; a removed record returns `true`. A table-write failure restores the prior order and published entity.
- `ctx.multiRepoWorkspaces.insertBefore(id, before?)` — moves a registered workspace within durable registry order, DOM-insertBefore-like.
- `MultiRepoWorkspace.setRepo({ id, path, role })` — adds or replaces a repo by id. A repo id already present is overwritten (path/role updated); a new id is appended.
- `MultiRepoWorkspace.removeRepo(repoId)` — removes a repo by id. Idempotent for an unknown id. Removing the repo that hosts the current contract clears the contract location (a contract cannot live in an unregistered repo).
- `MultiRepoWorkspace.setContract({ repoId, path } | null)` — sets or clears the contract location. `repoId` must name a currently registered repo.
- `MultiRepoWorkspace.setIdentity({ name, email } | null)` — sets or clears the per-workspace git authorship.
- `MultiRepoWorkspace.setTitle(title)` — rewrites the display title.

`storageDomain` is the only startup dependency (no `sessionPersistence`: this workspace owns no session account). Create and delete persist an explicit pending-mutation marker before their record and order can diverge; startup completes only the marked mutation, then clears the marker. An unmarked order/table mismatch, a duplicate repo id, or a contract repoId not in the repo set fails loud at startup.

## Worktree service

`ctx.worktrees` resolves `ctx.subprocess` (the local process-tree provider) lazily at each call, so the plugin loads without it; a method call fails loud when the service is absent.

- `ctx.worktrees.create(repoPath, name)` — runs `git -C <repo> worktree add -b <name> <repo>/.dsh-worktrees/<name>` and returns the worktree path. Idempotent: an existing worktree at the canonical path is reused. The name becomes both the branch and the directory; it must be a non-empty normalized string with no path separators.
- `ctx.worktrees.remove(repoPath, name)` — removes a worktree and deletes its branch. Idempotent for a missing worktree.
- `ctx.worktrees.list(repoPath)` — lists worktrees via `git worktree list --porcelain`, marking the main checkout (the first entry in a non-bare repo).

Parallel tasks use distinct worktree names, so each repo's worktrees never interfere: a task names a worktree, and every repo in the workspace gets its own `git worktree add` under that name.

## Model Experience

### Workspace records and worktrees

#### What the model sees

Nothing. `ctx.multiRepoWorkspaces` and `ctx.worktrees` serve host-side consumers only: the package registers no tools, injects no prompts, and writes no session events, so no request field ever carries this package's data. The model reaches multi-repo work indirectly, through the orchestration tool's `run` action and the host bundle's main-agent boot.

#### Token effect

Zero direct tokens on every request.

#### KV Cache effect

Independent of live requests: the package never touches a request prefix, so it cannot invalidate provider cache reuse.

## Known Limitations and Deferred Work

- **No worktree name collision handling beyond fail-loud** — two tasks cannot share a name (the same branch). `git worktree add` of an existing branch rejects; the UI should check `list()` before proposing.
- **Worktree paths are not persisted** — worktrees are git state on disk; this package creates and removes them on demand but does not track them in the durable record. A task's worktrees survive a restart only because they are ordinary git worktrees, rediscoverable via `list()`.
- **No cross-repo contract distribution** — the contract lives in one repo's worktree; the wave script inlines the contract content into each implement child prompt, so other repos read it from there.
