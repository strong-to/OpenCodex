# 智能体 OpenCodex — Deep Agent 实战项目（DeepSeek 版）

> 第三讲配套代码：基于 DeepSeek + TypeScript 实现通用型智能体
> DeepSeek 兼容 OpenAI 接口，直接用 `openai` SDK 接入，无需额外依赖
> 包含：Skill 加载、沙箱机制、HITL 人为参与、子智能体协作、流式输出

---

## 项目结构

```
deep-agent-demo/
├── .dw/
│   └── skills/                      # Skill 技能文件目录（.dw 是你的个人工作区标识）
│       ├── poem-joke.skill.md       # 诗词笑话生成器
│       ├── code-review.skill.md     # 代码审查助手
│       └── doc-generator.skill.md   # 技术文档生成器
├── src/
│   ├── index.ts                     # 主入口（交互式对话）
│   ├── agent.ts                     # DWAgent 核心类（DeepSeek 版）
│   ├── skill-loader.ts              # Skill 加载器
│   ├── sandbox.ts                   # 沙箱（VFS 文件系统）
│   ├── hitl.ts                      # HITL 人为参与机制
│   ├── demo-basic.ts                # Demo1：基础 Skill 调用
│   ├── demo-search.ts               # Demo2：搜索 + 写文件
│   ├── demo-multi-agent.ts          # Demo3：多智能体协作
│   └── tools/
│       └── tavily-search.ts         # Tavily 搜索工具
├── output/                          # 智能体生成的文件输出目录（自动创建）
├── .env.example                     # 环境变量模板
├── package.json
├── tsconfig.json
└── tsup.config.ts
```

---

## 快速开始

### 第一步：安装依赖

```bash
npm install
```

### 第二步：配置环境变量

```bash
cp .env.example .env
```

编辑 `.env`：

```env
# 必填：DeepSeek API Key
# 获取地址：https://platform.deepseek.com/
DEEPSEEK_API_KEY=your_key_here

# 可选：模型（默认 deepseek-chat）
# deepseek-chat     → DeepSeek-V3，速度快，价格低，日常首选
# deepseek-reasoner → DeepSeek-R1，复杂推理，带思维链
DEEPSEEK_MODEL=deepseek-chat

# Demo2 / Demo3 需要：Tavily 搜索 Key（免费每月 1000 次）
# 获取地址：https://app.tavily.com/
TAVILY_API_KEY=your_key_here
```

### 第三步：运行

```bash
# Web 工作台（推荐）：聊天 / Skill / 沙箱文件 / 搜索 / Demo / HITL
npm run web
# 浏览器打开 http://localhost:3000 （端口占用时可 PORT=3456 npm run web）

# 交互式终端对话
npm run dev

# Demo1：基础 Skill 调用，不需要 Tavily Key
npm run demo:basic

# Demo2：搜索 + 写文件，需要 Tavily Key
npm run demo:search

# Demo3：多智能体并行协作，Tavily Key 可选
npm run demo:multi
```

---

## DeepSeek 接入说明

DeepSeek 完全兼容 OpenAI 接口规范，只需替换 `baseURL` 即可，无需额外 SDK：

```typescript
import OpenAI from 'openai'

const client = new OpenAI({
  apiKey: process.env.DEEPSEEK_API_KEY,
  baseURL: 'https://api.deepseek.com/v1',   // ← 只改这一行
})

// 之后的调用方式和 OpenAI 完全一致
const response = await client.chat.completions.create({
  model: 'deepseek-chat',   // 或 deepseek-reasoner
  messages: [...],
  stream: true,
})
```

### 两个主力模型对比

| 模型 | 别名 | 适用场景 | 特点 |
|------|------|---------|------|
| `deepseek-chat` | DeepSeek-V3 | 日常任务、代码生成、文档写作 | 速度快，价格极低 |
| `deepseek-reasoner` | DeepSeek-R1 | 复杂推理、数学、多步骤分析 | 带思维链，推理能力强 |

---

## 三个 Demo 说明

### Demo1 — 基础 Skill 调用

