import { expect, test } from "bun:test"
import { Effect } from "effect"
import { checkNodeDraftDelivery } from "../src/node-draft-delivery"

const note = {
  type: "note",
  origin: "loginom-gui",
  label: "Маржа.lgp",
  icon: "cube",
  subject: 'the saved package on the Loginom server {"name":"Маржа.lgp","path":"/user/Маржа.lgp"}',
  comment: "",
}

const deliver = async (comments: unknown[]) => {
  let reads = 0
  const snapshot = () =>
    Effect.sync(() => {
      reads++
      return { open: false, path: null, staleForSeconds: null }
    })

  return { refusal: await Effect.runPromise(checkNodeDraftDelivery("ses_1", { comments }, snapshot)), reads }
}

test("a selected package goes through without a package open in the conversation", async () => {
  expect(await deliver([note])).toEqual({ refusal: undefined, reads: 0 })
})

test("the same note with data that names no node of the conversation is refused", async () => {
  expect(await deliver([{ ...note, data: "/user/Маржа.lgp" }])).toEqual({
    refusal: "loginom.package-changed",
    reads: 0,
  })
})
