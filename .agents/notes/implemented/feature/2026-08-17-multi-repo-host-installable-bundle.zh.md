# Agent Note: Multi-repo-host as an installable bundle plugin

Status: implemented

English | [中文](2026-08-17-multi-repo-host-installable-bundle.md)

## Problem

`feat/multi-repo` 分支上的多 repo 功能代码端到端完整(浏览器面板 → `ctx.multiRepo` 管理器 → `api.multiRepo.*` RPC → `ctx.multiRepoWorkspaces` host 服务,均已接好),但 `@deepseek-ai/dsh-multi-repo-host` 包不是可安装 bundle,用户实际无法挂载。README 记录的 `--patch` 叠加在加载时失败:`Cannot find package '@deepseek-ai/dsh-tool-multi-repo'`,浏览器里也没有 multi-repo 面板。

三个打包缺口导致此问题:

1. 包声明 `dsh: {}` —— 没有 `dsh.bundle` 字段。`dsh plugin add` 的 `exportsPatch` 检查(`apps/cli/src/plugin.ts`)只在 `dsh.bundle.patch` 有定义时才把包识别为 profile 层,所以 bundle 永远无法作为层安装(只能 `--patch`)。
2. 必需插件放在 `peerDependencies`,`dependencies: {}` 为空。profile 的 `pnpm-workspace.yaml` 设 `autoInstallPeers: false`,所以 pnpm 不会把 `dsh-multi-repo-workspace`、`dsh-tool-multi-repo`、`dsh-system-prompt` 装进 profile —— `--patch` 的行解析不到。仓库约定(每个已发布的 bundle)把必需插件放进 `dependencies`(`workspace:^`),`peerDependencies` 只留给共享框架契约(`cordis`、`dsh-invariants`)。
3. `cordis.patch.yml` 插入三个 host 行,但没有 `multi-repo-client` roster 行,所以浏览器面板从不被服务。`client-modules` node 半自动扫描已挂载 entry 里的 `dsh.client` 声明来组合 `window.__DSH_BOOT__`;不在 roster 里的包对浏览器不可见。

## Decision

让 `dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` 成为唯一安装命令。具体在 `packages/multi-repo/multi-repo-host`:

- `package.json`:加 `dsh.bundle.patch`;把 `dsh-multi-repo-workspace`、`dsh-tool-multi-repo`、`dsh-system-prompt` 从 `peerDependencies` 移到 `dependencies`,并加 `dsh-multi-repo-client` + `dsh-multi-repo-client-runtime`(后两者不被 base/web-app 拉取,bundle 必须声明);只留 `cordis` + `dsh-invariants` 作 peer;重排 `files` 让 `cordis.patch.yml` 在 `lib/types/**/*.d.ts` 之前,与 `dsh-base` 一致。
- `cordis.patch.yml`:在现有 `insert` 块加 `- id: multi-repo-client; name: '@deepseek-ai/dsh-multi-repo-client'`(与 `ui-sidebar` 同形 —— 包自己的 `dsh.client.inject` 从 manifest 读取,不在行上重复)。
- README:文档用法变为 `dsh plugin --profile web add …` + `pnpm dsh web`;删除声称 `multiRepo.*` RPC 未接的"已知限制"条目(它已落地:`rpc-map.ts:54-63` + `api-proxy.ts:3734+` + `client-runtime/manager.ts`)。

分支遗留变红的 gate 修复(在 `feat/multi-repo` 上都预先存在,此处修好让 bundle 过 hygiene):`tsconfig.base.json` 的 `@deepseek-ai/dsh-*` 通配符加 `./packages/multi-repo/*/src`(五个 multi-repo 包没有 path 映射,`verify-cordis-config` 源码面解析失败);`check-workspace-constraints.ts` 的 `packageFileExtras` 加 `dsh-multi-repo-host → ['cordis.patch.yml']`;`knip.json` 加 `multi-repo-host` workspace(忽略 `@deepseek-ai/.+` 依赖 —— 按名引用、无源码 import,与 `dsh-base`/`dsh-web-app` 同)和 `multi-repo-client`(`.tsx` entry/project 模式);`multi-repo-client` 删除未用的 `clsx` 依赖;connection 测试的 `err` helper 改为模块私有(没有 spec 导入它,不像 runtime fake 的 `err`)。

## Activation gaps — resolved by the host/preset split

上述 bundle 打包之后,`pnpm dsh web` 仍在激活阶段失败:`2 entries did not activate — @deepseek-ai/dsh-tool-multi-repo: pending (workflowEngine, worktrees); @deepseek-ai/dsh-multi-repo-host: pending (worktrees)`。两个功能代码缺口导致此问题;两者均由 [host/preset split note](2026-08-17-multi-repo-host-preset-split.md) 修复:

