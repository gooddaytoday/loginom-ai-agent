import { expect, test } from "bun:test"
import { draftStartStep, draftStartText } from "./draft-start"

const pending = { text: "Посчитай", file: "sales.csv", uploaded: false }

test("a start with a file waits for the upload and sends once the file is attached", () => {
  expect(draftStartStep(pending, { value: "Посчитай", attached: [], uploading: false })).toBe("wait")
  expect(draftStartStep(pending, { value: "Посчитай", attached: [], uploading: true })).toBe("uploading")
  expect(draftStartStep(pending, { value: "Посчитай", attached: ["sales.csv"], uploading: false })).toBe("send")
})

test("nothing is sent after the upload fails or the user edits the text", () => {
  expect(draftStartStep({ ...pending, uploaded: true }, { value: "Посчитай", attached: [], uploading: false })).toBe(
    "lost",
  )
  expect(draftStartStep(pending, { value: "Посчитай!", attached: ["sales.csv"], uploading: false })).toBe("drop")
})

test("a start without a file sends at once", () => {
  expect(draftStartStep({ text: "Найди ошибки", uploaded: false }, { value: "Найди ошибки", attached: [], uploading: false }))
    .toBe("send")
})

test("the task goes before what the user already typed", () => {
  expect(draftStartText("Найди ошибки", "  ")).toBe("Найди ошибки")
  expect(draftStartText("Найди ошибки", "по магазинам")).toBe("Найди ошибки\n\nпо магазинам")
  expect(draftStartText("Найди ошибки", "Найди ошибки")).toBe("Найди ошибки")
})
