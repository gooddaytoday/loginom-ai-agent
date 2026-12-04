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

  if (!hasReplyPath(reply, `${folder}/${copyName}`)) problems.push("copy path missing from final reply")
  return problems
}

function hasReplyPath(reply: string, expectedPath: string) {
  // Use one pass so nested formatting cannot turn a longer literal into just the expected path.
  const literals = new RegExp([
    /^ {0,3}(?<fence>(?<marker>[`~])\k<marker>{2,})(?!\k<marker>)(?:(?<=~)[^\r\n]*|[^`\r\n]*)(?:\r?\n|(?![\s\S]))(?<block>[\s\S]*?)(?<closing>^ {0,3}\k<fence>\k<marker>*[\t ]*(?=\r?$)|(?![\s\S]))/.source,
    /^(?<indented>(?: {4}| {0,3}\t)[^\r\n]*(?:\r?\n(?:[\t ]*\r?\n)*(?: {4}| {0,3}\t)[^\r\n]*)*)/.source,
    /(?<!`)(?<ticks>`+)(?!`)(?<inline>(?:(?!\r?\n[\t ]*\r?\n)[\s\S])+?)(?<!`)\k<ticks>(?!`)/.source,
    /"(?<double>[^"]+)"|(?<![\p{L}\p{N}])'(?<single>[^']+)'(?![\p{L}\p{N}])|«(?<guillemets>[^»]+)»|“(?<curly>[^”]+)”|„(?<low>[^“]+)“/u.source,
  ].join("|"), "dgmu")
  let prose = ""
  let end = 0
  for (const match of markIndentedProse(reply).matchAll(literals)) {
    const groups = match.indices!.groups!
    const range = groups.fence ? match.groups?.closing && groups.block :
      groups.indented ?? groups.inline ?? groups.double ?? groups.single ?? groups.guillemets ?? groups.curly ?? groups.low
    if (range) {
      const value = reply.slice(range[0], range[1])
      if ((range === groups.inline ? value.replace(/\r\n?|\n/g, " ") : value).trim() === expectedPath) return true
    }
    prose += reply.slice(end, match.index) + "\u0000"
    end = match.index + match[0].length
  }
  const path = expectedPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const boundary = String.raw`(?:^|[\s(<\[=])${path}[.!?]?[\t ]*(?=\r?$)`
  return new RegExp(boundary, "mu").test(prose + reply.slice(end))
}

function markIndentedProse(reply: string) {
  const indent = /^(?: {4}| {0,3}\t)[\t ]*(?=\S)(?!(?:`{3,}[^`\r\n]*|~{3,}[^\r\n]*)(?=\r?$))/gm
  const source = reply.replaceAll("\u0001", "\uFFFD")
  const tagged = source.replace(indent, (spaces, offset: number) => `${spaces}\u0001${offset}\u0001`)
  if (tagged === source) return source

  // Release only lines confirmed as prose by Markdown, leaving fence syntax intact and source indices unchanged.
  const proseLines = new Set<number>()
  Bun.markdown.render(tagged, {
    paragraph(block) {
      for (const tag of block.matchAll(/\u0001(\d+)\u0001/g)) proseLines.add(Number(tag[1]))
      return ""
    },
  })
  return source.replace(indent, (spaces, offset: number) => proseLines.has(offset) ? `\u0001${spaces.slice(1)}` : spaces)
}