Skill 加载 → DeepSeek 识别触发条件 → 输出结果

输入诗词，Agent 自动调用「唐宋诗词笑话生成器」Skill，不需要 Tavily Key。

```bash
npm run demo:basic
```

### Demo2 — 搜索 + 写文件

Tavily 搜索 → DeepSeek 总结 → 写入本地文件 `output/deep-agent-notes.md`

```bash
npm run demo:search
```

### Demo3 — 多智能体协作

主智能体 Planning → Researcher / Analyst / Writer 三类子智能体并行执行 → 汇总输出技术调研报告

没有 Tavily Key 也能运行，会用内置知识代替搜索结果。

```bash
npm run demo:multi
```

---

## 核心模块说明

### DWAgent（agent.ts）

```typescript
import { createDWAgent } from './src/agent.js'

const agent = await createDWAgent({
  name: '我的智能体',
  model: 'deepseek-chat',      // 可选，默认读 .env 中的 DEEPSEEK_MODEL
  skillsDir: '.dw/skills',
  sandbox: {
    workspacePath: process.cwd(),
    outputDir: 'output',
  },
  hitl: { enabled: true },
  systemPrompt: '你的角色定义...',
})

// 普通调用
const result = await agent.invoke('任务描述')

// 流式调用（边生成边输出）
const result = await agent.invokeStream('任务描述')
```

### 添加自定义 Skill

在 `.dw/skills/` 下新建 `.skill.md` 文件，重启自动加载：

```markdown
# 你的技能名称

## Description
描述这个技能在什么时候被触发（DeepSeek 根据这段话决定是否调用）。

## Script
1. 执行步骤一
2. 执行步骤二

## References
- 参考资料
```

### 文件写入格式

在对话中告诉 DeepSeek 使用以下格式，Agent 会自动检测并写入 `output/` 目录：

```
```filename:你的文件名.md
文件内容
```
```

---

## 常见问题

**Q：运行报错 `缺少 DEEPSEEK_API_KEY`**

检查 `.env` 文件是否存在，且 `DEEPSEEK_API_KEY` 已填写真实的 Key。

**Q：Demo2/Demo3 报错 `缺少 TAVILY_API_KEY`**

去 https://app.tavily.com/ 注册免费账号获取 Key。Demo3 没有 Key 也能运行。

**Q：想用 DeepSeek-R1 推理模型怎么切换**

在 `.env` 中改为 `DEEPSEEK_MODEL=deepseek-reasoner`，或在代码中传 `model: 'deepseek-reasoner'`。

**Q：输出文件在哪里**

所有生成文件都在项目根目录的 `output/` 文件夹下。

---

## VS Code 扩展（HITL 演示）

仓库内 `vscode-extension/` 是一个可调试的 VS Code / Cursor 插件 MVP：

- Skill 体系：加载工作区 `.dw/skills`
- 流式聊天侧边栏
- 写文件 / 跑命令前弹出 **允许 / 跳过**（Human-in-the-Loop）

```bash
cd vscode-extension && npm install && npm run compile
```

在 Cursor/VS Code 打开本仓库后按 **F5**（配置名：`Run OpenCodex Extension`），在新窗口侧边栏打开 OpenCodex，配置 `opencodex.apiKey` 后即可试用。详见 [vscode-extension/README.md](./vscode-extension/README.md)。

---

## 对应课程章节

| 代码文件 | 对应知识点 |
|---------|-----------|
| `skill-loader.ts` | 第一讲：Skill 技能体系，.skill.md 解析 |
| `sandbox.ts` | 第一讲：沙箱隔离 / VFS 虚拟文件系统 |
| `hitl.ts` | 第一讲：Human-in-the-Loop |
| `agent.ts` | 第三讲：四平面架构，DeepSeek 接入，流式调用 |
| `demo-basic.ts` | 第三讲：基础 Skill 调用链路 |
| `demo-search.ts` | 第三讲：搜索 + 写文件完整链路 |
| `demo-multi-agent.ts` | 第三讲：子智能体并行协作 |
