import { expect, test } from "bun:test"
import { copyPrompt, verifyCopy } from "./files-01"

test("requires both byte-identical Studio files and the exact copy path in the final reply", () => {
  const csv = Buffer.from("order,amount\r\nα,42\r\n")
  const folder = "/sample-user/attempt"
  const copy = "sales — копия.csv"
  const reply = `Готово: \`${folder}/${copy}\`.`
  const files = [{ name: "sales.csv", bytes: csv }, { name: copy, bytes: Buffer.from(csv) }]
  expect(verifyCopy(csv, folder, files, reply)).toEqual([])
  expect(verifyCopy(csv, folder, files.slice(0, 1), reply)).toEqual(["unexpected Studio entries"])
  expect(verifyCopy(csv, folder, [...files, { name: "extra.csv" }], reply)).toContain("unexpected Studio entries")
  expect(verifyCopy(csv, folder, [{ ...files[0]!, bytes: Buffer.from("other") }, files[1]!], reply))
    .toContain("original bytes differ")
  expect(verifyCopy(csv, folder, [files[0]!, { ...files[1]!, bytes: Buffer.from("other") }], reply))
    .toContain("copy bytes differ")
  expect(verifyCopy(csv, folder, files, reply.replace(folder, "/other/attempt")))
    .toContain("copy path missing from final reply")
  expect(verifyCopy(csv, folder, files, reply.replace(".csv", ".csv.bak")))
    .toContain("copy path missing from final reply")
})

test("checks the entire copy path in quoted replies and accepts a standalone path in prose", () => {
  const csv = Buffer.from("order,amount\r\n1,42\r\n")
  const folder = "/sample-user/attempt"
  const copy = "sales — копия.csv"
  const files = [{ name: "sales.csv", bytes: csv }, { name: copy, bytes: csv }]
  const full = `${folder}/${copy}`
  for (const [open, close] of [["`", "`"], ["``", "``"], ['"', '"'], ["«", "»"], ["„", "“"], ["“", "”"], ["'", "'"]]) {
    expect(verifyCopy(csv, folder, files, `Готово: ${open}${full}${close}.`)).toEqual([])
    expect(verifyCopy(csv, folder, files, `Готово: ${open}${full} backup${close}.`))
      .toContain("copy path missing from final reply")
  }
  const nestedBacktick = "Путь копии: ``" + full + "` backup``."
  expect(verifyCopy(csv, folder, files, nestedBacktick)).toContain("copy path missing from final reply")
  const tripleTicks = "```" + full + "```"
  expect(verifyCopy(csv, folder, files, `Путь копии: ${tripleTicks}.`)).toEqual([])
  expect(verifyCopy(csv, folder, files, tripleTicks)).toEqual([])
  const splitPath = full.replace(" — ", " —\n")
  expect(verifyCopy(csv, folder, files, "Путь копии: ``" + splitPath + "``.")).toEqual([])
  expect(verifyCopy(csv, folder, files, "Путь копии: ``\n\n" + splitPath + "\n\n``"))
    .toContain("copy path missing from final reply")
  expect(verifyCopy(csv, folder, files, `Копия сохранена: ${full}.`)).toEqual([])
  expect(verifyCopy(csv, folder, files, `Копия сохранена:    «${full}».`)).toEqual([])
  expect(verifyCopy(csv, folder, files, `Не «${full} backup», а ${full}.`)).toEqual([])
})

test("checks the entire multiline quote or code block and rejects longer paths in prose", () => {
  const csv = Buffer.from("order,amount\r\n1,42\r\n")
  const folder = "/sample-user/attempt"
  const copy = "sales — копия.csv"
  const files = [{ name: "sales.csv", bytes: csv }, { name: copy, bytes: csv }]
  const full = `${folder}/${copy}`
  const block = (value: string) => ["```text", value, "```"].join("\n")
  expect(verifyCopy(csv, folder, files, block(full))).toEqual([])
  for (const prefix of ["Путь копии:\n", "### Путь копии", block("Пример")]) {
    const indented = `${prefix}\n    ${full}`
    expect(verifyCopy(csv, folder, files, indented)).toEqual([])
    expect(verifyCopy(csv, folder, files, `${indented}\n    backup`)).toContain("copy path missing from final reply")
    expect(verifyCopy(csv, folder, files, `${indented}\n\n    backup`)).toContain("copy path missing from final reply")
  }
  expect(verifyCopy(csv, folder, files, `Копия сохранена: «\n${full}\n»`)).toEqual([])
  for (const reply of [`«\n${full} backup\n»`, `«${full}\nbackup»`, block(`${full} backup`),
    block(`${full}\nbackup`), ["`".repeat(3), full].join("\n"), ["«", full, block("backup"), "»"].join("\n"),
    `Копия сохранена: ${full} backup`]) {
    expect(verifyCopy(csv, folder, files, reply)).toContain("copy path missing from final reply")
  }
  expect(verifyCopy(csv, folder, files, `${block(`${full} backup`)}\nКопия: ${full}.`)).toEqual([])
  expect(verifyCopy(csv, folder, files, `«\n\n    ${full}\n\nbackup\n»`))
    .toContain("copy path missing from final reply")
  const nested = ["- Пример", "", "    ```", `    ${full}`]
  expect(verifyCopy(csv, folder, files, [...nested, "    ```"].join("\n"))).toEqual([])
  expect(verifyCopy(csv, folder, files, [...nested, "```"].join("\n")))
    .toContain("copy path missing from final reply")
  expect(verifyCopy(csv, folder, files, nested.join("\n")))
    .toContain("copy path missing from final reply")
  const listBlock = ["- Готово", "", "- Результат", "    ### Путь копии", `        ${full}`, "        backup"]
  expect(verifyCopy(csv, folder, files, listBlock.join("\n")))
    .toContain("copy path missing from final reply")
  const outsideList = ["- Пример", "", "  ```", `  ${full}`, "```"]
  expect(verifyCopy(csv, folder, files, [...outsideList.slice(0, -1), "    ```"].join("\n"))).toEqual([])
  const quotedCode = ["> ~~~text", `> «${full}»`, "> backup", "> ~~~"]
  const outsideQuote = ["- Пример", "", "  ```", "  чужое содержимое", "«", "> ~~~", `> ${full}`, "> ~~~", "»"]
  for (const reply of [outsideList, quotedCode, outsideQuote]) {
    expect(verifyCopy(csv, folder, files, reply.join("\n"))).toContain("copy path missing from final reply")
  }
})

