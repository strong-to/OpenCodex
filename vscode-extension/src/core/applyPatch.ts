/**
 * 在文件原文上做精确替换。old_string 必须在文件中唯一（除非 replace_all）。
 * 比整文件覆盖更省 token、更不容易写坏。
 */
export function applySearchReplace(
  content: string,
  oldString: string,
  newString: string,
  replaceAll = false
): string {
  if (!oldString) {
    throw new Error('old_string 不能为空。新建文件请用 write_file。')
  }
  if (!content.includes(oldString)) {
    const hint = content.slice(0, 400).replace(/\s+/g, ' ')
    throw new Error(`找不到要替换的原文。请先 read_file，复制精确片段。文件开头：${hint}`)
  }
  if (replaceAll) {
    return content.split(oldString).join(newString)
  }
  const first = content.indexOf(oldString)
  const second = content.indexOf(oldString, first + oldString.length)
  if (second !== -1) {
    throw new Error('原文出现多次。请提供更长的唯一片段，或设置 replace_all=true。')
  }
  return content.slice(0, first) + newString + content.slice(first + oldString.length)
}
