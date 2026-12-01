import { Schema } from "effect"
import type { Persisted } from "@opencode/plugin/gui"
import { sameDirectory } from "@opencode/util/path"

export const SidebarPins = Schema.Struct({ ids: Schema.Array(Schema.String) })

export const projectPin = (directory: string) => `project:${directory}`
export const sessionPin = (id: string) => `session:${id}`

export function samePin(left: string, right: string) {
  if (left.startsWith("project:") && right.startsWith("project:"))
    return sameDirectory(left.slice("project:".length), right.slice("project:".length))

  return left === right
}

export function createSidebarPins(store: Pick<Persisted<typeof SidebarPins.Type>, "value" | "update">) {
  return {
    has: (id: string) => store.value?.ids.some((value) => samePin(value, id)) ?? false,
    toggle(id: string) {
      store.update((draft) => {
        const next = draft.ids.filter((value) => !samePin(value, id))

        draft.ids = next.length === draft.ids.length ? [...next, id] : next
        return undefined
      })
    },
    remove(ids: readonly string[]) {
      if (store.value && !ids.some((id) => store.value?.ids.some((value) => samePin(value, id)))) return

      store.update((draft) => {
        draft.ids = draft.ids.filter((value) => !ids.some((id) => samePin(value, id)))
        return undefined
      })
    },
  }
}
