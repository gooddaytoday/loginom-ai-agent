import { expect, test } from "bun:test"
import { OpenCode, type SessionPromptInput } from "@opencode/client/promise"
import { sendPackageReview } from "./package-review-start"

test("«Проверить пакет» sends the request at once, with the review skill attached and its own words in the chat", async () => {
  const sent: { path: string; body: Omit<SessionPromptInput, "sessionID"> }[] = []
  const client = OpenCode.make({
    baseUrl: "http://127.0.0.1:4096",
    fetch: Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const body: Omit<SessionPromptInput, "sessionID"> = await request.json()
      sent.push({ path: new URL(request.url).pathname, body })
      return Response.json({
        data: { id: "msg_1", sessionID: "ses_1", time: { created: 0 }, type: "user", payload: { text: body.text }, delivery: "steer" },
      })
    }, { preconnect() {} }),
  })

  await sendPackageReview(client, "ses_1", { prompt: "Проверь пакет по пути «/user/a.lgp».", display: "Проверить пакет «a»" },
    new AbortController().signal)

  expect(sent).toHaveLength(1)
  expect(sent[0]!.path).toBe("/api/session/ses_1/prompt")
  expect(sent[0]!.body.text).toBe("Проверь пакет по пути «/user/a.lgp».")
  // The attached skill keeps the whole task read-only from its first step.
  expect(sent[0]!.body.skills).toEqual([{ id: "package-review" }])
  expect(sent[0]!.body.metadata?.displayText).toBe("Проверить пакет «a»")
})
