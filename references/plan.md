# 复杂任务与独立会话

在项目外的私有目录 RUN 创建 plan.json、S1.md、S2.md 等任务书。每一份都是完整说明。使用以下结构，路径和命令按实际项目替换。

```json
{
  "repo":"C:/work/orders",
  "maxParallel":4,
  "checks":{"pages":{"argv":["npm","run","test:orders"],"timeoutSec":120,"requireTests":true,"passPattern":"[1-9][0-9]* passed"}},
  "phases":[
    {"id":"S1","lane":"orders","brief":"S1.md","writes":["src/page.ts","tests/page.test.ts"],"checks":["pages"],"acceptance":["非法页码回退到第一页"]},
    {"id":"S2","lane":"orders","after":["S1"],"writes":["src/orders/**"],"checks":["pages"],"acceptance":["刷新保留页码且只请求一次"]},
    {"id":"D1","lane":"docs","cwd":"../orders-docs","writes":["docs/orders.md"],"resources":["docs-generator"]},
    {"id":"FINAL","after":["D1","S2"],"writes":["docs/orders.md"],"checks":["pages"],"acceptance":["合入已核对的文档差异并回归"]}
  ]
}
```

- cwd 缺省为 repo，相对路径相对于 repo。独立分支须使用不同 lane 和隔离工作目录。默认同一目录及嵌套目录互斥。相同 resources 值用于阻止共享数据库、端口或生成器冲突。主控规划时检查读写依赖，用 after 明确顺序。ready 是当前可选项，每发一次重新查询。等待验收和接管也占据分支位置。
- 先核实 Git 基线、未提交内容和用户工作区。可用独立 worktree 或受控副本，确保依赖和所需的未提交内容齐全。执行端只在分配的工作区修改。文件集互不影响时也可选择已分离的项目子目录。不具备隔离条件就串行。
- 工作区在 serve 前准备好。独立变更不会自动合并。把范围明确的集成工作写入最终任务书，交由 dsh 执行，保留用户改动。必要时给出主控已核验的差异文件位置。不要自动提交、推送或丢弃工作区。集成后复跑验收。
- writes 为相对路径数组，支持精确文件、目录前缀 `dir/**` 或全部 `**`，只读用空数组。按内容摘要核对任务前后文件，排除 .git、node_modules、.venv、__pycache__、.pytest_cache。它是事后核对，不能代替权限控制。大型仓库优先缩小 cwd。自动生成物需事先划定允许范围。
- checks 使用计划中已有的可信 argv，先核对命令、依赖与脚本变更。为测试收集设置具体的 passPattern 确认有用例实际运行。没有自动检查时主控必须取得可复验证据。跨步骤回归发现新问题时，另列具体返修任务并重新验证受影响的结果。
- watch 首次约 15 秒，然后 45 秒，再到 90 秒，收到问题或结束事件会提前返回。每次只要有新内容就给出该任务从头的全量可见推理。cot 可强制读取。
