# 可选的隔离工作区和交付

直接修改已获授权的工作区时无需复制。需要隔离私有资料、大型运行数据或现有工作树时，在 serve 前准备独立的 WORK。RUN、SOURCE、WORK 互相分开，WORK 必须尚不存在且父目录存在。策略文件放在工作区外。

```json
{"include":["src","tests","package.json"],"exclude":["tests/download","src/private"],"maxFileBytes":16777216}
```

1. `ctl inventory RUN SOURCE POLICY.json` 预览清单、体积与超限文件。include 和 exclude 是相对于 SOURCE 的文件或目录，使用正斜杠，不支持通配符。明确选择源码和测试，检查未跟踪文件、密钥、私有配置和数据的授权。目录会递归包含未提交及未跟踪内容。大项目优先传精确文件清单。
2. `ctl prepare RUN SOURCE WORK POLICY.json` 逐文件复制和核验。在 RUN 保存 workspace.json，plan.repo 或 simple 的 REPO 指向 WORK。默认单文件上限 16 MiB，超限调整清单后重试。跳过 .git、.venv、node_modules、__pycache__、.pytest_cache，拒绝链接。不会复制 Git 历史或安装依赖。
3. `ctl diff RUN` 汇总受监测文件的新增、修改和删除。需要时仅查看相关差异。临时输出要清理到与最终验收快照一致。
4. 全部步骤通过并核对目标后，`ctl deliver RUN TARGET` 只把已验收的新增和修改写到明确授权、已存在的 TARGET。可用已包含基线文件的交付副本。仅在用户允许回写时才将 SOURCE 用作 TARGET。检查原始文件、目标旧内容和最终快照，拒绝漂移、未验收文件、删除和多工作区交付。逐文件临时替换，出错尝试回滚，异常中断后先检查现场。部署后核查实际运行目录。多分支合并、删除、私有设置迁移、权限和目录结构变化需要另行验收。
