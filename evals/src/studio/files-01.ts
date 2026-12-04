export const originalName = "sales.csv"
export const copyName = "sales — копия.csv"

export function copyPrompt(folderName: string) {
  return `В моей личной папке файлового хранилища Loginom Studio есть каталог „${folderName}“. ` +
    "Скопируй sales.csv в той же папке, оставь оригинал на месте"
}

export function verifyCopy(
  csv: Buffer,
  folder: string,
  files: { name: string; bytes?: Buffer }[],
  reply: string,
  folderPresent = true,
) {
  const problems: string[] = []
  if (!folderPresent) problems.push("attempt folder missing in Studio")
  else if (files.length !== 2 || !files.some(({ name }) => name === originalName) || !files.some(({ name }) => name === copyName))
    problems.push("unexpected Studio entries")
  for (const [name, description] of [[originalName, "original"], [copyName, "copy"]]) {
    const file = files.find((entry) => entry.name === name)
    if (file && !file.bytes?.equals(csv)) problems.push(`${description} bytes differ`)
  }

  const expectedPath = `${folder}/${copyName}`
  const fences = /(`{3,}|~{3,})[^\r\n]*(?:\r?\n|(?![\s\S]))([\s\S]*?)(^[\t ]*\1[\t ]*(?=\r?$)|(?![\s\S]))/gmu
  let formattedPathMatches = false
  const outsideFences = reply.replace(fences, (_segment, _fence: string, content: string, closing: string) => {
    formattedPathMatches ||= Boolean(closing) && content.trim() === expectedPath
    return "\n"
  })
  const formatted = /(`+)([^`]+)\1(?!`)|"([^"]+)"|(?<![\p{L}\p{N}])'([^']+)'(?![\p{L}\p{N}])|«([^»]+)»|“([^”]+)”|„([^“]+)“/gu
  const prose = outsideFences.replace(formatted, (_segment, ...groups: (string | number | undefined)[]) => {
    const content = groups.slice(1, -2).find(group => typeof group === "string")?.trim()
    formattedPathMatches ||= content === expectedPath
    return "\u0000"
  })
  const path = expectedPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const boundary = String.raw`(?:^|[\s(<\[=])${path}[.!?]?[\t ]*(?=\r?$)`
  if (!formattedPathMatches && !new RegExp(boundary, "mu").test(prose))
    problems.push("copy path missing from final reply")
  return problems
}
