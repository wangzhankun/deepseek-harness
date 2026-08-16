# Agent Note: 多 repo workspace 实体 + git worktree 服务——持久化多 repo workspace 记录

Status: implemented

[English](2026-08-16-multi-repo-workspace-package.md) | 中文

## Problem

多 repo 编排工具（[note](2026-08-16-multi-repo-orchestration-tool.md)）把已配置 repo 的注册表持久化在 `multi-repo` settings 命名空间下，并把每个 repo 的 implement 子代理的根目录设为 `repo.path`——即 repo 自己的工作树。这有两个 UI 驱动设计要消除的限制：

1. 注册表是一个扁平的、人工可编辑的 YAML 段，没有事务性变更标记；增删 repo、设置契约在中断写入时没有恢复手段。
2. 需要在同一 repo 上并行开发（两个功能同时做）的任务做不到：每次 run 都操作 repo 的主工作树，并发任务会互相踩分支。harness 里没有任何 `git worktree` 原语。

UI 驱动的多 repo 设计（人创建 workspace、配置 repo、提交一个命名 worktree 的任务）既需要一个可持久化、可恢复的 workspace 实体，也需要一个按任务的 git worktree 服务。两者都不存在。

## Decision

新建 Consumer 包 `@deepseek-ai/dsh-multi-repo-workspace`，复用现有服务（`ctx.storageDomain`、`ctx.subprocess`），镜像 `@deepseek-ai/dsh-workspace` 的领域实体骨架。它声明两个 host 服务，不声明新的 Service Definition：

- `ctx.multiRepoWorkspaces`（`MultiRepoWorkspaceRegistry extends Service`，`inject: ['storageDomain']`）——一个 `MultiRepoWorkspace` 实体，**不是**会话分组的 `ctx.workspaceRegistry` workspace。一个 workspace = 一个命名的 `{ id, path, role }` repo 集合，加可选的 `ContractLocation` 和 `GitIdentity`。它通过 storage-domain（`defineDomain` + zod 记录 schema + `pendingMutation` 标记 + 启动 `validateStoredState`）持久化，而非 settings 命名空间。pending 标记给了 create/delete 一个 settings 命名空间欠缺的可恢复两写手段；启动时校验存储状态（重复 repo id、契约 repoId 必须可解析、顺序／表分叉）并明确报错。
- `ctx.worktrees`（`WorktreeService extends Service`，每次调用延迟解析 `ctx.subprocess`）——新的 git worktree 原语。`create(repoPath, name)` 幂等地执行 `git -C <repo> worktree add -b <name> <repo>/.dsh-worktrees/<name>`；`remove` 和 `list` 配套。name 同时用作分支名和目录名，因此必须是规范化的、不含路径分隔符的字符串。并行任务用不同名字，因此各 repo 的 worktree 互不干扰。

本包不新增会话事件词汇，也不提供面向模型的工具。它通过编排工具的 recorder（不变）复用 `tool-workflow/*`。本包的 invariant companion 在每次 `domain/changed` 时交叉校验注册表缓存与持久 `workspaces` 表，镜像 workspace 包的 companion。

这是即将到来的 `multi-repo-host` bundle 和 `tool-multi-repo` 重构所依赖的持久化 + worktree 底座；它本身不承载多 repo 编排行为。

## Alternatives considered

- **扩展现有 `ctx.workspaceRegistry`（会话分组）workspace 以携带 `repos` 字段。** 否决：混淆了两种职责（会话记账 vs repo 集合），并强加一次会话实体的 schema 迁移。会话 `workspace` 名词已被占用（编排工具 note 已说明）。独立实体让每个抽象各自绑到唯一的当前消费方。
- **把多 repo 注册表留在 settings 命名空间。** 否决：人工可编辑的 YAML 段没有恢复手段，对 UI 拥有、其增删/设置契约变更必须扛住中断写入的 workspace 来说是错的原语。storage-domain 的 `pendingMutation` 标记 + 启动校验是 workspace 包已验证的模式；它正适合可事务化/可恢复的变更，正是 UI CRUD 路径所需。
- **把 `ctx.worktrees` 做成 workflow agent 的隔离模式（类似已有的 `isolation: 'worktree'` workflow 选项）。** 否决：那个模式是 workflow-agent 关注点，作用域限于单个 `agent()` 调用。多 repo 设计需要在 wave 启动*之前*就创建好 worktree（这样每个 repo 的子代理都根植于自己的 worktree），并在一个任务的各 repo 间名字一致。一个由 bundle 的 task-boot 路径调用的 host 服务才是正确的抽象层级。

## Consequences

- 一个新的 `multi-repo-workspace` storage domain（名 `multirepo`，version 1）持有持久 workspace 记录。增删 repo、设置契约、重排都通过每次写入的一个 `mutate` 收口，并盖 `updatedAt`；移除承载契约的 repo 会清空契约（契约不能落在未注册的 repo 里）。
- 即将到来的重构（PR 2）中，`multi-repo` settings 命名空间从编排工具中退役；本包取代它。工具改从 `ctx.multiRepoWorkspaces.get(workspaceId)` 读取契约／身份。
- harness 里现在有了 `git worktree` 原语，任何 host 都可用。编排工具的 `run` 通过 `ctx.worktrees.create`（幂等）把按 repo 的 worktree 路径（`<repo>/.dsh-worktrees/<task-name>`）解析进 `scriptArgs`，因此每个 repo 的 implement/validate 子代理都根植于自己的 worktree——按调用的 `cwd` 扩展负责把它贯穿下去。
- 除 workspace 记录外，本包不拥有任何持久的 run／编排状态；worktree 是磁盘上的 git 状态，可通过 `list()` 重新发现，但不记录在持久记录里。
