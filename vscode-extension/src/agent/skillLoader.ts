import * as fs from 'fs'
import * as path from 'path'

export interface Skill {
  name: string
  fileName: string
  description: string
  script: string
  examples?: string
  raw: string
}

function parseSkillFile(filePath: string): Skill {
  const raw = fs.readFileSync(filePath, 'utf-8')
  const lines = raw.split('\n')
  const nameMatch = lines.find(l => l.startsWith('# '))
  const name = nameMatch
    ? nameMatch.replace('# ', '').trim()
    : path.basename(filePath, '.skill.md')

  const sections: Record<string, string> = {}
  let currentSection = ''
  let currentContent: string[] = []

  for (const line of lines) {
    if (line.startsWith('## ')) {
      if (currentSection) {
        sections[currentSection] = currentContent.join('\n').trim()
      }
      currentSection = line.replace('## ', '').trim()
      currentContent = []
    } else if (!line.startsWith('# ')) {
      currentContent.push(line)
    }
  }
  if (currentSection) {
    sections[currentSection] = currentContent.join('\n').trim()
  }

  return {
    name,
    fileName: path.basename(filePath),
    description: sections['Description'] || '',
    script: sections['Script'] || '',
    examples: sections['Examples'],
    raw,
  }
}

export function loadSkills(skillsDir: string): Skill[] {
  const resolvedDir = path.resolve(skillsDir)
  if (!fs.existsSync(resolvedDir)) {
    return []
  }
  return fs
    .readdirSync(resolvedDir)
    .filter(f => f.endsWith('.skill.md'))
    .map(file => parseSkillFile(path.join(resolvedDir, file)))
}

export function buildSkillsPrompt(skills: Skill[]): string {
  if (!skills.length) return ''
  const body = skills
    .map((skill, i) => {
      let desc = `${i + 1}. **${skill.name}**\n   触发条件：${skill.description}`
      if (skill.script) {
        desc += `\n   执行要点：${skill.script.split('\n').slice(0, 4).join('；')}`
      }
      return desc
    })
    .join('\n\n')

  return `
## 你具备以下专项技能（Skill）

${body}

当用户输入符合某个技能触发条件时，请按该技能逻辑处理；需要改代码或跑命令时，使用提供的工具。
`
}
