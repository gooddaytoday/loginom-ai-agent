import type { SessionMessageInfo } from "@opencode/client/promise"
import { repeatSkillPrefix } from "@loginom-ai-agent/product"
import { expect, test } from "bun:test"
import { copyLabel, nodeRows, shownCounts } from "./package-changes-data"
import { repeatsCopy } from "./conversation-skill-repeat"

const prompt = (skills: string[]): SessionMessageInfo => ({
  id: "msg_prompt",
  type: "user",
  time: { created: 1 },
  text: "Повторить",
  skills: skills.map((id) => ({ id, name: id })),
})

test("only a turn that ran a repeat record counts as a repeat", () => {
  const review = { originalPath: "/analyst/Sales.lgp", copyPath: "/analyst/Copy.lgp" }

  expect(repeatsCopy("msg_prompt", [prompt([repeatSkillPrefix + "sales"])], [], review)).toBe(true)
  expect(repeatsCopy("msg_prompt", [prompt(["package-review"])], [], review)).toBe(false)
  expect(repeatsCopy("msg_other", [prompt([repeatSkillPrefix + "sales"])], [], review)).toBe(false)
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

const user = (id: string, skills: string[] = []): SessionMessageInfo => ({
  id,
  type: "user",
  time: { created: 1 },
  text: "Дальше",
  skills: skills.map((skill) => ({ id: skill, name: skill })),
})

const compared = (id: string, originalPath: string, copyPath: string) =>
  ({
    id,
    type: "assistant",
    agent: "build",
    model: { id: "fixture", providerID: "test" },
    time: { created: 1, completed: 2 },
    content: [
      {
        type: "tool",
        id: id + "-save",
        name: "loginom_dock_action_run",
        time: { created: 1, ran: 1, completed: 2 },
        state: {
          status: "completed",
          input: {},
          content: [{ type: "text", text: "Done" }],
          metadata: {
            loginomPackageChanges: {
              v: 1,
              sessionID: "session",
              turnID: id,
              packageName: "Sales.lgp",
              originalPath,
              copyPath,
              revision: "ab".repeat(32),
              edits: [],
            },
          },
        },
      },
    ],
  }) satisfies SessionMessageInfo

test("a repeat's copy stays one quiet line in later turns, until a check or an improvement", () => {
  const repeat = [user("u1", [repeatSkillPrefix + "sales"]), compared("a1", "/analyst/Sales.lgp", "/analyst/Sales 2.lgp")]
  const followUp = compared("a2", "/analyst/Sales 2.lgp", "/analyst/Sales 3.lgp")
  const conversation = [...repeat, user("u2"), followUp]

  expect(repeatsCopy("u2", conversation, [followUp], followUp.content[0]!.state.metadata.loginomPackageChanges)).toBe(true)

  const other = compared("a2", "/analyst/Stock.lgp", "/analyst/Stock 2.lgp")
  expect(repeatsCopy("u2", [...repeat, user("u2"), other], [other], other.content[0]!.state.metadata.loginomPackageChanges)).toBe(false)

  const fixed = [...repeat, user("u2", ["package-review"]), user("u3", ["workflow-refactor"]), followUp]
  expect(repeatsCopy("u3", fixed, [followUp], followUp.content[0]!.state.metadata.loginomPackageChanges)).toBe(false)
})
