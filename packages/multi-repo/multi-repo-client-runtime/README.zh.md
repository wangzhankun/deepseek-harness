# @deepseek-ai/dsh-multi-repo-client-runtime

[English](README.md) | 中文

多 repo workspace 的客户端运行时：`ctx.multiRepo`，一个 `MultiRepoManager`，驱动 `api.multiRepo.*` RPC 命名空间。浏览器 UI（`@deepseek-ai/dsh-multi-repo-client`）渲染该 manager 的快照并调用其方法；本包拥有读写面和纯数据快照。

## 结构

`ctx.multiRepo`（一个 `MultiRepoManager`）暴露：

- `subscribe(listener)` —— 订阅快照变更；返回取消订阅函数。
- `current` —— 当前 `MultiRepoListSnapshot`（纯数据；调用方不可修改）。
- `refresh()` —— 加载 workspace 列表；将快照设为 `loading` 然后 `ready`/`error`。
- `create(title)` / `delete(workspaceId)` —— 创建/删除 workspace；刷新快照。
- `setRepo(workspaceId, repo)` / `removeRepo(workspaceId, repoId)` —— 增加/替换/移除 repo；upsert 该 workspace。
- `setContract(workspaceId, location | null)` / `setIdentity(workspaceId, identity | null)` —— 设置或清空契约位置/git 身份；upsert 该 workspace。
- `createWorktree(repoPath, name)` / `removeWorktree(repoPath, name)` / `listWorktrees(repoPath)` —— 管理按任务的 git worktree。

方法失败时 reject 一个 `RpcError`；列表失败将快照置为 `error` 状态。

快照是 host `multiRepo.*` 响应的缓存——host 拥有权威数据源。与会话 workspace manager 不同，本包不拥有流式 frame 机制：多 repo workspace 通过一次 list 调用读取，由返回更新 workspace 的一元调用变更；manager 将每次结果 upsert 进快照，并在变更列表的变更后刷新。

## 模型体验

### 快照与 RPC

#### 模型看到的内容

无。`ctx.multiRepo` 仅服务浏览器 UI：本包不注册工具、不注入 prompt、不写会话事件，因此没有任何请求字段承载本包的数据。

#### token 影响

每次请求的直接 token 开销为零。

#### KV 缓存影响

与实时请求无关：本包绝不触及请求前缀，因此不会破坏 provider 缓存复用。

## 已知限制与待办

- manager 不回放 host `domain/changed` frame；它在每次变更后重新发起 `multiRepo.list` 刷新。流式 changed-frame 优化暂缓，待浏览器 UI 需要时再做。
- 浏览器 React UI 发布在 `@deepseek-ai/dsh-multi-repo-client`，不在此处。
