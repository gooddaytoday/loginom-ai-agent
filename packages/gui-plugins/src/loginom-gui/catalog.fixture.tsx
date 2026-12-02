import type { OwnAction, OwnActionChange } from "@loginom-ai-agent/loginom-agent/own-actions"
import { Slot, type Plugin } from "@opencode/plugin/gui"
import type { Entry } from "@opencode/plugin/gui/host"
import { createSignal, Show } from "solid-js"
import { CatalogDetail } from "./catalog-page"
import definition from "./index"
import OwnActionPage from "./own-action-page"

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  ctx.add(Slot, {
    at: "window.bottom",
    render() {
      const [used, setUsed] = createSignal(false)

      return (
        <>
          <button
            type="button"
            onClick={() =>
              ctx.dialogs.open((dialog) => (
                <CatalogDetail
                  tier="community"
                  kind="skill"
                  author="Community author"
                  copy={{
                    title: "Community skill",
                    description: "Prepares a summary",
                    can: "Suggest an outline",
                    cannot: "Grant permissions",
                    compatibility: "Loginom AI Agent",
                  }}
                  close={dialog.close}
                  use={() => {
                    setUsed(true)
                    dialog.close()
                  }}
                />
              ))
            }
          >
            Open skill details
          </button>
          <output>{used() ? "Conversation started" : "No conversation"}</output>
        </>
      )
    },
  })
}

export const communitySkillPlugin: Entry = {
  ...definition,
  id: "community-skill-test",
  windowEntry: () => Promise.resolve({ default: setup }),
}

const setupOwnAction: Plugin.Setup<typeof definition> = (ctx) => {
  ctx.add(Slot, {
    at: "window.bottom",
    render() {
      const [action, setAction] = createSignal<OwnAction>()

      const save = async (change: OwnActionChange) => {
        if (change.type !== "create") return false
        setAction(change.action)

        return true
      }

      return (
        <Show
          when={action()}
          keyed
          fallback={<OwnActionPage close={() => {}} run={() => {}} save={save} />}
        >
          {(entry) => <OwnActionPage id={entry.id} action={entry} close={() => {}} run={() => {}} save={save} />}
        </Show>
      )
    },
  })
}

export const ownActionPlugin: Entry = {
  ...definition,
  id: "own-action-test",
  windowEntry: () => Promise.resolve({ default: setupOwnAction }),
}
