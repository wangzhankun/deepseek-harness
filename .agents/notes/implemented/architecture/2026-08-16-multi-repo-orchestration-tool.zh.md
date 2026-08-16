# Agent Note: Multi-repo 编排工具——冻结契约、一次批准、按仓 cwd

Status: implemented

[English](2026-08-16-multi-repo-orchestration-tool.md) | 中文

## Problem

一个跨仓需求（一个功能同时触及 API 仓、client 仓与 docs 仓）今日以人工分别掌舵的多个独立 agent session 落地，没有单一所有者维护保证它们一致的共享契约。本 harness 没有这样一个编排原语：把一个需求扇出到每仓一个 subagent，以冻结契约作为唯一真相，并按契约校验每个仓。

两项约束塑造了设计。第一，契约必须在执行前冻结：在一次任务内契约不可变（模型无法在 run 中途更改它），只在任务之间起草新计划时演化。第二，计划在任何分派前需要一次人工批准——用户同时看到计划与契约并一次批准两者。

## Decision

新建一个 Consumer 包 `@deepseek-ai/dsh-tool-multi-repo`，架在既有服务（`ctx.workflowEngine`、`ctx.userQuestions`、`ctx.settings`、`ctx.subagents`、`ctx.subprocess`）之上，以 `tool-ralph` 为模板。它不声明新的 Service Definition，也不声明新的 Provider：编排逻辑是该工具拥有的一段固定、args 驱动的波次脚本，而非具有多个 backend 或 consumer 的服务契约。`ctx.multiRepo` seam 推迟到出现第二个 consumer 或 backend 时再建——现在拆分会违反"为当前 consumer 设计抽象"与"不要过早拆分"。

波次通过 workflow engine 的 `parallel()` + `await` 运行（`await` 即波次 barrier；不使用 `pipeline()`，因为它没有跨阶段 barrier）：把冻结契约落盘到契约仓库，再让每仓并行针对它实现，再并行校验每仓，再重试失败项。模型只提供数据，无法更改波次顺序、契约或重试策略。

一次性批准使用 `ctx.userQuestions.ask`，`intent: { kind: 'plan-review', approve }`，以 plan+contract 作为评审 `detail`，`agent: exec.agent`（live root）。这复用 plan-review intent；无需新的 intent kind。调用方必须是 live runtime root（`CALLER_NOT_LIVE` / `DELEGATED_CALLER`），因此被分派的 subagent 无法提问。

契约在批准时冻结：根 agent 起草 `{ plan, contract, repoAssignments }` 作为 args，工具校验它们，一旦批准，契约先逐字落盘到契约仓库（机械落地，非演化），再让任何仓实现。契约只在任务之间演化，即根 agent 起草新契约之时。

## Per-call cwd extension

唯一的跨切面改动是 `SubagentStartRequest` 上一个可选的 per-call `cwd`，贯穿 `childSessionMeta`（它优先于父 session cwd）、in-process driver、out-of-process provider 的 `resolveChildCwd` / ACP 的本地 `resolveCwd`，以及 workflow `agent()` opts 的透传链（`SUPPORTED_AGENT_OPTIONS` → `ChildStartRequest` → host `startChild`）。它是无条件的——不新增 `SubagentCapabilities` flag——因为每个 provider 都能遵守。

此扩展的正当性超出本能力本身：multi-repo 扇出、多工作区子 agent 与远端沙箱子 agent 都需要让子 agent 以父目录之外的目录为根。worker↔host 边界不做字段过滤（`ChildStartRequest` 即 wire 形状），因此新增的可选字段原样穿过；host `startChild` 是唯一手动拷贝它的地方。`childSessionMeta` 有第二个调用者（continuable 子 agent），通过可选尾参保持不变即有效。

此扩展实现了"每仓子 agent 在自己仓内提交"：子 agent 的 `header.cwd` 设为仓库路径后，bash-sandbox 的 `workspace-write` 栅栏（绑定到 session cwd）自然覆盖该仓，因此子 agent 用其普通 bash 工具提交——无需 raw-subprocess git，无需 `danger-full-access`。

## Durable record

工具不新增 session 事件词汇。它通过注册自己的 recorder 复用既有的 `tool-workflow/*` 事件（`run-start`、`agent-start`、`agent-end`、`run-end`），为它启动的 run 追加这些事件，镜像 `tool-workflow` 的 recorder。计划与契约捕获在 tool-call args 中（模型可见，由 tool 框架记录日志）；批准由 `userQuestions` 记录。包 invariant 是一个解释空的伴生：工具不拥有独立事件流。

## Limitations

Git 作者身份是软约束：注册表 `identity` 作为 `git -c user.name=… -c user.email=…` 指令写入实现 prompt，不强制——模型可能偏离，仓库自身的 git 配置是兜底。硬强制需要在 workflow `agent()` 路径上向 bash executor 注入 per-child env，而该路径没有现成 hook。无自动 PR：每个仓提交到本地分支，用户手动开启 PR。重试无界；收敛由编排器决定，用户通过父步骤的 signal 取消。

## Consequences

- `SubagentStartRequest` 上新增的 `cwd` 字段现属 subagent 公共契约的一部分，贯穿 in-process driver 与每个 out-of-process provider。任何未来的 subagent consumer 都能把子 agent 钉到父目录之外的目录——multi-repo 工具、多工作区 agent 与远端沙箱子 agent 都依赖它。
- workflow 的 `agent()` hook 接受 `cwd`，因此任何 workflow 脚本都能让子 agent 以指定路径为根。worker↔host 边界原样携带它，因为 `ChildStartRequest` 是 wire 形状。
- `multi-repo` settings namespace 是 `~/.dsh/settings.yaml` 下持久化、可热重载的注册表，与 `ctx.workspaceRegistry`（一种 session 分组实体）不同。`workspace` 名词保持保留。
- 工具不新增 session 事件词汇；它通过自己的 recorder 复用 `tool-workflow/*`。新的可恢复 multi-repo 状态推迟到某个 consumer 需要独立于 workflow 运行记录从日志重建它之时。

## Alternatives considered

- 新建带自己 Provider 的 `ctx.multiRepo` Service Definition 被否决：编排逻辑是一个 Consumer 拥有的固定 args 驱动波次脚本，没有第二个 backend 或 consumer。现在拆分 seam 会违反"为当前 consumer 设计抽象"。seam 推迟到出现真实的第二个角色之时。
- Route B（每仓自建 `ctx.agents.create({meta:{cwd}})` 配 `Promise.all` barrier）被否决：它重新实现 route A 免费复用的 workflow engine 的并行/barrier/可恢复记录机制。B 的唯一优势——per-child `setup` 定制——在此不需要，因为每仓子 agent 在被 cwd 钉住的沙箱栅栏下用普通 bash 工具提交。
- 为 plan-proposed/approved/validation-failed 新增 `orchestrator/*` session 事件被否决：计划与契约捕获在 tool-call args 中（模型可见，由 tool 框架记录日志），批准由 `userQuestions` 记录，运行记录复用 `tool-workflow/*`。每轮校验失败是运行性的（通过 `log()` 叙述、在终态汇总中呈现），而非必须可重建的模型可见状态。
- 通过 per-child bash env 注入硬强制 git 身份被推迟：workflow `agent()` 路径上没有现成 hook 向子 agent 的 bash executor 注入 env，且基于 prompt 的软身份加仓库自身 git 配置对 pre-release 基础已足够。