1. **`ctx.worktrees` 从未被挂载。** `WorktreeService` 被导出但没有任何 `ctx.plugin(WorktreeService)` —— `multi-repo-workspace` 包默认只挂 `MultiRepoWorkspaceRegistry`。修复:把该包默认改为同时挂两个服务的函数插件。
2. **`tool-multi-repo` 硬注入 `workflowEngine`**(`tool-multi-repo/src/index.ts:51`),而 `web` profile 按 preset 提供,不在 host 面。修复:把工具从 host bundle 移出,放进 `standard` preset 的 `isolate: { workflowEngine: true }` group(`tool-workflow` 模式)。`multi-repo-client` 浏览器面板同样不在 `window.__DSH_BOOT__` 里,因为该 `dsh.client` 包从 `apps/cli` 依赖图(profile 模块回退 BFS 根)解析不到;修复:把 multi-repo 包加进 `apps/cli/package.json`。

两者修复后,`dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` + `pnpm dsh web` 干净启动:无 pending 项,multi-repo 面板在 boot graph 里并在 `/plugins/@deepseek-ai/dsh-multi-repo-client/client.js` 被服务,`multi-repo` 工具经 `standard` preset 进 agent 目录。

## Alternatives considered

- **保持 bundle 只走 `--patch`(不声明 `dsh.bundle`)。** 否决:`--patch` 要求用户每次启动都记住文件路径,无法并入 profile 的 `dsh.profile.bundles` 层叠,且当 profile 缺包时不给任何信号(`Cannot find package` 失败才是第一个症状)。可安装 bundle 是仓库对每个表层支持的模型。
- **把浏览器 UI 放进 `dsh-multi-repo-host` 内部,而非独立的 `dsh-multi-repo-client` 包。** 否决:host/client 分离是仓库通用的 `dsh.client` 约定 —— host bundle 插入 roster 行,浏览器包拥有自己的 `dsh.client` 声明、`inject` 列表和构建。把面板折进 host bundle 会迫使 host 端包发布浏览器 bundle,破坏 host/client 工件面分离。
- **把必需插件放回 `peerDependencies`,文档要求用户逐个 `dsh plugin add`。** 否决:`autoInstallPeers: false` 让 peerDeps 对 profile 安装不可见,每个用户都会撞同一个 `Cannot find package`;且 bundle 的必需插件是它自己的部署契约,不是框架级 peer 期望。`dsh-base` 和 `dsh-web-app` 的约定(插件在 `dependencies`,peer 只留 `cordis`/`dsh-invariants`)才是正确高度。

## Consequences

- `dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` 是支持的安装路径;profile 的 `dsh.profile.bundles` 增加 `@deepseek-ai/dsh-multi-repo-host` 作为 base + web-app 之上的第三层,`reconcilePlugins` 识别它(无"declares no dsh.bundle"警告)。
- bundle 的必需插件随它一起:`pnpm add` bundle 会把 `dsh-multi-repo-workspace`、`dsh-tool-multi-repo`、`dsh-system-prompt`、`dsh-multi-repo-client`、`dsh-multi-repo-client-runtime` 装进 profile,patch 行能解析。
- 代价:激活缺口(§ Activation is still blocked)意味着 bundle 能安装和加载,但还不能起来。`## Activation is still blocked` 节如实记录推迟的工作在 multi-repo 功能代码里,不在本 bundle 打包内 —— 后续负责 `WorktreeService` 挂载和 `workflowEngine` 决策。
- 分支预先变红的 hygiene(tsconfig path 映射、constraints allowlist、knip workspace、未用的 `clsx`、connection 的 `err` export)作为副作用对 multi-repo 包清零,bundle 过与已发布 bundle 相同的 gate。

## Verification

- `pnpm run build`、`pnpm run knip`、`pnpm run constraints`、`pnpm run publint`、`verify-package-invariants`、`verify-built-package-invariants`、`verify-node-next-types` 均通过,无 multi-repo 违规。
- `verify-cordis-config` 不再报 multi-repo-host patch 行(`tsconfig.base.json` 通配符映射了它们);一个预先存在的 `examples/headless-agent` snapshot 子路径引用仍在,与本 bundle 无关。
- `dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` 安装包、加入 `dsh.profile.bundles`、并软链它;无"declares no dsh.bundle"警告(声明被识别)。
- 激活按上述失败(剩余功能缺口),而不是 `Cannot find package`。
