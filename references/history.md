# 会话绑定与历史回查

在 Codex 中使用 `ctl allocate` 获取 RUN。主控有权读写此路径时再运行 serve。默认目录为 `$CODEX_HOME/dsh-supervisor/history/<CODEX_THREAD_ID>/<RUN_UUID>/`，CODEX_HOME 缺省取 ~/.codex。保留原来的 Codex 聊天和会话数据库结构，技能只使用宿主提供的线程 ID 关联记录，无需访问 Codex 会话数据库。

- `run/` 包含计划、回执、验收和运行状态。`sessions/` 保存原生 dsh 会话，`storages/` 保存该运行的 dsh 存储。每个步骤独立保存一份 UTF-8 文本，`index.md` 可点击查看。
- `ctl watch RUN` 和 `ctl cot RUN ID` 只报告当前任务。插件每次先把可见增量追加到文件，再发送给控制器。途中纠偏、答疑、返修不另开记录。重启后读回同一任务的记录。缺失、截断等异常可出现 streamGap，切勿当作完整记录。文件保存为本机明文，保护目录访问权限。
- `ctl history` 只列当前 Codex 线程的运行 UUID、会话、阶段、状态和本地路径，不加载正文。`ctl recall RUN_UUID ID` 显式回看一个步骤，在控制器退出后也可用。知道本机运行目录时也可使用 `ctl history RUN` 或 `ctl history RUN ID`。回查不会向 Flash 补发消息或修改任务。
- 以 `CODEX_THREAD_ID` 为主，缺少时使用 `CODEX_SESSION_ID`。查看 `ctl status RUN` 中的 archive.thread 和 `ctl history` 返回的 thread 核对绑定。其他 Agent 可设置独立的 DSH_HISTORY_DIR 并将 CODEX_THREAD_ID 设为稳定的会话标识。
- 关闭或删除 Codex 聊天后，本地 dsh 存档继续保留。若原线程已经删除，可由用户直接打开对应目录的 index.md 查阅。仅在明确需要时手工管理相关存档，注意其中包含明文记录。
