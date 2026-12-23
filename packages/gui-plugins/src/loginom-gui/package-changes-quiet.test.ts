import type { SessionMessageInfo } from "@opencode/client/promise"
import { repeatSkillPrefix } from "@loginom-ai-agent/product"
import { expect, test } from "bun:test"
import { copyLabel, nodeRows, shownCounts } from "./package-changes-data"
import { ranRepeatTurn } from "./conversation-skill-repeat"

const prompt = (skills: string[]): SessionMessageInfo => ({
  id: "msg_prompt",
  type: "user",
  time: { created: 1 },
  text: "Повторить",
  skills: skills.map((id) => ({ id, name: id })),
})

test("only a turn that ran a repeat record counts as a repeat", () => {
  expect(ranRepeatTurn("msg_prompt", [prompt([repeatSkillPrefix + "sales"])], [])).toBe(true)
  expect(ranRepeatTurn("msg_prompt", [prompt(["package-review"])], [])).toBe(false)
  expect(ranRepeatTurn("msg_other", [prompt([repeatSkillPrefix + "sales"])], [])).toBe(false)
})

test("a card counts only what happened", () => {
  expect(shownCounts({ added: 0, changed: 2, removed: 0 })).toEqual([{ kind: "changed", number: 2 }])
})

test("a card names the copy by its file, not by its place on the server", () => {
  expect(copyLabel("/analyst/Sales — agent edit 17.lgp")).toBe("Sales — agent edit 17")
})

test("a renamed import is remembered by its file name, not by the upload hash", () => {
  const rows = nodeRows(
    {
      v: 1,
      sessionID: "session",
      turnID: "turn",
      packageName: "Sales.lgp",
      copyPath: "/analyst/Copy.lgp",
      originalPath: "/analyst/Sales.lgp",
      revision: "ab".repeat(32),
      edits: [
        {
          kind: "node_renamed",
          guid: "11111111-1111-4111-8111-111111111111",
          from: "1831b4c8e3452f343355299cb54bd1cb9b71c391203d34846e316e4ac7bd6495-0-Sales.csv",
          to: "Sales",
        },
      ],
    },
    (key) => key,
  )

  expect(rows[0]?.reasons).toEqual([{ kind: "renamed", from: "Sales.csv" }])
})
