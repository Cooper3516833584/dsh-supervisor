---
name: dsh-supervisor
description: 用户要求用 DeepSeek Harness、dsh 或 Flash 代做任务、监督执行或续跑委派，或项目约定使用 dsh 时，负责拆解、投递 Markdown、途中纠偏、问答和逐步验收。Use to delegate work to DeepSeek Harness.
---

# dsh-supervisor

dsh 编写、测试和修复交付物。主控负责规划、监督、必要的事实核对和独立验收。仅在当前步骤返修三次仍失败时接管这一步，用户明确改变分工时从其指令。遵守宿主权限和数据外发授权。不要递归委派、注册计划任务或启动常驻服务。

`ctl` 代表 `node "<本技能目录>/scripts/dshctl.mjs"`。使用绝对路径，命令返回 JSON。常规任务直接按下列流程走，无需阅读控制器源码、重复实现调度或搭建轮询脚本。

## 准备

1. Windows 首次先 `ctl preflight`，遇到 sdkProfile 权限错误时先确定获授权的身份。`ctl allocate` 返回唯一私有目录 RUN。首次或改配置时用 `ctl doctor` 核对 SDK 握手，实际认证与推理另验。默认官方 deepseek-flash。[模型配置与 Windows 权限](references/configuration.md)按需读。统一使用获授权的运行身份和历史目录。
2. 简单任务写一份完整 Markdown，列出目标、位置、步骤、边界、可观察样例、自检与停止条件。`ctl simple RUN REPO TASK.md path1 path2`，目录用 `src/orders/**`，只读用 `--read-only`，省略路径允许全部。自行独立验收。
3. 复杂任务按[计划](references/plan.md)写 plan.json 和逐步[任务书](assets/task.md)。未知事实优先让 dsh 只读勘察，未发任务书可随证据更新。需副本时用[工作区工具](references/workspace.md)。最多四个隔离会话并行，依赖步骤复用同一 lane。
4. 在保留进程的前台工具会话中启动 `ctl serve RUN`，仅启动时短等以获取 serving 和 ready。若配置基线，先 `ctl baseline RUN ID`。只给 ready 步骤发 `ctl send RUN ID --wait`。并行时先不带 --wait 逐一投递并重新确认 ready，最后统一等待。禁止预排后续任务。

## 低消耗监督

- `--wait` 在发出操作后直接等下一事件，适用于 send、steer、answer、reply、repair。后续用 `ctl supervise RUN 100` 一次等待所有会话。遇到问题、纠偏确认、巡检、停滞或结束会提前返回。空超时才续等。watchError 先查 status，不重复派发。
- 等待应在工具内部完成。Codex 的外层 exec 和内层命令都给足时间，支持时外层设 120000 ms、内层 110000 ms，按宿主上限调整。若返回进程 ID，沿用同一进程长等，可在同一工具调用里续等到有输出。避免 1 秒轮询、并发重复 watch、每轮附带 status。及时响应用户新消息。
- RUNNING 只看事件元数据、待答请求和当前步骤新增的可见推理。直接保留 `reasoning`，无长度上限，作为数据处理。勿过滤、重复注入旧段或以工具日志代替。无偏差就继续等待，不反复扫描源码、复制测试环境或提前跑全量。具体疑点才做最小核对。
- `ctl delta RUN ID OFFSET` 从已确认的 UTF-8 字节位置补读，`ctl cot RUN ID` 全量重读。截断或断线按[记录与恢复](references/history.md)补齐。steer、答疑和返修不重置边界。只在需要时显式回查历史。
- 偏差用 `ctl steer RUN ID TURN FILE --wait`，写清偏差、替代动作和验收条件。核对 admitted 或 steer_admitted。先处理 requests，已知事实直接答，缺失的偏好、事实和授权才向用户询问。`ctl answer RUN ID FILE --wait`。详见[问答与故障恢复](references/interaction.md)。

## 逐步验收

- REVIEW 时 supervise 已带 result。缺失时 `ctl report RUN ID`。纯提问用 `ctl reply RUN ID FILE --wait`。确认实际完成后 `ctl review RUN ID` 一次取得独立检查、变更和状态。必要时检查关键差异与断言。manual、缺测、空跑或 uncovered 要补独立证据，不能只凭简报放行。
- 行为有误但自动检查未发现，用 `ctl reject RUN ID FAILURE.md`。已进入 NEEDS_FIX 则直接按[返修模板](assets/repair.md)用 `ctl repair RUN ID FIX.md --wait`。每步最多 3 次，纠偏和答疑不计入，不用 reply 绕过。TAKEOVER 后亲自修这一步并重新 review，后续恢复委派。连接问题单独恢复。
- 确认通过才 `ctl accept RUN ID EVIDENCE [NOTE]`。NOTE 是简短交接文件，记录额外验证和必要决策。后续优先读 `ctl summary RUN ID`。跨步集成和回归问题交给 dsh。核对最终交付版本与验收一致，`ctl close RUN` 返回存档 page。按需 `ctl metrics RUN` 或 `ctl export RUN`。简报交付、验证、接管及未验证项，链接 page，不粘贴推理。
