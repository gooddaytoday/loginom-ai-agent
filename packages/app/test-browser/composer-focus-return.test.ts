import { expect, mock, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"

mock.module("@opencode/ui/context/dialog", () => ({ useDialog: () => ({ active: undefined }) }))

const { bindSessionComposerFocus, useComposerFocus } = await import("@/session/composer/focus")

const frames = async () => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => requestAnimationFrame(resolve))
}

function field() {
  const element = document.body.appendChild(document.createElement("div"))
  element.tabIndex = 0

  return element
}

// A permission request or a question form takes the field off the screen, and a new field mounts once it is answered.
test.each([
  { name: "comes back to the field after a request", returns: true },
  { name: "is left alone where the product does not ask for it", returns: false },
])("composer focus $name", async (row) => {
  const first = field()

  const page = createRoot((dispose) => {
    const [editable, setEditable] = createSignal(true)
    const [element, setElement] = createSignal<HTMLElement>(first)

    bindSessionComposerFocus(useComposerFocus("ses_focus"), {
      sessionID: "ses_focus",
      element,
      editable,
      ready: () => true,
      cursor: () => 0,
      returns: () => row.returns,
    })

    return { setEditable, setElement, dispose }
  })

  await frames()
  expect(document.activeElement === first).toBe(true)

  page.setEditable(false)
  first.remove()
  const second = field()
  page.setElement(second)
  page.setEditable(true)
  await frames()

  expect(document.activeElement === second).toBe(row.returns)
  page.dispose()
  second.remove()
})
