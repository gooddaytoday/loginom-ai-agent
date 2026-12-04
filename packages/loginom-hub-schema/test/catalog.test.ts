import { expect, test } from "bun:test"
import { readItem, type Item } from "../src/catalog"
import { sha256, treeDigest } from "../src/digest"

const files = [
  ["SKILL.md", sha256("Read the column totals."), 23],
  ["rules/reference.txt", sha256("Use the existing field names."), 29],
] as const
const item = {
  id: "column-totals",
  version: "1.2.3-beta.1+reports",
  kind: "skill",
  title: "Check column totals",
  summary: "Check the totals in the report.",
  description: "Compare the report totals with the source table.",
  publisher: "Report team",
  needs: { internet: false, loginom: false },
  requires: { agent: ">=0.5.0" },
  files,
  tree: treeDigest(files),
} satisfies Item

test("a skill can use a prerelease SemVer and a nested text inventory", () => {
  expect(readItem("community", item)).toEqual(item)
})

test("catalog metadata cannot claim a higher trust level on its own", () => {
  expect(() => readItem("community", { ...item, tier: "verified" })).toThrow()
  expect(() => readItem("community", { ...item, publisher: "Loginom contributors" })).toThrow()
  expect(() => readItem("verified", item)).toThrow()
})

test("the declared inventory rejects path traversal, case collisions, and executable files", () => {
  const withFile = (name: string) => ({ ...item, files: [...files, [name, sha256("example"), 7]] })
  expect(() => readItem("community", withFile("../elsewhere.txt"))).toThrow()
  expect(() => readItem("community", withFile("RULES/Reference.TXT"))).toThrow()
  expect(() => readItem("community", withFile("execute.sh"))).toThrow()
})
