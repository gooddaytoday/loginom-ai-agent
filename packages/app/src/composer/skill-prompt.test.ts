import { expect, test } from "bun:test"
import { waitsItsTurn, withSkillPrompt } from "./skill-prompt"

const skill = { id: "package-review", name: "package-review" }

test("a one-click request keeps what the person typed and names its skill", () => {
  const typed = [{ type: "text" as const, content: "по июню", start: 0, end: 7 }]
  const prompt = withSkillPrompt(typed, [skill], "Проверь пакет.")

  expect(prompt.map((part) => ("content" in part ? part.content : "")).join("")).toContain("по июню")
  expect(prompt.map((part) => ("content" in part ? part.content : "")).join("")).toContain("@package-review Проверь пакет.")
  expect(prompt.filter((part) => part.type === "skill")).toHaveLength(1)
})

test("a running turn is never steered by a one-click request", () => {
  expect(waitsItsTurn(true, "steer")).toEqual({ alternate: true })
  expect(waitsItsTurn(true, undefined)).toEqual({ alternate: true })
  expect(waitsItsTurn(true, "queue")).toEqual({ alternate: false })
  expect(waitsItsTurn(false, "steer")).toEqual({ alternate: false })
})
