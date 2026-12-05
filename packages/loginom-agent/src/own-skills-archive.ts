import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from "@zip.js/zip.js"
import {
  isSkillReference,
  skillArchiveLimit,
  skillFileCount,
  skillFileLimit,
  skillImportLimit,
  skillMarkdownLimit,
  type InspectSkill,
  type SkillDraft,
} from "./own-skills-contract"

export function skillMarkdown(skill: SkillDraft) {
  return `---\nname: ${JSON.stringify(skill.name)}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${skill.instructions}\n`
}

export async function packSkill(skill: SkillDraft) {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  const options = { useWebWorkers: false }
  await zip.add("SKILL.md", new TextReader(skillMarkdown(skill)), options)
  for (const file of skill.files) await zip.add(file.path, new TextReader(file.text), options)
  return (await zip.close()).toBase64()
}

export async function unpackSkill(content: string): Promise<typeof InspectSkill.Type> {
  const bytes = Uint8Array.fromBase64(content)
  if (bytes.length > skillArchiveLimit) throw new Error("Skill archive exceeds the size limit")

  const zip = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false, checkSignature: true })
  const names = new Set<string>()
  const files: Array<{ path: string; text: string }> = []
  let entries = 0
  let total = 0
  let markdown: string | undefined

  try {
    for await (const entry of zip.getEntriesGenerator()) {
      if (++entries > 4 * (skillFileCount + 1)) throw new Error("Too many archive entries")
      if (entry.directory) continue
      const path = entry.filename
      const main = path === "SKILL.md"
      const limit = main ? skillMarkdownLimit - 1 : skillFileLimit
      const key = path.toLowerCase()
      if (
        !entry.getData ||
        names.has(key) ||
        names.size >= skillFileCount + 1 ||
        (!main && !isSkillReference(path)) ||
        entry.encrypted ||
        (!entry.msDosCompatible && ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000) ||
        entry.uncompressedSize > limit
      )
        throw new Error("Invalid skill archive entry")
      names.add(key)

      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
      let size = 0
      let text = ""
      await entry.getData(
        new WritableStream<Uint8Array>({
          write(chunk) {
            size += chunk.length
            total += chunk.length
            if (size > limit || total > skillImportLimit + skillMarkdownLimit)
              throw new Error("Skill archive exceeds the text limit")
            text += decoder.decode(chunk, { stream: true })
          },
        }),
      )
      text += decoder.decode()
      if (main) markdown = text
      else files.push({ path, text })
    }

    if (markdown === undefined) throw new Error("Missing SKILL.md")
    return { markdown, files }
  } finally {
    await zip.close()
  }
}
