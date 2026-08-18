# Agent Note: Multi-repo host-plane vs agent-preset-plane split

Status: implemented

English | [中文](2026-08-17-multi-repo-host-preset-split.md)

## Problem

multi-repo 功能在 `web` profile 上无法激活:`tool-multi-repo` 一直 `pending (workflowEngine, worktrees)`,`multi-repo-host-runtime` 一直 `pending (worktrees)`。bundle 打包([installable-bundle note](2026-08-17-multi-repo-host-installable-bundle.md))让它可安装,但两个代码级缺口 —— multi-repo 的部件**挂在哪一层** —— 阻塞了激活:

1. `ctx.worktrees` 从未被提供:`WorktreeService` 从 `multi-repo-workspace` 导出,但包默认只挂了 `MultiRepoWorkspaceRegistry`。
2. `tool-multi-repo` 硬注入 `ctx.workflowEngine`,而 `web` profile 是**按 preset** 提供 `workflowEngine`(`standard` preset 在 `isolate: { workflowEngine: true }` 下挂 `workflow-worker-thread`),不在 host 面。工具挂在 host 面(经 `multi-repo-host/cordis.patch.yml`),永远解析不到 `workflowEngine`。次要缺口:`multi-repo-client` 浏览器面板不在 `window.__DSH_BOOT__` 里,因为该 `dsh.client` 包从 `apps/cli` 依赖图(profile 模块回退 BFS 的根)解析不到。

## Decision

按仓库已有的 host 面 / agent preset 面界线(与 `tool-workflow` 同模式)拆分 multi-repo:

- **Host 面(进程级):** 持久 workspace 实体(`ctx.multiRepoWorkspaces`)、无状态 git worktree 服务(`ctx.worktrees`)、部署级 system prompt 段、浏览器面板。经 `dsh-multi-repo-host` bundle 挂载。
- **Agent preset 面(每会话):** wave-only `multi-repo` 工具。它注入 `ctx.workflowEngine`,所以发布在 `standard` preset 的 `isolate: { workflowEngine: true }` group 下,与 `workflow-worker-thread` 提供方同组 —— 正是 `tool-workflow` 的模式。工具从 host 面读 `ctx.multiRepoWorkspaces`、`ctx.subprocess`、`ctx.worktrees`,像任何 preset 工具读 host registry 一样。

具体:

1. `multi-repo-workspace/src/index.ts` 默认导出变为函数插件,同时挂 `MultiRepoWorkspaceRegistry` 和 `WorktreeService`(原为 class 默认,从不挂 `worktrees`)。保留具名 class 导出。
2. `multi-repo-host/cordis.patch.yml` 删除 `multi-repo-tool` 行(工具不再 host 挂载)。
3. `standard` preset 加一个 `multi-repo` `cordis:group`,`isolate: { workflowEngine: true }`,含 `tool-multi-repo`,镜像 preset 的 `delegation` group。
4. `apps/cli/package.json` 在 `dependencies` 加 `dsh-multi-repo-host`、`dsh-multi-repo-workspace`、`dsh-multi-repo-client`、`dsh-multi-repo-client-runtime`(及 `dsh-tool-multi-repo`),让 profile 模块回退 BFS 把它们软链进 profile 的 `node_modules`,`multi-repo-client` 对 client-modules node 的 `window.__DSH_BOOT__` 扫描可解析。(`dsh-multi-repo-host` 由用户 `dsh plugin add` 安装;它的传递 `dsh.client` 依赖仍须在 `apps/cli` 图里,因为回退 BFS 根在那里,不在 profile 安装的 bundle。)
5. `multi-repo-host/package.json` 从 `dependencies` 删 `dsh-tool-multi-repo`(工具现在是 preset 行,经 `apps/cli` 依赖解析)。
6. 所有消费 `multi-repo-workspace` 默认 class 导出的地方(`integration.spec.ts`、`tool-multi-repo/tests/*`、`multi-repo-workspace/tests/*`、`api-proxy-multi-repo.spec.ts`)改为具名 `MultiRepoWorkspaceRegistry` 导入。

`tool-multi-repo` 的 `inject` 数组不变:`workflowEngine` 仍是必需注入,现在由 preset 的每会话 realm 满足,而非 host 服务。修复是**工具挂在哪里**,不是**它注入什么**。

## Alternatives considered

- **在 web host 面重新启用 `workflow-worker-thread`。** 否决:web profile 故意把 agent 执行工具移进 preset(`web-app/cordis.patch.yml:392` 的 disable + 注释解释了原因:preset 拥有 agent 面,host 面单例跨会话冲突)。host 面 `workflowEngine` 会是进程级、所有会话共享,破坏 preset 架构提供的多会话隔离。
- **让 `tool-multi-repo` 的 `workflowEngine` 依赖延迟/可选。** 否决:`inspect` 能用,但 `run` 在无引擎时调用失败 —— 把"装了但坏的"暴露给模型。工具的 `run` 是其核心能力;半工作工具比只在引擎存在处挂载的工具更糟。
- **把 `ctx.worktrees` 挂进 preset 的 `isolate` group**(与 `workflowEngine` 同组)。否决:`WorktreeService` 无状态(每次调用解析 `ctx.subprocess`,不持有每会话状态),按 preset 隔离无收益,且迫使每个 multi-repo preset 重挂相同的 git 包装。host 面无状态原语符合"无每会话成分 → host"。
- **把 `bundle:multi-repo-host` 部署段折进工具的 `tool:multi-repo` 段。** 否决:部署段框定 agent 在 UI 驱动 multi-repo 任务中的*角色*(部署级,像 web-app 表层段);工具段给*工具使用*指导。它们是不同高度;各留各面(部署在 host,工具在 preset)。

## Consequences

- `dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` + `pnpm dsh web` 干净启动:无 pending。multi-repo 面板在 `window.__DSH_BOOT__` 里并被服务;`multi-repo` 工具经 `standard` preset 进 agent 目录;`inspect` 读 host `multiRepoWorkspaces`/`subprocess`;`run` 经 preset 每会话 `workflowEngine` 扇出。
- 在 `standard` 之外的 profile/preset(headless、tui、用户 preset)加 multi-repo,需用户把 `tool-multi-repo` 行加到该 preset 的 `isolate: { workflowEngine: true }` group 下 —— 见 bundle README。host bundle 跨 profile 可用;工具按 preset 专属。
- `multi-repo-workspace` 包默认现在是函数插件,不是 class。消费者须具名导入 `MultiRepoWorkspaceRegistry`(e2e 和 spec 已更新)。`…/src/worktree.ts` 子模块默认仍是 `WorktreeService`。

## Verification

- `pnpm run build`、`knip`、`constraints`、`verify-cordis-config`(无 multi-repo-host/tool/preset 违规)、`publint`、`verify-package-invariants`、`verify-built-package-invariants`、`verify-node-next-types` 均通过。
- `pnpm vitest run packages/multi-repo packages/host/apiproxy/tests/api-proxy-multi-repo.spec.ts` —— 132 通过。
- 端到端:`dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` 后 `pnpm dsh web` 干净启动(无 `pending` 激活错误);`window.__DSH_BOOT__` 含 `@deepseek-ai/dsh-multi-repo-client`(39 项,+1),`/plugins/@deepseek-ai/dsh-multi-repo-client/client.js` 服务真实 9988 字节 bundle。
