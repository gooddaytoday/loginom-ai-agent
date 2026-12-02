import { usePlugin } from "@opencode/plugin/gui"
import { builtinContext } from "@opencode/plugin/gui/builtin"
import type definition from "./index"

export default function CreateOwnPage() {
  const ctx = usePlugin<typeof definition>()
  const { t, ui } = ctx
  const router = builtinContext(ctx).router

  return (
    <div class="min-h-0 flex-1 overflow-y-auto">
      <section class="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-6 sm:px-8 sm:py-8">
        <div>
          <ui.Button onClick={() => router.openPage("catalog", new URLSearchParams({ tab: "mine" }))}>
            {t("catalog.tab.mine")}
          </ui.Button>
        </div>
        <h1 class="text-20-medium text-text-strong">{t("catalog.create")}</h1>
        <div class="grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            class="rounded-lg border border-border-weak-base p-4 text-start hover:bg-surface-base-hover"
            onClick={() => router.openPage("new-skill")}
          >
            <span class="block text-16-medium">{t("catalog.kind.skill")}</span>
            <span class="mt-2 block text-sm text-text-weak">{t("catalog.own.intro")}</span>
          </button>
          <button
            type="button"
            class="rounded-lg border border-border-weak-base p-4 text-start hover:bg-surface-base-hover"
            onClick={() => router.openPage("own-action")}
          >
            <span class="block text-16-medium">{t("catalog.action.own")}</span>
            <span class="mt-2 block text-sm text-text-weak">{t("catalog.action.choice")}</span>
          </button>
        </div>
      </section>
    </div>
  )
}
