# 运行配置

需要 Node.js 22+ 和带 sdk profile 的 dsh。`ctl` 代指 `node /absolute/path/to/dsh-supervisor/scripts/dshctl.mjs`。可用 `DSH_BIN` 指向可信 CLI 文件。Windows 自动寻找 Desktop 附带的 dsh.cmd。

默认使用官方 `deepseek-flash`，程序识别桌面配置中的 `deepseek-account` 登录路线，其他情况下使用 `deepseek-official` API Key 路线。沿用 dsh 的凭据服务或 `DEEPSEEK_API_KEY`。控制器不会读取凭据文件。官方路线的实际默认地址由 dsh 管理。

## 修改模型或 API

在启动 doctor 和 serve 之前设置环境变量，或将 `DSH_CONFIG` 设为主控选择的可信 JSON 配置文件绝对路径。环境变量优先。配置固定到本次运行，切换时新建 RUN。密钥只交给 dsh 的凭据系统或相应环境变量。不要把密钥写进配置、任务、参数、日志或回复。改变接收项目内容的服务需符合用户授权。

官方模型配置示例

```json
{"provider":"deepseek-account","model":"deepseek-flash"}
```

自定义服务示例。把地址和模型换成用户指定值。

```json
{
  "baseURL":"http://127.0.0.1:8000/v1",
  "api":"openai-completions",
  "model":"local-model",
  "apiKeyEnv":"DSH_CUSTOM_API_KEY"
}
```

| 环境变量 | JSON 字段 | 含义 |
|---|---|---|
| DSH_MODEL | model | 模型准确 ID |
| DSH_PROVIDER | provider | 已注册的 provider。自定义地址一般留空，自动独立命名 |
| DSH_BASE_URL | baseURL | HTTPS 根地址或本机 HTTP。不要包含密钥、查询参数和完整请求路径 |
| DSH_API | api | 不设地址时 native。自定义默认 openai-completions，也可选 openai-responses、anthropic-messages、google-generative-ai 或 deepseek-messages |
| DSH_API_KEY_ENV | apiKeyEnv | 自定义服务使用的密钥变量名，默认 DSH_CUSTOM_API_KEY |

deepseek-messages 走 dsh 的 DeepSeek Messages 适配器，需提供兼容服务根地址，运行时会拼接 /v1/messages。其他自定义协议走内置 llm-pi-ai。自定义服务不会复用桌面账号登录。请用 DSH_BASE_URL，控制器会移除子进程继承的 DEEPSEEK_BASE_URL，避免误改官方端点。模型能否提供可见推理取决于服务与适配器。

`ctl doctor` 用临时空配置做握手，不会向模型发送任务。真实服务要通过实际运行检验。
