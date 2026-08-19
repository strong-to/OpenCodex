/**
 * Demo 1：基础 Skill 调用
 * 运行命令：npm run demo:basic
 */

import 'dotenv/config'
import { runBasicDemo } from './demos/index.js'

async function main() {
  const { results } = await runBasicDemo({
    onProgress: ({ message }) => console.log(` ${message}`),
  })

  for (const item of results) {
    console.log(`\n 测试：${item.poem}\n`)
    console.log(' AI 回复：')
    console.log(item.content)
  }
}

main().catch(console.error)
