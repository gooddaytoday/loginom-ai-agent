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

const fence = /^ {0,3}(?<fence>(?<marker>[`~])\k<marker>{2,})(?!\k<marker>)(?:(?<=~)[^\r\n]*|[^`\r\n]*)(?:\r?\n|(?![\s\S]))(?<block>[\s\S]*?)(?<closing>^ {0,3}\k<fence>\k<marker>*[\t ]*(?=\r?$)|(?![\s\S]))/.source
const inline = /(?<!`)(?<ticks>`+)(?!`)(?<inline>(?:(?!\r?\n[\t ]*\r?\n)[\s\S])+?)(?<!`)\k<ticks>(?!`)/.source
const quotes = /"(?<double>[^"]+)"|(?<![\p{L}\p{N}])'(?<single>[^']+)'(?![\p{L}\p{N}])|«(?<guillemets>[^»]+)»|“(?<curly>[^”]+)”|„(?<low>[^“]+)“/u.source

function hasReplyPath(reply: string, expectedPath: string) {
  const markdown = checkMarkdownPath(reply, expectedPath)
  if (markdown.exact) return true
  const source = markdown.prose
  // Use one pass so nested formatting cannot turn a longer literal into just the expected path.
  const literals = new RegExp([
    fence,
    /^(?<indented>(?: {4}| {0,3}\t)[^\r\n]*(?:\r?\n(?:[\t ]*\r?\n)*(?: {4}| {0,3}\t)[^\r\n]*)*)/.source,
    inline, quotes,
  ].join("|"), "dgmu")
  let prose = ""
  let end = 0
  for (const match of source.matchAll(literals)) {
    const groups = match.indices!.groups!
    const range = groups.fence ? match.groups?.closing && groups.block :
      groups.indented ?? groups.inline ?? groups.double ?? groups.single ?? groups.guillemets ?? groups.curly ?? groups.low
    if (range) {
      const value = source.slice(range[0], range[1])
      if ((range === groups.inline ? value.replace(/\r\n?|\n/g, " ") : value).trim() === expectedPath) return true
    }
    prose += source.slice(end, match.index) + "\u0000"
    end = match.index + match[0].length
  }
  const path = expectedPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const boundary = String.raw`(?:^|[\s(<\[=])${path}[.!?]?[\t ]*(?=\r?$)`
  return new RegExp(boundary, "mu").test(prose + source.slice(end))
}

function checkMarkdownPath(reply: string, expectedPath: string) {
  const prefix = expectedPath.match(/^\S+/)![0]
  const protectedRanges = [...reply.matchAll(new RegExp([fence, inline, quotes].join("|"), "gmu"))]
    .filter(match => !match.groups?.inline)
  const protectedAt = (offset: number) => protectedRanges.find(range => range.index <= offset && offset < range.index + range[0].length)
  const offsets: number[] = []
  let marker = "\uE000"
  while (reply.includes(marker)) marker += "\uE000"
  const tags = new RegExp(`${marker}(\\d+)\uE001`, "g")
  // Tag path text rather than surrounding Markdown so the parser sees the original block syntax.
  const tagged = reply.replaceAll(prefix, (value, offset: number) => `${value[0]}${marker}${offsets.push(offset) - 1}\uE001${value.slice(1)}`)
  if (!offsets.length) return { exact: false, prose: reply }
  const markedOffsets = (text: string) => [...text.matchAll(tags)].map(tag => offsets[Number(tag[1])]!)
  const blocked = new Set<number>()
  let codeOrdinal = 0
  let exact = false
  const prose = (text: string) => {
    for (const offset of markedOffsets(text)) {
      const raw = protectedAt(offset)?.groups
      if (raw) {
        const quoted = raw.double ?? raw.single ?? raw.guillemets ?? raw.curly ?? raw.low
        exact ||= quoted?.trim() === expectedPath
        continue
      }
      if (!reply.startsWith(expectedPath, offset)) continue
      const tail = reply.slice(offset + expectedPath.length).split(/\r\n?|\n/, 1)[0]!
      exact ||= (offset === 0 || /[\s(<\[=]/u.test(reply[offset - 1]!)) && /^[.!?]?[\t ]*$/u.test(tail)
    }
    return ""
  }
  Bun.markdown.render(tagged, {
    code(text) {
      ++codeOrdinal
      const positions = markedOffsets(text)
      for (const offset of positions) blocked.add(offset)
      exact ||= text.replace(tags, "").trim() === expectedPath && positions.some(offset => {
        const raw = protectedAt(offset)
        const opener = completeCodeOpener(reply, offset, codeOrdinal, marker)
        return opener !== undefined && (!raw || Boolean(raw.groups?.fence) && raw.index === opener)
      })
      return ""
    },
    codespan(text) {
      exact ||= text.replace(tags, "").replace(/\r\n?|\n/g, " ").trim() === expectedPath &&
        markedOffsets(text).some(offset => !protectedAt(offset))
      return ""
    },
    paragraph: prose,
    listItem: prose,
  })
  return { exact, prose: reply.replaceAll(prefix, (value, offset: number) => blocked.has(offset) ? `\u0000${value.slice(1)}` : value) }
}

function completeCodeOpener(reply: string, offset: number, ordinal: number, marker: string): number | "indented" | undefined {
  const lines = [...reply.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)]
  const current = lines.findIndex(line => line.index <= offset && offset < line.index + line[0].length)
  const unquote = /^[\t ]*(?:>[\t ]*)*/
  const container = /^[\t ]*(?:(?:>|[-+*](?=[\t ])|\d{1,9}[.)](?=[\t ]))[\t ]*)*/
  const delimiter = /^(`{3,}|~{3,})(.*)$/
  const content = (line: RegExpMatchArray) => line[0].replace(/[\r\n]+$/, "")
  const meaningful = (line: RegExpMatchArray) => content(line).replace(unquote, "").trim()
  const before = lines.slice(0, current).findLast(meaningful)
  const open = before && delimiter.exec(content(before).replace(container, ""))
  if (!before || !open || open[1]!.startsWith("`") && open[2]!.includes("`")) return "indented"
  // An indented block needs no closing fence. Check that the preceding delimiter actually opened this block.
  const opening = codeBlocks(reply.slice(0, before.index! + before[0].length))
  if (opening.length !== ordinal || opening.at(-1)?.trim() ||
    opening.length !== codeBlocks(reply.slice(0, before.index)).length + 1) return "indented"
  const after = lines.slice(current + 1).find(meaningful)
  const close = after && delimiter.exec(content(after).replace(unquote, ""))
  if (!after || !close || close[1]![0] !== open[1]![0] || close[1]!.length < open[1]!.length || close[2]!.trim()) return
  // A delimiter in another list or quote is not a close. A probe at its source indentation must still belong to this block.
  const prefix = content(after).match(unquote)![0]
  if (codeBlocks(`${reply.slice(0, after.index)}${prefix}${marker}\n`)[ordinal - 1]?.includes(marker)) return before.index
}

function codeBlocks(reply: string) {
  const blocks: string[] = []
  Bun.markdown.render(reply, {
    code(text) {
      blocks.push(text)
      return ""
    },
  })
  return blocks
}
