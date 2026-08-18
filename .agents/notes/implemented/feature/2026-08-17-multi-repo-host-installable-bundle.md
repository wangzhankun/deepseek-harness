# Agent Note: Multi-repo-host as an installable bundle plugin

Status: implemented

English | [中文](2026-08-17-multi-repo-host-installable-bundle.zh.md)

## Problem

The multi-repo feature on `feat/multi-repo` is code-complete end-to-end (browser panel → `ctx.multiRepo` manager → `api.multiRepo.*` RPC → `ctx.multiRepoWorkspaces` host service, all wired), but the `@deepseek-ai/dsh-multi-repo-host` package was not an installable bundle, so a user could not actually mount it. The `--patch` overlay the README documented failed at load with `Cannot find package '@deepseek-ai/dsh-tool-multi-repo'`, and no multi-repo panel appeared in the browser.

Three packaging gaps caused this:

1. The package declared `dsh: {}` — no `dsh.bundle` field. `dsh plugin add`'s `exportsPatch` check (`apps/cli/src/plugin.ts`) only recognizes a package as a profile layer when `dsh.bundle.patch` is defined, so the bundle could never be installed as a layer (only `--patch`-ed).
2. Required plugins sat in `peerDependencies`, with `dependencies: {}` empty. The profile's `pnpm-workspace.yaml` sets `autoInstallPeers: false`, so pnpm never installed `dsh-multi-repo-workspace`, `dsh-tool-multi-repo`, or `dsh-system-prompt` into the profile — the `--patch` rows could not resolve. The repo convention (every shipped bundle) puts required plugins in `dependencies` (`workspace:^`), reserving `peerDependencies` for the shared framework contract (`cordis`, `dsh-invariants`).
3. `cordis.patch.yml` inserted three host rows but no `multi-repo-client` roster row, so the browser panel was never served. The `client-modules` node half auto-scans mounted entries for `dsh.client` declarations to compose `window.__DSH_BOOT__`; a package not in the roster is invisible to the browser.

## Decision

Make `dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` the single install command. Concretely, in `packages/multi-repo/multi-repo-host`:

