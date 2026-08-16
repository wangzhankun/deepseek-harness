# @deepseek-ai/dsh-tool-multi-repo

[English](README.md) | 中文

面向模型的 `multi-repo` 工具在一个跨仓需求横跨多个预注册仓库时进行协调。根 agent 先检视每个仓库，再起草一份计划加冻结契约并提交；工具获得一次人工批准（批准即冻结契约），随后通过 [`ctx.workflowEngine`](../../workflow/workflow/README.md) 运行一段固定波次脚本：落盘契约、让每个仓并行针对冻结契约实现、校验每个仓、并自动重试失败项。每个仓的 subagent 以自己的仓库为根目录运行（借助 per-call `cwd` 扩展）并在其中提交；用户手动开启 PR。设计由 [multi-repo Agent Note](../../../.agents/notes/implemented/architecture/2026-08-16-multi-repo-orchestration-tool.md) 记录。

## Contract

`multi-repo({ action, ... })` 有两个动作：

- **`inspect`** — 在每个已注册仓库中运行只读的 `git status` / `git ls-files`（通过 raw `ctx.subprocess.spawn`，不经过沙箱栅栏，与 `tool-fs-search` 的 ripgrep 一致），返回每个仓的分支、脏标志与受追踪文件。根 agent 据此起草计划与契约。
- **`run`** — 接收 `{ plan, contract: { kind, content }, repoAssignments: [{ repoId, task }] }`，校验每个分派仓库都已注册，请求一次计划批准，随后运行固定波次脚本。

计划与契约是批准评审的 detail。契约在批准时**冻结**：在一次 run 内不可变，先逐字落盘到契约仓库，每个仓再针对冻结文本实现。契约只在任务之间演化——根 agent 为下一个 `run` 起草新契约。

波次顺序固定且由部署方拥有：契约落盘 → 每仓实现（并行）→ 每仓校验（并行）→ 重试失败仓库。模型只提供数据，无法更改波次顺序、契约或重试策略。`parallel()` + `await` 即波次 barrier；不使用 `pipeline()`。

校验失败自动重试，无硬性轮次上限；收敛由编排器决定，用户可通过父步骤的 signal 取消。终态结果报告轮次、每仓实现输出，以及仍校验失败的仓库。

持久化的注册表存于 `multi-repo` settings namespace 下的 `~/.dsh/settings.yaml`：`{ repos: [{ id, path, role }], contract: { repoId, path }, identity: { name, email } }`。它可编辑（增删仓库）并热重载。该 namespace 是 `multi-repo`，不是 `workspace`——该名词已被 `ctx.workspaceRegistry` 占用。

## Commits

每个仓的实现 subagent 运行时其 `header.cwd` 设为该仓路径（per-call `cwd` 扩展）。bash-sandbox 的 `workspace-write` 栅栏绑定到 session cwd，因此自然覆盖该仓；subagent 用其普通的 bash 工具提交。Git 作者身份是软约束：注册表 `identity` 作为 `git -c user.name=… -c user.email=…` 指令写入实现 prompt；模型可能偏离，仓库自身的 git 配置是兜底。

## Lifecycle and cancellation

调用方的 agent 是每个波次子 agent 的父 agent。`exec.signal` 进入 workflow engine 并桥接到 `run.cancel()`。工具 await `run.result` 并在 `finally` 中调用 `run.dispose()`。运行记录复用既有的 `tool-workflow/*` session 事件（run-start / agent-start / agent-end / run-end）；本工具注册自己的 recorder，为它启动的 run 追加这些事件，因此不新增任何 session 事件词汇。

## Render intent

pending 调用是标题为 `multi-repo: inspect` 或 `multi-repo: run` 的 `generic` 卡片。结果保持 generic 卡片。两个 present 函数只依赖工具参数与已结算的工具封装。

## Config

| Key | Default | Meaning |
|---|---|---|
| `subagentProvider` | `spawn` | 每个波次子 agent 使用的 subagent provider。 |
| `inspectMaxBytes` | `65536` | 每仓 inspect 的 stdout 字节上限。 |
| `inspectStderrMaxBytes` | `8192` | 每仓 inspect 的 stderr 字节上限。 |
| `subprocessGraceMs` | `5000` | subprocess 终止升级的宽限时间（毫秒）。 |
| `approvalDetailMaxChars` | `12000` | 批准 detail 中 plan+contract 的最大字符数。 |
| `resultMaxChars` | `16384` | 渲染后的终态结果文本最大字符数。 |

所有 config 值在 plugin apply 时归一化并校验，包括未经 Loader schema 归一化的直接应用。

## Model Experience

### System prompt

#### What the model sees

在本 plugin 注册范围内的每个父请求都会收到下方固定指引。

##### multi-repo guidance

```markdown
Use the multi-repo tool ONLY when the user asks for cross-repo coordinated work spanning multiple pre-registered repositories. First call it with action "inspect" to gather each repo's structure, then draft a plan plus a frozen contract and call it with action "run". The run asks for ONE plan approval before dispatch; the contract is frozen at approval and materialized first, then each repo implements in parallel and is validated against the contract. Each repo commits its own work; the user opens PRs manually.
```

#### Token effect

plugin 激活期间，每个请求有少量固定的指引成本。

#### KV Cache effect

在 plugin scope 与指引文本不变时前缀稳定。

### Tool schema

#### What the model sees

生成的 [`multi-repo` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-multi-repo) 暴露 `action`（必需），以及 `repoIds`（inspect），和 `plan` / `contract` / `repoAssignments`（run）。波次脚本、重试策略、注册表 schema 与批准流程均由部署方拥有，不出现在调用 schema 中。

#### Token effect

工具可见的每个请求有少量固定的 schema 成本。

#### KV Cache effect

在定义与可见性不变时前缀稳定。

### Child requests and parent result

#### What the model sees

每个实现/校验子 agent 看到一段独立 prompt，携带冻结契约与它的任务；契约仓库的落盘子 agent 看到需逐字写入的契约内容。父 agent 只看到原始调用与一个终态结果，含轮次、每仓输出与失败仓库。

#### Token effect

每个波次为 N 个全新子 agent 上下文付费（每仓每波次一个）。冻结契约在每个子 agent prompt 中重复；`inspectMaxBytes` 与 `resultMaxChars` 限定 inspect 与终态文本。

#### KV Cache effect

每个全新子 agent 有独立的请求缓存。父结果追加在可复用的请求前缀之后。

## Known Limitations and Deferred Work

- **Git 身份是软约束** — 注册表 `identity` 是 prompt 指令，不强制；模型可能偏离，仓库自身的 git 配置是兜底。硬强制需要在 workflow `agent()` 路径上向 bash executor 注入 per-child env，而该路径没有现成 hook。
- **无自动 PR** — 每个仓提交到本地分支；开启 PR 是用户的手动步骤。
- **无界重试** — 校验失败以无硬性轮次上限重试；收敛由编排器决定，用户通过父步骤的 signal 取消。
- **契约位置是按注册表的** — 一次性 onboarding 选择一个已注册仓承载契约；契约仓库之外的跨仓契约分发暂缓。
- **运行记录之外无可恢复编排状态** — plan/contract 捕获在 tool-call args 中；运行记录复用 `tool-workflow/*`；进程重启后无可恢复的跨波次 checkpoint。
- **Inspect 仅限 git** — 结构探测运行 `git status` / `git ls-files`；语言特定的结构（LSP、manifest 解析）暂缓。
