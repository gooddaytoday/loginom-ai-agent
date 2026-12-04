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
  const formatted = /(`+)([^`\r\n]+)\1|"([^"\r\n]+)"|'([^'\r\n]+)'|«([^»\r\n]+)»|“([^”\r\n]+)”|„([^“\r\n]+)“/gu
  let formattedPathMatches = false
  const prose = reply.replace(formatted, (segment, ...groups: (string | number | undefined)[]) => {
    const content = groups.slice(1, -2).find(group => typeof group === "string")?.trim()
    if (!content?.startsWith("/")) return segment
    formattedPathMatches ||= content === expectedPath
    return " "
  })
  const path = expectedPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const boundary = String.raw`(?:^|[\s\u0060"'(<\[«=])${path}(?=$|[\s\u0060"')>\]»,!?;:]|\.(?=$|\s))`
  if (!formattedPathMatches && !new RegExp(boundary, "u").test(prose))
    problems.push("copy path missing from final reply")
  return problems
}
