# 复杂任务与独立会话

在项目外的私有目录 RUN 创建 plan.json、S1.md、S2.md 等任务书。每一份都是完整说明。使用以下结构，路径和命令按实际项目替换。

```json
{
  "repo":"C:/work/orders",
  "maxParallel":4,
  "selfChecks":{"local":{"argv":["npm","run","test:orders"]}},
  "checks":{"pages":{"argv":["npm","run","test:orders"],"timeoutSec":120,"requireTests":true,"passPattern":"[1-9][0-9]* passed"}},
  "phases":[
    {"id":"S1","lane":"orders","brief":"S1.md","writes":["src/page.ts","tests/page.test.ts"],"selfChecks":["local"],"checks":["pages"],"acceptance":["非法页码回退到第一页"]},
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

## 独立检查

- 顶层 selfChecks 和 checks 各自定义命令，在阶段上用同名数组引用。只有 selfChecks 的 argv 会随任务书发送。自检使用 dsh 工作区内可写位置，不要求全权限。主控检查只在 REVIEW 或接管后执行，临时目录、权限与自检分别配置。自检受阻时明确记录，再由主控独立验证。
- 为每步登记针对本步行为的检查，测试目标不确定时使用合适的测试目录或独立补验。checks 可用 `"covers":["test/unit/**"]` 声明实际收集范围，精确文件参数默认识别。coverage.uncovered 对常见新改测试名做提示，不证明完整覆盖。必须补跑并将证据写入 accept 的 NOTE 文件，必要时 reject。已通过阶段用 summary 交接，主控无需重读整段日志。
- 每阶段可用 `"transient":["test/.tmp_workspaces"]` 排除仅包含运行产物的相对目录。不得把源码或测试文件排除。预先划定，优先把临时输出放到源码树外。测试前后快照不同则需重新验收，验收至接受期间继续校验指纹。避免在 DSH 运行中复制或扫描变化中的工作区。
- `ctl verify RUN ID` 保留完整凭据，`ctl review RUN ID` 执行同样检查并合并简报。二者选一，失败先查看返回的命令尾部和原因。仅当测试目标或代码变化时重新运行。每阶段使用定向回归，最终集成执行一次完整回归。

## pytest 已知失败基线

仅在需要对照旧失败时，对指定 checks 使用下列结构。发送该步骤前、前置步骤通过后，执行 `ctl baseline RUN ID`，确认失败属于已知问题。使用稳定英文短摘要和失败节点 ID，避免禁用失败摘要、带色输出或不一致的收集参数。

```json
{"suite":{"argv":["python","-B","-m","pytest","-q","--tb=line","--color=no","-p","no:cacheprovider","test"],"timeoutSec":600,"baseline":"pytest","requireTests":true,"passPattern":"[1-9][0-9]* passed"}}
```

基线固定命令和派发前的工作区指纹。验收比较失败节点集合、通过数、通过加失败数及跳过数。新增失败、测试减少、跳过增加、运行异常、无通过项或摘要无法解析都不自动放行。旧失败的断言是否相同及预期用例是否收集仍须核对。普通检查保持零退出码和 passPattern 约束。
