# @deepseek-ai/dsh-multi-repo-host

[English](README.md) | 中文

一个 `dsh` bundle 插件，在 `dsh-base` 层上为 `web` profile 挂载多 repo 的 **host 面** 服务和浏览器面板。用 `dsh plugin --profile web add ./packages/multi-repo/multi-repo-host` 安装进 profile,作为 bundle 层(临时叠加也可用 `dsh --profile web --patch <this-bundle>/cordis.patch.yml`)。bundle patch 插入：

- `multi-repo-workspace` —— `ctx.multiRepoWorkspaces`（持久 workspace 实体：repos + 契约位置 + git 身份）和 `ctx.worktrees`（git worktree add/remove/list）。见 [`@deepseek-ai/dsh-multi-repo-workspace`](../multi-repo-workspace/README.md)。
- `multi-repo-host-runtime` —— 本包的运行时插件，注册部署级的 system prompt 段，为主代理框定多 repo 编排。
- `multi-repo-client` —— 通过 `@deepseek-ai/dsh-multi-repo-client` 驱动 workspace 的浏览器面板（侧边栏 `multi-repo` 区域）。

wave-only 的 `multi-repo` **工具**不在本 host bundle 上：它是 **agent preset** 行。它的 `run` action 注入 `ctx.workflowEngine`，而 `web` profile 是按 preset 在 `isolate: { workflowEngine: true }` 下提供它（不在 host 面），所以 `standard` preset 把 `tool-multi-repo` 挂在这样一个 group 里 —— 与 `tool-workflow` 同模式。见 [`@deepseek-ai/dsh-tool-multi-repo`](../tool-multi-repo/README.md) 与 `apps/cli/config/agent-presets/standard/agent.cordis.yml`。

多 repo workspace CRUD RPC 命名空间和主代理任务启动路径落在 api-proxy host 上；浏览器 UI 发布在 `@deepseek-ai/dsh-multi-repo-client`。

`web` profile（bundle 叠加的 `--profile web` 基础）提供 api-proxy host、user-questions provider 和 UI 所需的 webserver；bundle 在其上增加多 repo host 服务和面板，preset 增加工具。

## 用法

```sh
dsh plugin --profile web add ./packages/multi-repo/multi-repo-host
pnpm dsh web
```

打开打印的 URL，通过 UI 创建多 repo workspace、注册 repo、设置契约位置，然后提交任务。任务派生的主代理（运行在 `standard` preset 上，该 preset 携带 `multi-repo` 工具）调用它，在并行 worktree 中扇出各 repo 实现。

## Render intent

本 bundle 不增加面向模型的渲染面；它挂载服务和浏览器面板。部署级 system prompt 段在 bundle 活跃时每次请求有少量固定开销；工具自身的 prompt 段随工具在 preset 中发布。

## 已知限制与待办

- 浏览器 UI 位于 `@deepseek-ai/dsh-multi-repo-client`；本 bundle 把它作为 roster 行插入，但不拥有其实现。
- `multi-repo` 工具发布在 `standard` preset 中，不在本 bundle，因为它需要 preset 的每会话 `workflowEngine` realm。除 `standard` 外的 profile/preset 若要支持多 repo，须在自己的 preset 里把工具加到 `isolate: { workflowEngine: true }` 的 group 下。
