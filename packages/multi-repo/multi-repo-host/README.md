# @deepseek-ai/dsh-multi-repo-host

English | [中文](README.zh.md)

A `dsh` bundle plugin that mounts the multi-repo host services and the wave-only multi-repo tool over the `dsh-base` layer, for the `web` profile. Mount it with `dsh --profile web --patch <this-bundle>/cordis.patch.yml`. The bundle patch inserts:

- `multi-repo-workspace` — `ctx.multiRepoWorkspaces` (durable workspace entity: repos + contract location + git identity) and `ctx.worktrees` (git worktree add/remove/list). See [`@deepseek-ai/dsh-multi-repo-workspace`](../multi-repo-workspace/README.md).
- `multi-repo-tool` — the model-facing `multi-repo` tool (wave-only: inspect, or run a frozen contract across per-repo worktrees). See [`@deepseek-ai/dsh-tool-multi-repo`](../tool-multi-repo/README.md).
- `multi-repo-host-runtime` — this package's runtime plugin, registering the system-prompt section framing multi-repo orchestration for the main agent.

The browser UI ships separately in `@deepseek-ai/dsh-multi-repo-client`. The workspace CRUD RPC namespace and the main-agent task-boot path land on the api-proxy host.

The `web` profile (the `--profile web` base the bundle overlays) provides the api-proxy host, the user-questions provider, and the webserver the UI needs; the bundle adds the multi-repo services and tool on top.

## Usage

```sh
pnpm dsh web --patch packages/multi-repo/multi-repo-host/cordis.patch.yml
```

Open the printed URL, create a multi-repo workspace through the UI, register repos, set the contract location, then submit a task. The main agent the task spawns calls the `multi-repo` tool to fan out per-repo implementation in parallel worktrees.

## Render intent

The bundle adds no model-facing render surface; it mounts services and a tool whose own render intents are unchanged. The system-prompt section is a small fixed cost per request while the bundle is active.

## Known Limitations and Deferred Work

- The workspace CRUD RPC namespace and the main-agent task-boot path are added as a separate api-proxy extension; this bundle mounts the services and tool but does not yet wire the `multiRepo.*` RPC or the task-boot RPC.
- No browser UI ships in this package; `@deepseek-ai/dsh-multi-repo-client` owns it.
