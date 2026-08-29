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

设置里搜索 `Nock` 或 `codepilot.apiKey`，填入 API Key。DeepSeek Key 在这里申请：[https://platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys)。打开任意文件夹后，聊天默认在**窗口右侧**。

## 模型接入

走 OpenAI 兼容协议，换 Key 和 Base URL 即可。

| 服务 | 获取 Key | Base URL（调用地址，不用改成申请页） | 示例模型 |
|---|---|---|---|
| DeepSeek | [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys) | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) | `https://api.openai.com/v1` | `gpt-4o` |

**不能**直接填 Cursor 账号密钥，Cursor 的 Key 不是这个协议。

## 试一下

```text
请在 README.md 末尾追加一行：<!-- nock-hitl-demo -->
```

或：

```text
请运行命令：node -v
```

会弹出确认卡，点 **允许** 才执行。
