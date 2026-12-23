import type { SessionMessageInfo } from "@opencode/client/promise"
import { repeatSkillPrefix } from "@loginom-ai-agent/product"
import { expect, test } from "bun:test"
import { copyLabel, shownCounts } from "./package-changes-data"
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
