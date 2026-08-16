# @deepseek-ai/dsh-multi-repo-workspace

[English](README.md) | 中文

DeepSeek Harness 的多 repo workspace 实体注册表（`ctx.multiRepoWorkspaces`）与 git worktree 服务（`ctx.worktrees`）。一个多 repo workspace **不是**会话分组的 `ctx.workspaceRegistry` workspace：它拥有一个命名的已配置仓库集合，外加可选的契约位置和 git 身份，通过领域数据形式持久化。消费方看到 `MultiRepoWorkspace` 接口；实体实现保持包私有。

编排工具（`@deepseek-ai/dsh-tool-multi-repo`）与 UI bundle（`@deepseek-ai/dsh-multi-repo-host`）消费本包。设计理由见[multi-repo Agent Note](../../../.agents/notes/implemented/architecture/2026-08-16-multi-repo-orchestration-tool.md)。

## 结构

- `ctx.multiRepoWorkspaces.create(title)`：创建一个不含 repo 的 workspace，并前置到持久注册表顺序。标题仅用于显示；跨 workspace 允许重复。
- `ctx.multiRepoWorkspaces.get(id)`/`list()`：由缓存提供的查找。`list()` 为同步操作，并遵循持久注册表顺序。
- `ctx.multiRepoWorkspaces.delete(id)`：移除 workspace 注册记录及顺序条目。未知 id 返回 `false`，成功移除则返回 `true`。表写入失败时会恢复原顺序和此前发布的实体。
- `ctx.multiRepoWorkspaces.insertBefore(id, before?)`：在持久注册表顺序内移动一个已注册 workspace，语义类似 DOM 的 insertBefore。
- `MultiRepoWorkspace.setRepo({ id, path, role })`：按 id 增加或替换 repo。已存在的 repo id 会被覆盖（更新 path/role）；新 id 追加到末尾。
- `MultiRepoWorkspace.removeRepo(repoId)`：按 id 移除 repo。对未知 id 幂等。移除承载当前契约的 repo 会清空契约位置（契约不能落在未注册的 repo 里）。
- `MultiRepoWorkspace.setContract({ repoId, path } | null)`：设置或清空契约位置。`repoId` 必须指向当前已注册的 repo。
- `MultiRepoWorkspace.setIdentity({ name, email } | null)`：设置或清空 workspace 级 git 身份。
- `MultiRepoWorkspace.setTitle(title)`：重写显示标题。

`storageDomain` 是唯一启动依赖（无需 `sessionPersistence`：本 workspace 不拥有会话记账）。创建和删除会在记录与顺序可能分叉之前先持久化明确的待处理变更标记；启动时只补全该标记所指明的变更，随后清除标记。没有标记的顺序／表不一致、重复 repo id 或契约 repoId 不在 repo 集合中，都会在启动时明确报错。

## Worktree 服务

`ctx.worktrees` 在每次调用时延迟解析 `ctx.subprocess`（本地进程树 provider），因此插件在缺少该服务时仍可加载；方法调用在服务缺失时会明确报错。

- `ctx.worktrees.create(repoPath, name)`：执行 `git -C <repo> worktree add -b <name> <repo>/.dsh-worktrees/<name>`，返回 worktree 路径。幂等：规范路径上已存在的 worktree 会被复用。name 同时用作分支名和目录名，必须是规范化的非空字符串且不含路径分隔符。
- `ctx.worktrees.remove(repoPath, name)`：移除一个 worktree 并删除其分支。对缺失的 worktree 幂等。
- `ctx.worktrees.list(repoPath)`：通过 `git worktree list --porcelain` 列出 worktree，并标记主工作树（非 bare 仓库的第一个条目）。

并行任务使用不同的 worktree 名字，因此各 repo 的 worktree 互不干扰：一个任务命名一个 worktree，workspace 内每个 repo 都在该名字下各自 `git worktree add`。

## 模型体验

### Workspace 记录与 worktree

#### 模型看到的内容

无。`ctx.multiRepoWorkspaces` 和 `ctx.worktrees` 仅服务宿主侧消费方：本包不注册任何工具、不注入任何 prompt、不写入任何会话事件，因此没有任何请求字段承载本包的数据。模型只能通过编排工具的 `run` 动作和 host bundle 的主代理启动，间接触达多 repo 工作。

#### token 影响

每次请求的直接 token 开销为零。

#### KV 缓存影响

与实时请求无关：本包绝不触及请求前缀，因此不会破坏 provider 缓存复用。

## 已知限制与待办

- **除 fail-loud 外不做 worktree 名字冲突处理**——两个任务不能共用一个名字（同一个分支）。对已存在的分支执行 `git worktree add` 会被拒绝；UI 在提议前应先检查 `list()`。
- **worktree 路径不持久化**——worktree 是磁盘上的 git 状态；本包按需创建和移除它们，但不在持久记录中跟踪。一个任务的 worktree 能在重启后继续存在，仅因为它们是普通 git worktree，可通过 `list()` 重新发现。
- **不做跨 repo 契约分发**——契约落在某个 repo 的 worktree 里；wave 脚本会把契约内容内联进每个 implement 子代理的 prompt，因此其他 repo 从中读取。
