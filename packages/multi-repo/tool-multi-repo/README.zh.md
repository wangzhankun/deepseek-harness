# @deepseek-ai/dsh-tool-multi-repo

[English](README.md) | 中文

面向模型的 `multi-repo` 工具把一个任务的冻结契约扇出到一个多 repo workspace 的各 repo 上，通过 [`ctx.workflowEngine`](../../workflow/workflow/README.md) 运行固定 wave 脚本：先落盘契约，然后并行实现各 repo、并行校验各 repo，失败自动重试。每个 repo 的子代理运行在各自 git worktree 中（按任务 worktree 名创建，通过 [`ctx.worktrees`](../multi-repo-workspace/README.md)），并在那里提交；用户手动开 PR。设计见 [multi-repo Agent Note](../../../.agents/notes/implemented/architecture/2026-08-16-multi-repo-orchestration-tool.md)。

wave 顺序固定、由部署拥有：契约落盘 → 各 repo 并行实现 → 各 repo 并行校验 → 失败重试。模型只提供数据（workspace id、worktree 名、plan、契约、assignments），不能改 wave 顺序、契约或重试策略。`parallel()` + `await` 是 wave barrier；不使用 `pipeline()`。

本工具在运行时从 `ctx.multiRepoWorkspaces` 读取 workspace（repos、契约位置、git 身份），自身不修改任何持久状态——workspace 由 UI 拥有、由 [`@deepseek-ai/dsh-multi-repo-workspace`](../multi-repo-workspace/README.md) 持久化。它在派发 wave 前创建各 repo 的 worktree（幂等）。这里没有 plan-approval 门——调用本工具的主代理负责设计；契约通过 `args` 传入并被原样落盘而冻结。

校验失败以无硬性 round 上限自动重试；收敛是编排器的决定，用户可通过 parent step 的 signal 取消。最终结果汇报轮数、各 repo 实现输出、仍校验失败的 repo。

## Contract

`multi-repo({ action, ... })` 有两个动作：

- **`inspect`** —— 对 workspace 的每个 repo 运行只读 `git status` / `git ls-files`（通过裸 `ctx.subprocess.spawn`，unfenced，同 `tool-fs-search` 的 ripgrep），返回各 repo 的分支、dirty 标记和已跟踪文件。主代理据此起草 plan 和契约。
- **`run`** —— 接收 `{ workspaceId, worktreeName, plan, contract: { kind, content }, repoAssignments: [{ repoId, task }] }`，校验每个 assignment 的 repo 已注册到 workspace，从 workspace 解析契约位置，按 `worktreeName` 为每个 repo 创建 worktree，然后运行固定 wave 脚本。

契约在一次 run 内**冻结**：不可变、原样落盘到契约 repo 的 worktree，各 repo 据此实现。契约只在任务之间演进，即主代理为下一次 `run` 起草新契约。

`run` 之前 workspace 必须已设置契约位置（workspace 实体的 `setContract`）；否则工具明确报错。

## 提交

每个 repo 的实现子代理以 `header.cwd` 设为该 repo 的 worktree 路径（`<repo>/.dsh-worktrees/<worktreeName>`），通过 `SubprocessStartRequest` 的 per-call `cwd` 扩展解析。bash-sandbox 的 `workspace-write` fence 绑定到 session cwd，自然覆盖该 worktree；子代理用普通 bash 工具提交。git 身份是软约束：workspace 的 `identity` 烘进实现 prompt 作为 `git -c user.name=… -c user.email=…` 指令；模型可能偏离，repo 自己的 git config 是 fallback。

并行任务使用不同的 `worktreeName`，因此各 repo 的 worktree 互不干扰。

## 生命周期与取消

调用方代理是每个 wave 子代理的 parent。`exec.signal` 进入 workflow 引擎并桥接到 `run.cancel()`。工具 await `run.result` 并在 `finally` 中调用 `run.dispose()`。run 记录复用现有 `tool-workflow/*` 会话事件（run-start / agent-start / agent-end / run-end）；本工具注册自己的 recorder，为自己启动的 run 追加这些事件，因此不新增会话事件词汇。

## Render intent

