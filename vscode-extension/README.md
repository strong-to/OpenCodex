# Nock

把自然语言变成对仓库的实际操作：读代码、改文件、跑命令。Skill 自动调度，写文件和终端命令会先问你一声。

## 能做什么

- 对着当前项目直接下指令，流式回复
- 自动加载工作区 `.dw/skills/*.skill.md`
- 工具：`list_files` / `read_file` / `write_file` / `run_command`
- 改文件、跑命令必须点 **允许** 才会执行
- 路径锁在工作区里，不允许逃逸

## 安装

下载：[http://120.26.36.96/Nock/extension.html](http://120.26.36.96/Nock/extension.html)

VS Code / Cursor → 扩展 → `…` → **Install from VSIX…** → 选 `nock.vsix` → 重载窗口。

设置里搜索 `Nock`。左侧按服务分成 DeepSeek、OpenAI 等模块，每个模块只需填 API Key；地址和模型已内置。顶部可切换当前服务，输入框左下角会跟着变。

## 模型接入

命令面板执行 **Nock: 选择模型服务**，或点输入框左下角 **Agent · 厂商**，或在设置里点各服务说明中的 **使用**。每个服务单独保存 Key 和模型；没配过 Key 的服务不能空切。预设服务的调用地址自动写入。

| 服务 | 获取 Key | Base URL | 示例模型 |
|---|---|---|---|
| DeepSeek | [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys) | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) | `https://api.openai.com/v1` | `gpt-4o` |
| OpenRouter | [openrouter.ai/keys](https://openrouter.ai/keys) | `https://openrouter.ai/api/v1` | `anthropic/claude-sonnet-4` |
| Anthropic 官方 | [console.anthropic.com](https://console.anthropic.com/settings/keys) | `https://api.anthropic.com` | `claude-sonnet-4-0` |
| Gemini | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) | `https://generativelanguage.googleapis.com/v1beta/openai/` | `gemini-2.0-flash` |
| 硅基流动 | [cloud.siliconflow.cn](https://cloud.siliconflow.cn/account/ak) | `https://api.siliconflow.cn/v1` | `Qwen/Qwen2.5-Coder-32B-Instruct` |
| Groq | [console.groq.com/keys](https://console.groq.com/keys) | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` |
| 通义千问 | [百炼控制台](https://bailian.console.aliyun.com/) | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-coder-plus` |
| Kimi | [platform.moonshot.cn](https://platform.moonshot.cn/console/api-keys) | `https://api.moonshot.cn/v1` | `kimi-k2-turbo-preview` |
| Ollama 本地 | [ollama.com/download](https://ollama.com/download) | `http://127.0.0.1:11434/v1` | `qwen2.5-coder` |

## 试一下

```text
请在 README.md 末尾追加一行：<!-- nock-hitl-demo -->
```

或：

```text
请运行命令：node -v
```

会弹出确认卡，点 **允许** 才执行。
