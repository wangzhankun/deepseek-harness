# @deepseek-ai/dsh-multi-repo-host

English | [中文](README.zh.md)

A `dsh` bundle plugin that mounts the multi-repo **host-plane** services and the browser panel over the `dsh-base` layer, for the `web` profile. Install it into the profile with `dsh plugin --profile web add ./packages/multi-repo/multi-repo-host`, which adds this package as a bundle layer (an ad-hoc `dsh --profile web --patch <this-bundle>/cordis.patch.yml` overlay also works). The bundle patch inserts:

- `multi-repo-workspace` — `ctx.multiRepoWorkspaces` (durable workspace entity: repos + contract location + git identity) and `ctx.worktrees` (git worktree add/remove/list). See [`@deepseek-ai/dsh-multi-repo-workspace`](../multi-repo-workspace/README.md).
- `multi-repo-host-runtime` — this package's runtime plugin, registering the deployment-level system-prompt section framing multi-repo orchestration for the main agent.
- `multi-repo-client` — the browser panel that drives the workspaces through `@deepseek-ai/dsh-multi-repo-client` (the sidebar `multi-repo` region).

The wave-only `multi-repo` **tool** is NOT on this host bundle: it is an **agent-preset** row. Its `run` action injects `ctx.workflowEngine`, which the `web` profile provides per-preset under `isolate: { workflowEngine: true }` (not on the host plane), so the `standard` preset mounts `tool-multi-repo` in such a group — the same pattern it uses for `tool-workflow`. See [`@deepseek-ai/dsh-tool-multi-repo`](../tool-multi-repo/README.md) and the `standard` preset at `apps/cli/config/agent-presets/standard/agent.cordis.yml`.

The multi-repo workspace CRUD RPC namespace and the main-agent task-boot path land on the api-proxy host; the browser UI ships in `@deepseek-ai/dsh-multi-repo-client`.

The `web` profile (the `--profile web` base the bundle overlays) provides the api-proxy host, the user-questions provider, and the webserver the UI needs; the bundle adds the multi-repo host services and panel on top, and the preset adds the tool.

## Usage

```sh
dsh plugin --profile web add ./packages/multi-repo/multi-repo-host
pnpm dsh web
```

Open the printed URL, create a multi-repo workspace through the UI, register repos, set the contract location, then submit a task. The main agent the task spawns (on the `standard` preset, which carries the `multi-repo` tool) calls it to fan out per-repo implementation in parallel worktrees.

## Render intent

The bundle adds no model-facing render surface; it mounts services and a browser panel. The deployment-level system-prompt section is a small fixed cost per request while the bundle is active; the tool's own prompt section ships with the tool in the preset.

## Known Limitations and Deferred Work

- The browser UI lives in `@deepseek-ai/dsh-multi-repo-client`; this bundle inserts it as a roster row but does not own its implementation.
- The `multi-repo` tool ships in the `standard` preset, not this bundle, because it needs the preset's per-session `workflowEngine` realm. Profiles/presets other than `standard` that want multi-repo must add the tool to their own preset under an `isolate: { workflowEngine: true }` group.
