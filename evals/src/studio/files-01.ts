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
  // Use one pass so nested formatting cannot turn a longer literal into just the expected path.
  const literals = new RegExp([
    /^ {0,3}(?<fence>(?<marker>[`~])\k<marker>{2,})(?!\k<marker>)(?:(?<=~)[^\r\n]*|[^`\r\n]*)(?:\r?\n|(?![\s\S]))(?<block>[\s\S]*?)(?<closing>^ {0,3}\k<fence>\k<marker>*[\t ]*(?=\r?$)|(?![\s\S]))/.source,
    /(?:(?<![\s\S])|(?<=\n[\t ]*\r?\n))(?<indented>(?: {4}| {0,3}\t)[^\r\n]*(?:\r?\n(?:[\t ]*\r?\n)*(?: {4}| {0,3}\t)[^\r\n]*)*)/.source,
    /(?<!`)(?<ticks>`+)(?!`)(?<inline>(?:(?!\r?\n[\t ]*\r?\n)[\s\S])+?)(?<!`)\k<ticks>(?!`)/.source,
    /"(?<double>[^"]+)"|(?<![\p{L}\p{N}])'(?<single>[^']+)'(?![\p{L}\p{N}])|«(?<guillemets>[^»]+)»|“(?<curly>[^”]+)”|„(?<low>[^“]+)“/u.source,
  ].join("|"), "gmu")
  let formattedPathMatches = false
  const prose = reply.replace(literals, (_segment, ...captures: unknown[]) => {
    const groups = captures.at(-1) as Record<string, string | undefined>
    const content = groups.fence ? groups.closing && groups.block :
      groups.indented ?? groups.inline?.replace(/\r\n?|\n/g, " ") ??
      groups.double ?? groups.single ?? groups.guillemets ?? groups.curly ?? groups.low
    formattedPathMatches ||= content?.trim() === expectedPath
    return "\u0000"
  })
  const path = expectedPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const boundary = String.raw`(?:^|[\s(<\[=])${path}[.!?]?[\t ]*(?=\r?$)`
  if (!formattedPathMatches && !new RegExp(boundary, "mu").test(prose))
    problems.push("copy path missing from final reply")
  return problems
}