test("accepts the exact path on a continued paragraph line with indentation", () => {
  const csv = Buffer.from("order,amount\r\n1,42\r\n")
  const folder = "/sample-user/attempt"
  const copy = "sales — копия.csv"
  const files = [{ name: "sales.csv", bytes: csv }, { name: copy, bytes: csv }]
  const full = `${folder}/${copy}`
  for (const line of [`    \`${full}\`.`, `    ${full}.`]) {
    const reply = `Путь копии:\n${line}`
    expect(verifyCopy(csv, folder, files, reply)).toEqual([])
    expect(verifyCopy(csv, folder, files, `${reply}\n\n${line}\n    backup`)).toEqual([])
  }
  expect(verifyCopy(csv, folder, files, `Путь копии:\n    «\n    \`${full}\`\n    backup\n    »`))
    .toContain("copy path missing from final reply")
  expect(verifyCopy(csv, folder, files, `Путь копии:\n    «${full}».`)).toEqual([])
  expect(verifyCopy(csv, folder, files, `- Путь копии:\n    «${full}».`)).toEqual([])
  expect(verifyCopy(csv, folder, files, `- Путь копии:\n    ${full}.`)).toEqual([])
  expect(verifyCopy(csv, folder, files, `- Путь копии:\n    «${full} backup».`))
    .toContain("copy path missing from final reply")
})

test("accepts a longer closing fence of the same type", () => {
  const csv = Buffer.from("order,amount\r\n1,42\r\n")
  const folder = "/sample-user/attempt"
  const copy = "sales — копия.csv"
  const files = [{ name: "sales.csv", bytes: csv }, { name: copy, bytes: csv }]
  const full = `${folder}/${copy}`
  expect(verifyCopy(csv, folder, files, ["```text", full, "````"].join("\n"))).toEqual([])
  expect(verifyCopy(csv, folder, files, ["~~~~text", full, "~~~~~"].join("\n"))).toEqual([])
  for (const close of ["~~~", "````"]) {
    expect(verifyCopy(csv, folder, files, ["~~~~text", full, close].join("\n")))
      .toContain("copy path missing from final reply")
  }
})

test("keeps a four-space-indented fence inside the code block", () => {
  const csv = Buffer.from("order,amount\r\n1,42\r\n")
  const folder = "/sample-user/attempt"
  const copy = "sales — копия.csv"
  const files = [{ name: "sales.csv", bytes: csv }, { name: copy, bytes: csv }]
  const full = `${folder}/${copy}`
  expect(verifyCopy(csv, folder, files, ["```text", full, "   ```"].join("\n"))).toEqual([])
  const reply = ["```text", full, "    ```", "backup", "```"].join("\n")
  expect(verifyCopy(csv, folder, files, reply)).toContain("copy path missing from final reply")
})

test("treats proved loss of the attempt folder as a product mismatch even if the answer gives the copy path", () => {
  const csv = Buffer.from("order,amount\r\nα,42\r\n")
  const folder = "/sample-user/attempt"
  expect(verifyCopy(csv, folder, [], `Готово: \`${folder}/sales — копия.csv\`.`, false))
    .toContain("attempt folder missing in Studio")
})

test("locates the folder by name in Studio, with the original user request", () => {
  expect(copyPrompt("FILES-01-example")).toBe(
    "В моей личной папке файлового хранилища Loginom Studio есть каталог „FILES-01-example“. " +
    "Скопируй sales.csv в той же папке, оставь оригинал на месте",
  )
})
