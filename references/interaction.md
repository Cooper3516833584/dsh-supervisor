# 问答与恢复

## 正在等待回答

`watch` 会在问题首次到达时唤醒主控。`status` 提供全部未回答问题，检查 `requests[].key` 与 `params.questions`。下列 JSON 写入主控私有目录，随后调用 `ctl answer RUN ID FILE`。使用请求外层 key，不能用问题 id 代替。selected 必须使用原选项标签，自定义答案用 custom；所有问题一次各答一次。

```json
{"key":"从请求复制","answers":[{"id":"color","selected":["blue"]},{"id":"note","selected":[],"custom":"项目现有规范要求兼容原格式。"}]}
```

仅在明确取消问题时发送 `{"key":"请求标识","cancelled":true}`。用户在等待中途给出答复时先检查 key 是否仍有效，已过期不要盲发。已知的仓库事实、技术细节和用户明示决定自行答复。涉及偏好、必要事实缺失、扩大授权、approval 或 plan-review 意图时，遵循宿主的决策与授权机制。原生 `approval/request` 回答格式是 `{"key":"请求标识","outcome":"allowed-once"}` 或 rejected、cancelled，仅在有充分授权时才允许单次操作。

自然语言提问若结束当前轮，以 report 确认后用 reply 补充。问题仍在运行中时可用 steer 答疑。不能把停下等待选择当作工作失败。

## 恢复

1. 先用 `status RUN` 查询原服务。若还在运行，只需继续 watch。命令连接失败且原服务已结束，使用相同环境和路径重新 serve。不能同时启动两个服务。运行期间不要改 plan.json。未发送的任务书可以更新。
2. UNKNOWN 说明消息投递或终止结果不确定。先确认之前的运行时已退出，有已确认的会话 ID 时 `resume RUN ID` 通过原存储恢复，等待 RECONCILE。核对原任务、回执和实际文件，写核对记录，`reconcile RUN ID FILE` 后重新 verify。未完成的任务用 reject 明确失败。恢复不自动重发请求，已有可见推理从本任务存档恢复。streamGap 表示文件异常或旧记录不完整。
3. 没有已确认的 sessionId、会话被占用、凭据失效时，先确认阻碍与实际副作用。不能确认的外部操作不可重复执行。必要时依据已验证现状另建 RUN 只做剩余任务，保留已使用的返修预算。
4. `no_activity_120s` 表示缺少事件，长时间测试也可能发生。核对进程状态和待答问题，不能凭超时判失败。`STALE_TURN` 表示轮次变化，重新 status 再判断。
5. 本地目录保存完整任务书、结果、验收记录和状态，限制访问。不要提交到项目。服务在前台运行，宿主必须保留工具会话，不能假设关闭宿主后仍在巡检。
