# 会话绑定与历史回查

在 Codex 中使用 `ctl allocate` 获取 RUN。主控有权读写此路径时再运行 serve。默认目录为 `$CODEX_HOME/dsh-supervisor/history/<CODEX_THREAD_ID>/<RUN_UUID>/`，CODEX_HOME 缺省取 ~/.codex。保留原来的 Codex 聊天和会话数据库结构，技能只使用宿主提供的线程 ID 关联记录，无需访问 Codex 会话数据库。

- `run/` 包含计划、回执、验收和运行状态。`sessions/` 保存原生 dsh 会话，`storages/` 保存该运行的 dsh 存储。每个步骤独立保存一份 UTF-8 文本，`index.md` 可点击查看。
- `ctl supervise RUN` 和 `ctl watch RUN` 共享当前任务的增量游标，`ctl cot RUN ID` 保留全量接口。插件每次先把可见增量追加到文件，再发送给控制器。途中纠偏、答疑、返修不另开记录。重启后读回同一任务的记录。缺失、截断等异常可出现 streamGap，切勿当作完整记录。文件保存为本机明文，保护目录访问权限。
- `ctl history` 只列当前 Codex 线程的运行 UUID、会话、阶段、状态和本地路径，不加载正文。`ctl recall RUN_UUID ID` 显式回看一个步骤，在控制器退出后也可用。知道本机运行目录时也可使用 `ctl history RUN` 或 `ctl history RUN ID`。回查不会向 Flash 补发消息或修改任务。
- 以 `CODEX_THREAD_ID` 为主，缺少时使用 `CODEX_SESSION_ID`。查看 `ctl status RUN` 中的 archive.thread 和 `ctl history` 返回的 thread 核对绑定。其他 Agent 可设置独立的 DSH_HISTORY_DIR 并将 CODEX_THREAD_ID 设为稳定的会话标识。
- 关闭或删除 Codex 聊天后，本地 dsh 存档继续保留。若原线程已经删除，可由用户直接打开对应目录的 index.md 查阅。仅在明确需要时手工管理相关存档，注意其中包含明文记录。

## 增量协议

- 每次 RUN 只使用一个监督消费者。首次约 15 秒、之后 45 秒、再每 90 秒有新内容才推送，结束时带上尾段。问题、状态变化和纠偏会提前唤醒。`supervise` 在 REVIEW 附上简报，`watch` 只返回事件。`send/steer/answer/reply/repair` 末尾附加 `--wait` 可在成功后合并一次 supervise，结果含 receipt。等待中断先查 status，勿重发任务。
- 增量按阶段 id 标识，dispatchId 标识本次投递。from、cursor 是 UTF-8 字节偏移，newBytes 为本次字节数。按 [from,cursor) 拼接。同一阶段只追加，新阶段从零开始。游标保存到 state.json，控制器按已发出的位置恢复。断线可能导致返回未读，检查上次确认的 cursor。
- `ctl delta RUN ID OFFSET` 从指定字节边界到当前末尾重放，省略 OFFSET 返回尚未推送的部分。`ctl cot RUN ID` 完整读取当前任务，二者均不推进游标。若工具截断，把 delta 结果保存在 RUN 内，用 UTF-8 分段读完，保留末尾 cursor。streamGap 时核对原记录，缺失时不假定完整。历史回查也不影响当前游标。

## 统计与报告

`ctl metrics RUN` 输出会话、阶段、模型和工具事件、纠偏、返修、巡检次数与增量字节数。`ctl export RUN` 在 RUN 生成 run-report.md，含状态和事件时间线，不含推理、问答正文或密钥。旧版本未记录的事件没有统计值。

若用户允许读取本线程记录，可在 metrics 或 export 末尾传明确的 Codex rollout JSONL 路径。仅汇总线程 ID 匹配且处于运行创建至关闭区间内的 token_usage_record。输出含缓存、输入、输出、推理输出及 wait 次数。推理输出属于输出子集，缓存属于输入子集。区间会包含同期本线程其他活动，排除准备阶段，无法直接折算额度。其他宿主可省略此参数。
