/**
 * 天气查询工具（Open-Meteo，无需 API Key）
 */

export interface WeatherResult {
  city: string
  country?: string
  latitude: number
  longitude: number
  timezone: string
  temperature: number
  weatherCode: number
  weatherText: string
  windSpeed: number
  humidity?: number | null
  observedAt: string
  rawSummary: string
}

const WEATHER_CODE_MAP: Record<number, string> = {
  0: '晴朗',
  1: '大部晴朗',
  2: '局部多云',
  3: '阴天',
  45: '有雾',
  48: '沉积霜雾',
  51: '小毛毛雨',
  53: '中等毛毛雨',
  55: '大毛毛雨',
  61: '小雨',
  63: '中雨',
  65: '大雨',
  71: '小雪',
  73: '中雪',
  75: '大雪',
  80: '阵雨',
  81: '中等阵雨',
  82: '强阵雨',
  95: '雷暴',
  96: '雷暴伴小冰雹',
  99: '雷暴伴大冰雹',
}

const CITY_ALIASES: Record<string, string> = {
  帝都: '北京',
  魔都: '上海',
  羊城: '广州',
  鹏城: '深圳',
  成都: '成都',
  杭城: '杭州',
}

/** 粗略判断是否像天气相关提问 */
export function isWeatherQuery(text: string): boolean {
  return /天气|气温|温度|下雨|下雪|降雨|风速|穿什么|冷不冷|热不热|下雨吗|晴天|阴天|湿度|气象/.test(
    text
  )
}

/** 从用户话里提取城市名；提取不到则默认北京 */
export function extractCity(text: string): string {
  for (const [alias, city] of Object.entries(CITY_ALIASES)) {
    if (text.includes(alias)) return city
  }

  const patterns = [
    /([\u4e00-\u9fa5]{2,6})(?:的|今天|明天|后天)?(?:天气|气温|温度|下雨)/,
    /(?:天气|气温|温度|下雨).{0,6}?([\u4e00-\u9fa5]{2,6})/,
    /(?:查一下|看看|查询)\s*([\u4e00-\u9fa5]{2,6})/,
  ]

  for (const re of patterns) {
    const m = text.match(re)
    if (m?.[1] && !/今天|明天|后天|现在|这边|当地|什么|怎么|如何/.test(m[1])) {
      return m[1].replace(/(今天|明天|后天|的)$/g, '')
    }
  }

  return '北京'
}

function weatherText(code: number): string {
  return WEATHER_CODE_MAP[code] ?? `天气代码 ${code}`
}

/**
 * 查询城市当前天气
 */
export async function fetchWeather(city: string): Promise<WeatherResult> {
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
    city
  )}&count=1&language=zh&format=json`

  const geoRes = await fetch(geoUrl)
  if (!geoRes.ok) {
    throw new Error(`地理编码失败：${geoRes.status}`)
  }

  const geoData = (await geoRes.json()) as {
    results?: Array<{
      name: string
      country?: string
      latitude: number
      longitude: number
      timezone?: string
    }>
  }

  const place = geoData.results?.[0]
  if (!place) {
    throw new Error(`未找到城市：${city}`)
  }

  const weatherUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}` +
    `&longitude=${place.longitude}` +
    `&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m` +
    `&timezone=auto`

  const weatherRes = await fetch(weatherUrl)
  if (!weatherRes.ok) {
    throw new Error(`天气接口失败：${weatherRes.status}`)
  }

  const weatherData = (await weatherRes.json()) as {
    timezone?: string
    current?: {
      time?: string
      temperature_2m?: number
      relative_humidity_2m?: number
      weather_code?: number
      wind_speed_10m?: number
    }
  }

  const current = weatherData.current
  if (!current || current.temperature_2m == null || current.weather_code == null) {
    throw new Error('天气数据不完整')
  }

  const code = current.weather_code
  const text = weatherText(code)
  const result: WeatherResult = {
    city: place.name,
    country: place.country,
    latitude: place.latitude,
    longitude: place.longitude,
    timezone: weatherData.timezone || place.timezone || 'auto',
    temperature: current.temperature_2m,
    weatherCode: code,
    weatherText: text,
    windSpeed: current.wind_speed_10m ?? 0,
    humidity: current.relative_humidity_2m ?? null,
    observedAt: current.time || new Date().toISOString(),
    rawSummary: '',
  }

  result.rawSummary = [
    `城市：${result.city}${result.country ? `（${result.country}）` : ''}`,
    `观测时间：${result.observedAt}`,
    `天气：${result.weatherText}`,
    `气温：${result.temperature}°C`,
    result.humidity != null ? `湿度：${result.humidity}%` : '',
    `风速：${result.windSpeed} km/h`,
  ]
    .filter(Boolean)
    .join('\n')

  return result
}

/**
 * 若消息与天气相关，拉取实时数据并生成可注入 Prompt 的文本；否则返回 null
 */
export async function enrichWeatherContext(userMessage: string): Promise<string | null> {
  if (!isWeatherQuery(userMessage)) return null

  const city = extractCity(userMessage)
  console.log(`[Weather] 检测到天气询问，查询城市：${city}`)

  try {
    const data = await fetchWeather(city)
    console.log(`[Weather] 成功：${data.city} ${data.temperature}°C ${data.weatherText}`)
    return [
      '【实时天气数据 — 请仅依据以下事实回答，不要编造数值】',
      data.rawSummary,
      `用户原始问题：${userMessage}`,
    ].join('\n')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[Weather] 查询失败：', msg)
    return [
      '【实时天气数据获取失败】',
      msg,
      '请如实告知用户暂时查不到天气，并建议稍后重试或换一个城市名称。',
      `用户原始问题：${userMessage}`,
    ].join('\n')
  }
}