- `package.json`: add `dsh.bundle.patch`; move `dsh-multi-repo-workspace`, `dsh-tool-multi-repo`, `dsh-system-prompt` from `peerDependencies` to `dependencies` and add `dsh-multi-repo-client` + `dsh-multi-repo-client-runtime` (the latter two are not pulled by base/web-app, so the bundle must declare them); keep only `cordis` + `dsh-invariants` as peers; reorder `files` so `cordis.patch.yml` precedes `lib/types/**/*.d.ts` to match `dsh-base`.
- `cordis.patch.yml`: add `- id: multi-repo-client; name: '@deepseek-ai/dsh-multi-repo-client'` to the existing `insert` block (same shape as `ui-sidebar` — the package's own `dsh.client.inject` is read from its manifest, not repeated on the row).
- README: the documented usage becomes `dsh plugin --profile web add …` + `pnpm dsh web`; the "Known Limitations" bullet claiming the `multiRepo.*` RPC is unwired is removed (it shipped: `rpc-map.ts:54-63` + `api-proxy.ts:3734+` + `client-runtime/manager.ts`).

Supporting gate fixes the branch had left red (all pre-existing on `feat/multi-repo`, fixed here so the bundle passes hygiene): `tsconfig.base.json` wildcard `@deepseek-ai/dsh-*` gained `./packages/multi-repo/*/src` (the five multi-repo packages had no path mapping, so `verify-cordis-config` source-plane resolution failed); `check-workspace-constraints.ts` `packageFileExtras` gained `dsh-multi-repo-host → ['cordis.patch.yml']`; `knip.json` gained a workspace for `multi-repo-host` (ignore `@deepseek-ai/.+` deps — name-referenced, no source imports, like `dsh-base`/`dsh-web-app`) and `multi-repo-client` (`.tsx` entry/project patterns); `multi-repo-client` dropped the unused `clsx` dependency; the connection test `err` helper is module-private (no spec imports it, unlike the runtime fake's `err`).

## Activation gaps — resolved by the host/preset split

After the bundle packaging above, `pnpm dsh web` still failed at activation: `2 entries did not activate — @deepseek-ai/dsh-tool-multi-repo: pending (workflowEngine, worktrees); @deepseek-ai/dsh-multi-repo-host: pending (worktrees)`. Two feature-code gaps caused this; both are fixed by the [host/preset split note](2026-08-17-multi-repo-host-preset-split.md):

1. **`ctx.worktrees` was never mounted.** `WorktreeService` was exported but no `ctx.plugin(WorktreeService)` existed — the `multi-repo-workspace` package default mounted only `MultiRepoWorkspaceRegistry`. Fixed by making that package's default a function-plugin mounting both services.
2. **`tool-multi-repo` hard-injects `workflowEngine`** (`tool-multi-repo/src/index.ts:51`), which the `web` profile provides per-preset, not on the host plane. Fixed by moving the tool off the host bundle and into the `standard` preset under an `isolate: { workflowEngine: true }` group (the `tool-workflow` pattern). The `multi-repo-client` browser panel was likewise missing from `window.__DSH_BOOT__` because the `dsh.client` package was not resolvable from `apps/cli`'s dependency graph (the profile module-fallback BFS root); fixed by adding the multi-repo packages to `apps/cli/package.json`.

With both fixed, `dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` + `pnpm dsh web` boots cleanly: no pending entries, the multi-repo panel is in the boot graph and served at `/plugins/@deepseek-ai/dsh-multi-repo-client/client.js`, and the `multi-repo` tool is in the agent's catalog via the `standard` preset.

## Alternatives considered

- **Keep the bundle `--patch`-only (no `dsh.bundle` declaration).** Rejected: `--patch` requires the user to remember the file path on every launch, it cannot be reconciled into the profile's `dsh.profile.bundles` layer stack, and it gave no signal that the package's plugins were missing from the profile (the `Cannot find package` failure was the first symptom). An installable bundle is the repo's supported model for every other surface.
- **Ship the browser UI from inside `dsh-multi-repo-host` instead of a separate `dsh-multi-repo-client` package.** Rejected: the host/client split is the repo's universal `dsh.client` convention — the host bundle inserts a roster row, the browser package owns its own `dsh.client` declaration, `inject` list, and build. Folding the panel into the host bundle would force a host-side package to ship a browser bundle and break the host/client artifact-plane separation.
- **Put the required plugins back in `peerDependencies` and document that the user must `dsh plugin add` each one.** Rejected: `autoInstallPeers: false` makes peerDeps invisible to the profile install, so every user would hit the same `Cannot find package` failure; and a bundle's required plugins are its own deployment contract, not a framework-level peer expectation. The convention across `dsh-base` and `dsh-web-app` (plugins in `dependencies`, peers for `cordis`/`dsh-invariants` only) is the correct altitude.

## Consequences

- `dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` is the supported install path; the profile's `dsh.profile.bundles` gains `@deepseek-ai/dsh-multi-repo-host` as a third layer over base + web-app, and `reconcilePlugins` recognizes it (no "declares no dsh.bundle" warning).
- The bundle's required plugins now travel with it: `pnpm add` of the bundle installs `dsh-multi-repo-workspace`, `dsh-tool-multi-repo`, `dsh-system-prompt`, `dsh-multi-repo-client`, and `dsh-multi-repo-client-runtime` into the profile, so the patch rows resolve.
- Cost: the activation gaps (§ Activation is still blocked) mean the bundle installs and loads but does not yet come up. The honest `## Activation is still blocked` section records that the deferred work is in the multi-repo feature code, not in this bundle's packaging — a follow-up owns the `WorktreeService` mount and the `workflowEngine` decision.
- The branch's pre-existing hygiene red (tsconfig path mappings, the constraints allowlist, knip workspaces, the unused `clsx`, the connection `err` export) is cleared for the multi-repo packages as a side effect, so the bundle passes the same gates the shipped bundles do.

## Verification

- `pnpm run build`, `pnpm run knip`, `pnpm run constraints`, `pnpm run publint`, `verify-package-invariants`, `verify-built-package-invariants`, `verify-node-next-types` all pass with no multi-repo violations.
- `verify-cordis-config` no longer reports the multi-repo-host patch rows (the `tsconfig.base.json` wildcard maps them); one pre-existing `examples/headless-agent` snapshot subpath reference remains, unrelated to this bundle.
- `dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` installs the package, adds it to `dsh.profile.bundles`, and symlinks it; no "declares no dsh.bundle" warning (the declaration is recognized).
- Activation fails as documented above (the remaining feature gaps), not with `Cannot find package`.