待处理调用是 `generic` 卡片，标题 `multi-repo: inspect` 或 `multi-repo: run`。结果保持 generic 卡片。两个 presentation 函数只依赖工具参数和已结算的工具 envelope。

## Config

| 键 | 默认值 | 含义 |
|---|---|---|
| `subagentProvider` | `spawn` | 每个 wave 子代理使用的 subagent provider。 |
| `inspectMaxBytes` | `65536` | 每 repo inspect stdout 字节上限。 |
| `inspectStderrMaxBytes` | `8192` | 每 repo inspect stderr 字节上限。 |
| `subprocessGraceMs` | `5000` | 子进程终止升级宽限毫秒。 |
| `resultMaxChars` | `16384` | 渲染的终端结果文本最大字符数。 |

所有 config 值在插件 apply 时规范化并校验，包括不经 Loader schema 规范化的直接 apply。

## 模型体验

### System prompt

#### 模型看到的内容

本插件注册范围内的每个 parent 请求都会收到以下固定指引。

##### multi-repo 指引

```markdown
Use the multi-repo tool ONLY when the user asks for cross-repo coordinated work spanning the repos of one multi-repo workspace. First call it with action "inspect" to gather each repo's structure, then draft a plan plus a frozen contract and call it with action "run" with a worktree name. Each repo's subagent runs rooted in its own worktree under that name; the contract is materialized into the contract repo's worktree first, then each repo implements in parallel and is validated against the contract. The wave order, contract, and retry policy are fixed and deployment-owned; supply data only.
```

#### token 影响

插件活跃时每次请求有少量固定指引开销。

#### KV 缓存影响

插件范围和指引文本不变时 prefix 稳定。

### 工具 schema

#### 模型看到的内容

生成的 [`multi-repo` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-multi-repo) 暴露 `action`（必填）、`workspaceId`（必填），加 `worktreeName`（run）、`repoIds`（inspect）、`plan` / `contract` / `repoAssignments`（run）。wave 脚本、重试策略和 workspace 模型由部署拥有，不在调用 schema 中。

#### token 影响

工具可见时每次请求有少量固定 schema 开销。

#### KV 缓存影响

定义和可见性不变时 prefix 稳定。

### 子代理请求与 parent 结果

#### 模型看到的内容

每个实现/校验子代理看到携带冻结契约和其任务的独立 prompt；契约 repo 的落盘子代理看到要原样写入的契约内容。parent 只看到原始调用和一个终端结果（轮数、各 repo 输出、失败 repo）。

#### token 影响

每次 wave 为 N 个全新子代理上下文付费（每轮每 repo 一个）。冻结契约在每个子代理 prompt 中重复；`inspectMaxBytes` 和 `resultMaxChars` 约束 inspect 和终端文本。

#### KV 缓存影响

每个全新子代理有独立请求缓存。parent 结果追加在可复用请求前缀之后。

## 已知限制与待办

- **git 身份是软约束** —— workspace 的 `identity` 是 prompt 指令，非强制；模型可能偏离，repo 自己的 git config 是 fallback。硬性强制需要在 workflow `agent()` 路径上向 bash executor 注入 per-child env，该路径没有现成 hook。
- **不做自动 PR** —— 每个 repo 提交到 worktree 分支；开 PR 是用户的手动步骤。
- **无界重试** —— 校验失败以无硬性 round 上限重试；收敛是编排器的决定，用户通过 parent step 的 signal 取消。
- **契约位置是 per-workspace** —— 一个 repo 承载契约；跨 repo 契约分发（超出契约 repo）暂缓（wave 把契约内容内联进每个实现 prompt，因此其他 repo 从中读取）。
- **除 run 记录外无持久编排状态** —— plan/契约捕获在工具调用 args 中；run 记录复用 `tool-workflow/*`；没有跨进程重启的可恢复多 wave checkpoint。worktree 作为普通 git 状态在重启后继续存在，可通过 `ctx.worktrees.list()` 重新发现。
- **inspect 只支持 git** —— 结构探测运行 `git status` / `git ls-files`；语言特定结构（LSP、manifest 解析）暂缓。
