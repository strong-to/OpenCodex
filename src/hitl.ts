/**
 * HITL（Human-in-the-Loop）人为参与机制
 * 当智能体执行到高风险操作时，主动中断并等待人工确认
 * 对应第一讲介绍的 HITL 概念
 */

import readline from 'readline'

/** 高风险操作关键词 */
const HIGH_RISK_KEYWORDS = [
  'rm -rf',
  'drop table',
  'delete from',
  'format',
  'sudo',
  'chmod 777',
  '删除所有',
  '清空数据库',
  '格式化',
]

export interface HitlConfirmMeta {
  kind?: 'risk' | 'file_write'
  filename?: string
  preview?: string
  /** 展示用沙箱相对路径，如 output/xxx.md */
  sandboxPath?: string
  /** 文件将写入的绝对路径 */
  absolutePath?: string
  /** 沙箱输出目录绝对路径 */
  outputDir?: string
  /** 路径校验是否通过 */
  pathSafe?: boolean
}

export type HitlConfirmFn = (
  operationDesc: string,
  meta?: HitlConfirmMeta
) => Promise<boolean>

export interface HitlConfig {
  /** 是否开启 HITL（默认 true） */
  enabled?: boolean
  /** 自定义高风险关键词 */
  extraKeywords?: string[]
  /** 自动同意（用于自动化测试，生产环境不要开） */
  autoApprove?: boolean
  /** 自定义确认器（Web 注入；未提供时走终端 readline） */
  confirmFn?: HitlConfirmFn
  /**
   * 写入沙箱文件前是否始终确认（Web 建议 true，便于演示）
   * 未设置时：有 confirmFn 则默认 true，否则 false（CLI 仅高风险才问）
   */
  confirmFileWrites?: boolean
}

/**
 * 检测操作内容是否包含高风险关键词
 */
export function isHighRiskOperation(content: string, extraKeywords: string[] = []): boolean {
  const keywords = [...HIGH_RISK_KEYWORDS, ...extraKeywords]
  const lower = content.toLowerCase()
  return keywords.some(kw => lower.includes(kw.toLowerCase()))
}

/**
 * 等待用户在终端输入确认
 */
async function waitForConfirmation(prompt: string): Promise<boolean> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  })

  return new Promise(resolve => {
    rl.question(prompt, answer => {
      rl.close()
      resolve(answer.trim().toLowerCase() === 'y' || answer.trim().toLowerCase() === 'yes')
    })
  })
}

/**
 * HITL 检查点（高风险语义）
 */
export async function hitlCheckpoint(
  operationDesc: string,
  config: HitlConfig = {}
): Promise<boolean> {
  const { enabled = true, extraKeywords = [], autoApprove = false, confirmFn } = config

  if (!enabled) return true

  if (!isHighRiskOperation(operationDesc, extraKeywords)) return true

  console.log('\n' + '='.repeat(50))
  console.log('⚠️  [HITL] 检测到高风险操作，需要人工确认')
  console.log('='.repeat(50))
  console.log(`操作描述：${operationDesc}`)
  console.log('='.repeat(50))

  if (autoApprove) {
    console.log('[HITL] 自动同意模式，继续执行...\n')
    return true
  }

  const approved = confirmFn
    ? await confirmFn(operationDesc, { kind: 'risk' })
    : await waitForConfirmation('\n请确认是否继续执行？(y/n): ')

  if (approved) {
    console.log('[HITL] 已确认，继续执行...\n')
  } else {
    console.log('[HITL] 已拒绝，操作中止。\n')
  }

  return approved
}

/**
 * 沙箱写文件确认
 * Web（有 confirmFn）默认每次写入都确认，便于体现 HITL + 沙箱路径
 */
export async function hitlFileWriteConfirm(
  filename: string,
  content: string,
  options: {
    sandboxPath: string
    absolutePath: string
    outputDir: string
    pathSafe: boolean
  },
  config: HitlConfig = {}
): Promise<boolean> {
  const { enabled = true, autoApprove = false, confirmFn, confirmFileWrites, extraKeywords = [] } =
    config

  if (!enabled) return true
  if (autoApprove) return true

  const alwaysConfirm =
    confirmFileWrites ?? Boolean(confirmFn)
  const risky = isHighRiskOperation(`写入文件：${filename}`, extraKeywords)

  if (!alwaysConfirm && !risky) return true

  const desc = options.pathSafe
    ? `是否确认生成文件「${filename}」，并放在以下文件夹内？\n${options.outputDir}`
    : `路径校验失败，拒绝越界写入：${filename}`

  console.log('\n' + '='.repeat(50))
  console.log('📁 [HITL] 沙箱写文件确认')
  console.log('='.repeat(50))
  console.log(desc)
  console.log(`完整路径：${options.absolutePath}`)
  console.log('='.repeat(50))

  // 路径不安全时仍弹确认，但批准也不应写入（由调用方再校验）
  if (confirmFn) {
    const approved = await confirmFn(desc, {
      kind: 'file_write',
      filename,
      preview: content.slice(0, 1500),
      sandboxPath: options.sandboxPath,
      absolutePath: options.absolutePath,
      outputDir: options.outputDir,
      pathSafe: options.pathSafe,
    })
    console.log(approved ? '[HITL] 已同意\n' : '[HITL] 已拒绝写入\n')
    return approved && options.pathSafe
  }

  if (!options.pathSafe) {
    console.log('[HITL] 路径不安全，已拦截\n')
    return false
  }

  const approved = await waitForConfirmation('\n确认写入该文件夹？(y/n): ')
  console.log(approved ? '[HITL] 已同意\n' : '[HITL] 已拒绝写入\n')
  return approved
}
