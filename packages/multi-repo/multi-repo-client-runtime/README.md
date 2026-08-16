# @deepseek-ai/dsh-multi-repo-client-runtime

English | [中文](README.zh.md)

The client runtime for multi-repo workspaces: `ctx.multiRepo`, a `MultiRepoManager` driving the `api.multiRepo.*` RPC namespace. The browser UI (`@deepseek-ai/dsh-multi-repo-client`) renders the manager's snapshot and calls its methods; this package owns the read/write surface and the plain-data snapshot.

## Shape

`ctx.multiRepo` (a `MultiRepoManager`) exposes:

- `subscribe(listener)` — subscribe to snapshot changes; returns an unsubscribe function.
- `current` — the current `MultiRepoListSnapshot` (plain data; callers must not mutate).
- `refresh()` — load the workspace list; sets the snapshot to `loading` then `ready`/`error`.
- `create(title)` / `delete(workspaceId)` — create/delete a workspace; refreshes the snapshot.
- `setRepo(workspaceId, repo)` / `removeRepo(workspaceId, repoId)` — add/replace/remove a repo; upserts the workspace.
- `setContract(workspaceId, location | null)` / `setIdentity(workspaceId, identity | null)` — set or clear the contract location / git identity; upserts the workspace.
- `createWorktree(repoPath, name)` / `removeWorktree(repoPath, name)` / `listWorktrees(repoPath)` — manage per-task git worktrees.

Methods reject with the `RpcError` on failure; a list failure lands the snapshot in the `error` state.

The snapshot is a cache of the host's `multiRepo.*` responses — the host owns the source of truth. Unlike the session workspace manager, this owns no streaming frame machinery: multi-repo workspaces are read by a single list call and mutated by unary calls that return the updated workspace; the manager upserts each into its snapshot and refreshes after list-changing mutations.

## Model Experience

### Snapshot and RPC

#### What the model sees

Nothing. `ctx.multiRepo` serves the browser UI only: the package registers no tools, injects no prompts, and writes no session events, so no request field carries this package's data.

#### Token effect

Zero direct tokens on every request.

#### KV Cache effect

Independent of live requests: the package never touches a request prefix, so it cannot invalidate provider cache reuse.

## Known Limitations and Deferred Work

- The manager does not replay host `domain/changed` frames; it refreshes by re-issuing `multiRepo.list` after each mutation. A streaming changed-frame optimization is deferred until the browser UI needs it.
- The browser React UI ships in `@deepseek-ai/dsh-multi-repo-client`, not here.
