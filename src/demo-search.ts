/**
 * Demo 2：搜索 + 写文件完整链路
 * 需要：TAVILY_API_KEY 环境变量
 * 运行命令：npm run demo:search
 */

import 'dotenv/config'
import { runSearchDemo } from './demos/index.js'

async function main() {
  try {
    const result = await runSearchDemo({
      onProgress: ({ message }) => console.log(` ${message}`),
    })
    console.log(`\n 搜索关键词：${result.query}`)
    console.log(` 搜索结果数：${result.searchCount}`)
    console.log(` 写入文件：${result.filesWritten.join(', ') || '无'}`)
    console.log('\n AI 回复预览：')
    console.log(result.content.slice(0, 600) + (result.content.length > 600 ? '\n...' : ''))
  } catch (err) {
    console.error('❌', err instanceof Error ? err.message : err)
    if (err instanceof Error && err.message.includes('TAVILY_API_KEY')) {
      console.log('   获取地址：https://app.tavily.com/ (免费额度每月 1000 次)')
      process.exit(1)
    }
    throw err
  }
}

main().catch(console.error)
