# dsh-supervisor

让 Codex 把开发任务交给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（dsh）执行。Codex 负责拆解需求、途中纠偏、答疑和验收，默认由 `deepseek-flash` 编写代码和测试。

简单任务只发一份 Markdown。复杂任务逐步交付，当前步骤验收通过后才继续。同一步返修 3 次仍未通过，Codex 接手这一步。互不影响的任务最多可在 4 个隔离会话中并行执行。

## 安装

需要 Node.js 22+ 和支持 `sdk` 模式的 dsh。先在 dsh 中登录或配置 API Key。使用默认 Codex 技能目录时，在 PowerShell 或 Bash 中运行以下命令。

```sh
git clone https://github.com/Cooper3516833584/dsh-supervisor.git "$HOME/.codex/skills/dsh-supervisor"
node "$HOME/.codex/skills/dsh-supervisor/scripts/dshctl.mjs" doctor
```

`doctor` 检查启动器、SDK 和插件连接，不调用模型。若找不到 dsh，可用 `DSH_BIN` 指定启动器路径。

## 使用

在 Codex 新对话中可直接使用技能名发起任务。

```text
$dsh-supervisor 修复订单列表刷新后页码丢失的问题，补充回归测试并验收。
```

技能按需运行，无需后台服务或系统计划任务。任务内容会交给配置的模型服务处理。会话记录按 Codex 线程 ID 在本机明文保存，删除聊天后仍会保留。

[模型与 API 配置](references/configuration.md) · [分步与并行](references/plan.md) · [问答与恢复](references/interaction.md) · [历史回查](references/history.md)

## 节省主控用量

`send RUN ID --wait` 合并派发与首次等待。`supervise RUN` 只返回新增的可见推理和关键事件，`cot RUN ID` 保留全量读取。`review` 合并验收与简报，`summary` 回看阶段结论。`metrics` 和 `export` 提供本地统计与运行记录。实际额度变化取决于任务和宿主。

[隔离工作区与交付](references/workspace.md) · [检查与基线配置](references/plan.md)
