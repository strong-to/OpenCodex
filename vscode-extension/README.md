# OpenCodex VS Code 扩展（MVP）

把当前仓库的 **Skill 技能体系 + 流式对话 + HITL** 做成 VS Code / Cursor 侧边栏插件。

Agent 需要 **写文件** 或 **跑终端命令** 时，会弹出类似 Cursor 的确认卡：**允许 / 跳过**。

## 功能

- 侧边栏 Chat（流式输出）
- 自动加载工作区 `.dw/skills/*.skill.md`
- 工具：`list_files` / `read_file` / `write_file` / `run_command`
- `write_file`、`run_command` 强制 HITL 确认
- 路径校验：禁止逃出工作区根目录

## 本地运行（直接安装，推荐）

不要用「扩展开发宿主 / F5 / 点最近项目」那套，容易丢。按下面装进 Cursor：

```bash
cd /Users/strong/Desktop/项目/dw-deep-agent/vscode-extension
npm install && npm run compile
npx --yes @vscode/vsce package --allow-missing-repository --skip-license
/Applications/Cursor.app/Contents/Resources/app/bin/cursor --install-extension ./opencodex-0.1.0.vsix --force
```

然后：
1. **完全退出并重新打开 Cursor**（或 `Cmd+Shift+P` → `Developer: Reload Window`）
2. 打开任意文件夹（例如本仓库）
3. 最左侧点 **OpenCodex**，或命令面板搜 `OpenCodex: Open Chat`
4. 设置搜 `opencodex.apiKey` 填 DeepSeek Key

改扩展代码后重新执行上面的 `compile` + `vsce package` + `install-extension`，再 Reload。

## 试用 HITL

在聊天里输入例如：

```text
请在 README.md 末尾追加一行：<!-- opencodex-hitl-demo -->
```

或：

```text
请运行命令：node -v
```

会出现确认卡片，点 **允许** 才会执行。

## 配置项

| 配置 | 说明 |
|------|------|
| `opencodex.apiKey` | DeepSeek API Key |
| `opencodex.model` | 默认 `deepseek-chat` |
| `opencodex.baseUrl` | 默认 `https://api.deepseek.com/v1` |
| `opencodex.skillsDir` | 默认 `.dw/skills` |

## 说明

这是可演示的 MVP，不是完整 Cursor 替代品。后续可加：多文件 diff 预览、Auto 模式、更好的终端复用等。
