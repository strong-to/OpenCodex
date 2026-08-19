/**
 * Demo 3：多子智能体协作
 * 场景：生成一份完整的前端技术调研报告
 * 运行命令：npm run demo:multi
 */

import 'dotenv/config'
import { runMultiAgentDemo } from './demos/index.js'

async function main() {
  const result = await runMultiAgentDemo({
    onProgress: ({ message }) => console.log(` ${message}`),
  })

  console.log('\n' + '='.repeat(50))
  console.log(' 多智能体协作完成！')
  console.log('='.repeat(50))
  console.log(`\n 报告标题：${result.reportTitle}`)
  console.log(` 是否使用搜索：${result.usedSearch ? '是' : '否（内置知识）'}`)
  console.log('\n 生成的文件：')
  result.files.forEach(f => console.log(`  ✅ output/${f}`))

  if (result.preview) {
    console.log('\n 报告预览（前 800 字）：')
    console.log('─'.repeat(50))
    console.log(result.preview + (result.preview.length >= 800 ? '\n...' : ''))
  }
}

main().catch(console.error)
