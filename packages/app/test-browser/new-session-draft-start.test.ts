import { expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createDraftStart } from "../src/new-session/draft-start"

const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

function draft() {
  const [value, setValue] = createSignal("")
  const [attached, setAttached] = createSignal<ReturnType<Parameters<typeof createDraftStart>[0]["attachments"]>>([])
  const [uploads, setUploads] = createSignal<ReturnType<Parameters<typeof createDraftStart>[0]["uploads"]>>([])
  const sent: string[] = []

  const model: Parameters<typeof createDraftStart>[0] = {
    value,
    attachments: attached,
    uploads,
    addAttachments: () => void setUploads([{ id: "u", scope: {}, filename: "sales.csv", mime: "text/csv", size: 1, loaded: 0 }]),
    submit: () => void sent.push(value()),
  }

  return createRoot((dispose) => ({
    start: createDraftStart(model, (text) => setValue(text)),
    setAttached,
    setUploads,
    sent,
    dispose,
  }))
}

test("sends when the file is attached just after its upload leaves the list", async () => {
  const view = draft()
  view.start("Посчитай", "test", new File(["a"], "sales.csv"))
  await tick()
  view.setUploads([])
  view.setAttached([{ type: "path", id: "a", filename: "sales.csv", mime: "text/csv", path: "/tmp/sales.csv" }])
  await tick()

  expect(view.sent).toEqual(["Посчитай"])
  view.dispose()
})

test("a failed upload sends nothing, even if the same file is attached later", async () => {
  const view = draft()
  view.start("Посчитай", "test", new File(["a"], "sales.csv"))
  await tick()
  view.setUploads([])
  await tick()
  view.setAttached([{ type: "path", id: "a", filename: "sales.csv", mime: "text/csv", path: "/tmp/sales.csv" }])
  await tick()

  expect(view.sent).toEqual([])
  view.dispose()
})

const pending = { text: "Посчитай", file: "sales.csv", uploaded: false }
