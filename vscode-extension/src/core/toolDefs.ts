import type OpenAI from 'openai'

export const SHARED_TOOL_DEFINITIONS: OpenAI.Chat.ChatCompletionTool[] = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: '列出工作区目录下的文件（相对路径）',
      parameters: {
        type: 'object',
        properties: {
          dir: {
            type: 'string',
            description: '相对工作区根目录的子目录，默认 "."',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取工作区中的文件内容',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区根目录的文件路径' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep',
      description:
        '在工作区源码中搜索文本或正则。改代码前应先 grep 定位，不要盲 list。跳过 node_modules / dist。',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: '正则或关键字' },
          glob: {
            type: 'string',
            description: '可选文件名过滤，如 *.ts 或 src/**/*.js',
          },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'apply_patch',
      description:
        '按精确原文替换修改已有文件（需要 HITL 确认）。改代码必须用这个，不要整文件覆盖。先 read_file 再复制要替换的片段。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区根目录的文件路径' },
          old_string: { type: 'string', description: '文件中必须唯一出现的原文' },
          new_string: { type: 'string', description: '替换后的文本' },
          replace_all: {
            type: 'boolean',
            description: '为 true 时替换所有出现，默认 false',
          },
        },
        required: ['path', 'old_string', 'new_string'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: '新建文件或必须整份重写时使用（需要 HITL）。已有文件请优先 apply_patch。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区根目录的文件路径' },
          content: { type: 'string', description: '完整文件内容' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: '在工作区根目录执行 shell 命令（需要 HITL 确认）',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的 shell 命令' },
        },
        required: ['command'],
      },
    },
  },
]

export const DIAGNOSTICS_TOOL: OpenAI.Chat.ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'get_diagnostics',
    description:
      '读取工作区当前的编译/语法诊断（错误和警告），含文件路径和行号。改代码或启动失败后应调用。',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '可选，只看某个相对路径文件；不填则看整个工作区',
        },
      },
    },
  },
}
