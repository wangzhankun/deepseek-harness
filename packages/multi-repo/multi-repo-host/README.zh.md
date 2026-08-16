# @deepseek-ai/dsh-multi-repo-host

[English](README.md) | 中文

一个 `dsh` bundle 插件，在 `dsh-base` 层上为 `web` profile 挂载多 repo host 服务和 wave-only 的 multi-repo 工具。通过 `dsh --profile web --patch <this-bundle>/cordis.patch.yml` 挂载。bundle patch 插入：

- `multi-repo-workspace` —— `ctx.multiRepoWorkspaces`（持久 workspace 实体：repos + 契约位置 + git 身份）和 `ctx.worktrees`（git worktree add/remove/list）。见 [`@deepseek-ai/dsh-multi-repo-workspace`](../multi-repo-workspace/README.md)。
- `multi-repo-tool` —— 面向模型的 `multi-repo` 工具（wave-only：inspect，或跨 repo worktree 运行冻结契约）。见 [`@deepseek-ai/dsh-tool-multi-repo`](../tool-multi-repo/README.md)。
- `multi-repo-host-runtime` —— 本包的运行时插件，注册为主代理框定多 repo 编排的 system prompt 段。

浏览器 UI 单独发布在 `@deepseek-ai/dsh-multi-repo-client`。workspace CRUD RPC 命名空间和主代理任务启动路径落在 api-proxy host 上。

`web` profile（bundle 叠加的 `--profile web` 基础）提供 api-proxy host、user-questions provider 和 UI 所需的 webserver；bundle 在其上增加多 repo 服务和工具。

## 用法

```sh
pnpm dsh web --patch packages/multi-repo/multi-repo-host/cordis.patch.yml
```

打开打印的 URL，通过 UI 创建多 repo workspace、注册 repo、设置契约位置，然后提交任务。任务派生的主代理调用 `multi-repo` 工具，在并行 worktree 中扇出各 repo 实现。

## Render intent

本 bundle 不增加面向模型的渲染面；它挂载服务和工具，其各自 render intent 不变。system prompt 段在 bundle 活跃时每次请求有少量固定开销。

## 已知限制与待办

- workspace CRUD RPC 命名空间和主代理任务启动路径作为独立的 api-proxy 扩展添加；本 bundle 挂载服务和工具，但尚未接好 `multiRepo.*` RPC 或任务启动 RPC。
- 本包不发布浏览器 UI；由 `@deepseek-ai/dsh-multi-repo-client` 负责。
