import { usePlugin } from "@opencode/plugin/gui"
import { For } from "solid-js"
import type { PackageAction } from "./contract"
import type definition from "./index"

export default function OwnPackageActions(props: {
  actions: readonly PackageAction[]
  run: (action: PackageAction) => void
  catalog: () => void
}) {
  const { t, ui, dialogs } = usePlugin<typeof definition>()

  return (
    <ui.Button
      variant="ghost-muted"
      size="small"
      onClick={() =>
        dialogs.open((dialog) => (
          <ui.Dialog
            title={t("packages.actions")}
            footer={
              <ui.Button
                onClick={() => {
                  dialog.close()
                  props.catalog()
                }}
              >
                {t("packages.moreActions")}
              </ui.Button>
            }
          >
            <section class="flex flex-col gap-2">
              <h3 class="text-16-medium">{t("catalog.tab.mine")}</h3>
              <For each={props.actions}>
                {(action) => (
                  <button
                    type="button"
                    class="rounded-lg border border-border-weak-base p-3 text-start break-words hover:bg-surface-base-hover"
                    onClick={() => {
                      dialog.close()
                      props.run(action)
                    }}
                  >
                    <span class="block text-13-medium">{action.title}</span>
                    <span class="text-12-regular text-text-weak">{action.description}</span>
                  </button>
                )}
              </For>
            </section>
          </ui.Dialog>
        ))
      }
    >
      {t("composerMore")}
    </ui.Button>
  )
}
