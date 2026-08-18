# Agent Note: Multi-repo host-plane vs agent-preset-plane split

Status: implemented

English | [中文](2026-08-17-multi-repo-host-preset-split.zh.md)

## Problem

The multi-repo feature failed to activate on the `web` profile: `tool-multi-repo` stayed `pending (workflowEngine, worktrees)` and `multi-repo-host-runtime` stayed `pending (worktrees)`. The bundle packaging ([installable-bundle note](2026-08-17-multi-repo-host-installable-bundle.md)) made it installable, but two code-level gaps in *where* multi-repo's pieces were mounted blocked activation:

1. `ctx.worktrees` was never provided: `WorktreeService` was exported from `multi-repo-workspace` but the package default mounted only `MultiRepoWorkspaceRegistry`.
2. `tool-multi-repo` hard-injects `ctx.workflowEngine`, but the `web` profile provides `workflowEngine` **per preset** (the `standard` preset mounts `workflow-worker-thread` under `isolate: { workflowEngine: true }`), not on the host plane. The tool was mounted on the host plane (via `multi-repo-host/cordis.patch.yml`), so it could never resolve its `workflowEngine` dependency. A secondary gap: the `multi-repo-client` browser panel was not in `window.__DSH_BOOT__` because the `dsh.client` package was not resolvable from `apps/cli`'s dependency graph (the profile module-fallback BFS root).

## Decision

Split multi-repo along the same host-plane / agent-preset-plane line the repo already uses for `tool-workflow`:

- **Host plane (process-wide):** the durable workspace entity (`ctx.multiRepoWorkspaces`), the stateless git worktree service (`ctx.worktrees`), the deployment-level system-prompt section, and the browser panel. These mount via the `dsh-multi-repo-host` bundle.
- **Agent preset plane (per-session):** the wave-only `multi-repo` tool. It injects `ctx.workflowEngine`, so it ships in the `standard` preset under `isolate: { workflowEngine: true }` beside a `workflow-worker-thread` provider — exactly the `tool-workflow` pattern. The tool reads `ctx.multiRepoWorkspaces`, `ctx.subprocess`, and `ctx.worktrees` from the host plane like any preset tool reads a host registry.

Concretely:

1. `multi-repo-workspace/src/index.ts` default became a function-plugin mounting both `MultiRepoWorkspaceRegistry` and `WorktreeService` (was class-only, never mounting `worktrees`). Named class exports preserved.
2. `multi-repo-host/cordis.patch.yml` dropped the `multi-repo-tool` row (the tool is no longer host-mounted).
3. `standard` preset gained a `multi-repo` `cordis:group` with `isolate: { workflowEngine: true }` containing `tool-multi-repo`, mirroring the preset's `delegation` group.
4. `apps/cli/package.json` added `dsh-multi-repo-host`, `dsh-multi-repo-workspace`, `dsh-multi-repo-client`, `dsh-multi-repo-client-runtime` (and `dsh-tool-multi-repo`) to `dependencies`, so the profile module-fallback BFS links them into the profile's `node_modules` and `multi-repo-client` becomes resolvable for the client-modules node's `window.__DSH_BOOT__` scan. (`dsh-multi-repo-host` is installed by the user via `dsh plugin add`; its transitive `dsh.client` deps still need to be in `apps/cli`'s graph because the fallback BFS roots there, not at the profile's installed bundle.)
5. `multi-repo-host/package.json` dropped `dsh-tool-multi-repo` from `dependencies` (the tool is a preset row now, resolved via `apps/cli`'s deps).
6. All consumers of `multi-repo-workspace`'s default class import (`integration.spec.ts`, `tool-multi-repo/tests/*`, `multi-repo-workspace/tests/*`, `api-proxy-multi-repo.spec.ts`) switched to the named `MultiRepoWorkspaceRegistry` import.

`tool-multi-repo`'s `inject` array is unchanged: `workflowEngine` stays a required inject, now satisfied by the preset's per-session realm rather than a host service. The fix is *where the tool is mounted*, not *what it injects*.

## Alternatives considered

- **Re-enable `workflow-worker-thread` on the web host plane.** Rejected: the web profile deliberately moved agent execution tools into presets (the `web-app/cordis.patch.yml:392` disable + comment explains why: the preset owns the agent plane, host-plane singletons collide across sessions). A host-plane `workflowEngine` would be process-global and shared across every session, breaking the multi-session isolation the preset architecture provides.
- **Make `tool-multi-repo`'s `workflowEngine` dependency lazy/optional.** Rejected: `inspect` would work but `run` would fail at call time with no engine — surfacing "installed but broken" to the model. The tool's `run` is its core capability; a half-working tool is worse than one that mounts only where its engine exists.
- **Mount `ctx.worktrees` inside the preset's `isolate` group** (beside `workflowEngine`). Rejected: `WorktreeService` is stateless (resolves `ctx.subprocess` per call, owns no per-session state), so isolating it per preset gains nothing and forces every multi-repo preset to remount an identical git wrapper. A host-plane stateless primitive matches "nothing per-session about it → host."
- **Fold the `bundle:multi-repo-host` deployment section into the tool's `tool:multi-repo` section.** Rejected: the deployment section frames the agent's *role* for a UI-driven multi-repo task (deployment-level, like the web-app surface sections); the tool section gives *tool-use* guidance. They are different altitudes; both staying (deployment on host, tool on preset) keeps each with its owning plane.

## Consequences

- `dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` + `pnpm dsh web` boots cleanly: no pending entries. The multi-repo panel is in `window.__DSH_BOOT__` and served; the `multi-repo` tool is in the agent catalog via the `standard` preset; `inspect` reads host `multiRepoWorkspaces`/`subprocess`; `run` fans out through the preset's per-session `workflowEngine`.
- Adding multi-repo to a profile/preset other than `standard` (headless, tui, a user preset) requires the user to add the `tool-multi-repo` row to that preset under an `isolate: { workflowEngine: true }` group — documented in the bundle README. The host bundle is profile-portable; the tool is preset-specific.
- The `multi-repo-workspace` package default is now a function-plugin, not a class. Consumers must import `MultiRepoWorkspaceRegistry` as a named export (the e2e and specs were updated). The `…/src/worktree.ts` sub-module default stays `WorktreeService`.

## Verification

- `pnpm run build`, `knip`, `constraints`, `verify-cordis-config` (no multi-repo-host/tool/preset violations), `publint`, `verify-package-invariants`, `verify-built-package-invariants`, `verify-node-next-types` all pass.
- `pnpm vitest run packages/multi-repo packages/host/apiproxy/tests/api-proxy-multi-repo.spec.ts` — 132 pass.
- End-to-end: `dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` then `pnpm dsh web` boots clean (no `pending` activation errors); `window.__DSH_BOOT__` contains `@deepseek-ai/dsh-multi-repo-client` (39 entries, +1), and `/plugins/@deepseek-ai/dsh-multi-repo-client/client.js` serves the real 9988-byte bundle.
