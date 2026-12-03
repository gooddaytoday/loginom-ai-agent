import { expect, test } from "bun:test"
import { Schema } from "effect"
import definition from "./index"
import { createSidebarPins, projectPin, sessionPin, SidebarPins } from "./sidebar-pins"

const encoded = Schema.fromJsonString(SidebarPins)
const encode = Schema.encodeSync(encoded)
const decode = Schema.decodeSync(encoded)

test("restores pins from storage, matches Windows directories, and forgets deleted sessions", () => {
  const storage = definition.stores?.["loginom.sidebar.pins"]
  expect(storage).toBeDefined()
  let saved = encode(storage?.initial ?? { ids: [] })
  const open = () =>
    createSidebarPins({
      get value() {
        return decode(saved)
      },
      update(mutate) {
        const current = { ids: [...decode(saved).ids] }
        mutate(current)
        saved = encode(current)
      },
    })
  const chat = sessionPin("chat")
  const project = projectPin("C:\\Documents\\Loginom AI Agent\\Проекты\\Отчёты")
  const original = open()
  original.toggle(chat)
  original.toggle(project)

  const reopened = open()
  expect(reopened.has(chat)).toBe(true)
  expect(reopened.has(projectPin("c:/documents/loginom ai agent/проекты/отчёты"))).toBe(true)
  reopened.remove([chat])
  expect(open().has(chat)).toBe(false)
  expect(open().has(project)).toBe(true)
})
