import { expect, test } from "bun:test"
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { packSkill, unpackSkill } from "../src/own-skills-archive"

test("the skill file contains the main document and every text reference", async () => {
  const files = [
    { path: "references/Сверка.md", text: "# Справка\n\nТочный текст\r\n" },
    { path: "columns.csv", text: "name,type\nCount,integer\n" },
  ]
  const archive = await packSkill({
    name: 'Сверка: столбцы #1',
    description: 'Когда проверяешь тип "целое"',
    instructions: "Используй справку.",
    files,
  })

  expect(await unpackSkill(archive)).toEqual({
    markdown: '---\nname: "Сверка: столбцы #1"\ndescription: "Когда проверяешь тип \\"целое\\""\n---\n\nИспользуй справку.\n',
    files,
  })
})

test.each(["run.sh", "../outside.md", "skill.md"])("the skill file refuses entry %s", async (name) => {
  const writer = new ZipWriter(new Uint8ArrayWriter())
  const options = { useWebWorkers: false }
  await writer.add("SKILL.md", new TextReader("# Instructions"), options)
  await writer.add(name, new TextReader("unexpected entry"), options)
  const bytes = await writer.close()

  await expect(unpackSkill(bytes.toBase64())).rejects.toThrow("Invalid skill archive entry")
})

test("the skill file rejects instructions over the UTF-8 size budget", async () => {
  const writer = new ZipWriter(new Uint8ArrayWriter())
  await writer.add("SKILL.md", new TextReader("я".repeat(19_500)), { useWebWorkers: false })
  const bytes = await writer.close()

  await expect(unpackSkill(bytes.toBase64())).rejects.toThrow("Invalid skill archive entry")
})
