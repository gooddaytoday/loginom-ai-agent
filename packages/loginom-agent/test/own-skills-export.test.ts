import { expect, test } from "bun:test"
import { skillExportFindings } from "../src/own-skills-export"

const draft = { name: "Проверка полей", description: "При сверке.", instructions: "Сверь типы.", files: [] }

test.each([
  "/srv/eight-fixture/input.csv",
  "path:/srv/eight-fixture/input.csv",
  "~/eight-fixture/input.csv",
  "path:~fixture/eight-fixture/input.csv",
  "~/",
  String.raw`~\Documents\review-fixture\input.csv`,
  String.raw`~пользователь\Documents\review-fixture\input.csv`,
  "~\\",
  String.raw`D:\Eight-fixture\report.txt`,
  JSON.stringify({ file: String.raw`D:\Eight-fixture\report.txt` }),
  String.raw`\\test-host\share\input.csv`,
  "file:///srv/eight-fixture/input.csv",
])("blocks local paths found in the complete instructions", (value) => {
  const instructions = "Сначала проверь заголовки. ".repeat(100) + value
  expect(skillExportFindings({ ...draft, instructions })).toEqual([{ part: "instructions" }])
})

test("reports affected fields and references without returning the values", () => {
  const decoy = ["sample", "value", "E8"].join("-")
  const tokenName = ["ghp", "EIGHTfixture123character456s"].join("_")
  expect(
    skillExportFindings({
      ...draft,
      name: "Отчёт /srv/eight-fixture",
      description: "Пароль: " + decoy,
      files: [
        { path: "references/rules.txt", text: "token: " + decoy },
        { path: `references/${tokenName}.txt`, text: "Справка" },
      ],
    }),
  ).toEqual([
    { part: "name" },
    { part: "description" },
    { part: "reference", number: 1 },
    { part: "reference", number: 2 },
  ])
})

test("permits normal links, relative reference paths and markup", () => {
  expect(
    skillExportFindings({
      ...draft,
      instructions: "Открой references/rules.md и [документацию](https://example.invalid/~docs/reference.html).",
      files: [
        { path: "references/rules.md", text: "Пример: &lt;node&gt; и <node>ok</node>\n\nhttps://example.invalid\n" },
      ],
    }),
  ).toEqual([])
})
