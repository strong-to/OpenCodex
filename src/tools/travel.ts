/**
 * 旅游 Skill 增强：检索攻略 + 目的地天气（可选）
 */

import { TavilySearch } from './tavily-search.js'
import { fetchWeather, extractCity } from './weather.js'

/** 是否像旅游相关提问 */
export function isTravelQuery(text: string): boolean {
  return /旅游|旅行|游玩|攻略|景点|行程|自由行|几日游|一日游|两日游|三日游|度假|去哪玩|周末去|打卡|行程安排|怎么玩|玩什么/.test(
    text
  )
}

/** 提取目的地；失败则退回天气城市提取或空 */
export function extractDestination(text: string): string | null {
  const patterns = [
    /去([\u4e00-\u9fa5A-Za-z]{2,12})(?:玩|旅游|旅行|游玩|看看|逛)/,
    /([\u4e00-\u9fa5A-Za-z]{2,12})(?:旅游|旅行|游玩|攻略|自由行|几日游|一日游|两日游|三日游)/,
    /(?:游|玩)\s*([\u4e00-\u9fa5A-Za-z]{2,12})/,
  ]

  for (const re of patterns) {
    const m = text.match(re)
    if (m?.[1] && !/今天|明天|后天|怎么|什么|哪里|多少|周末/.test(m[1])) {
      return m[1].replace(/(的|游|玩)$/g, '')
    }
  }

  // 退一步：复用天气城市抽取（「北京玩两天」）
  if (/玩|旅游|旅行|攻略|行程/.test(text)) {
    const city = extractCity(text)
    if (city && city !== '北京') return city
    if (/北京/.test(text)) return '北京'
  }

  return null
}

/**
 * 旅游询问时拉取检索资料（及目的地天气），生成可注入 Prompt 的文本
 */
export async function enrichTravelContext(userMessage: string): Promise<string | null> {
  if (!isTravelQuery(userMessage)) return null

  const dest = extractDestination(userMessage) || '热门目的地'
  console.log(`[Travel] 检测到旅游询问，目的地：${dest}`)

  const blocks: string[] = [
    '【旅游助手上下文 — 请据此规划，不确定的票价/营业时间请标注「建议出发前再确认」】',
    `识别目的地：${dest}`,
    `用户原始问题：${userMessage}`,
  ]

  // 目的地当前天气（有助于穿衣与行程）
  if (dest !== '热门目的地') {
    try {
      const weather = await fetchWeather(dest)
      blocks.push('【目的地实时天气】', weather.rawSummary)
    } catch (err) {
      console.warn('[Travel] 目的地天气获取失败：', err instanceof Error ? err.message : err)
    }
  }

  // 有 Tavily 则补充最新攻略摘要
  if (process.env.TAVILY_API_KEY) {
    try {
      const search = new TavilySearch(process.env.TAVILY_API_KEY)
      const query = `${dest} 旅游攻略 景点推荐 行程`
      const results = await search.search(query, 4)
      if (results.length) {
        blocks.push('【旅游检索资料】')
        results.forEach((r, i) => {
          blocks.push(`[${i + 1}] ${r.title}\n来源：${r.url}\n摘要：${r.content}`)
        })
      }
    } catch (err) {
      console.warn('[Travel] 检索失败：', err instanceof Error ? err.message : err)
      blocks.push('【旅游检索资料】暂不可用，请基于通用知识给出稳健建议，并提示用户核实最新信息。')
    }
  } else {
    blocks.push(
      '【提示】未配置 TAVILY_API_KEY，无联网检索；请基于可靠常识给出行程，并提醒用户核实开放时间与交通。'
    )
  }

  return blocks.join('\n')
}
