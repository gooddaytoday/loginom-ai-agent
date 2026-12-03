import { useLanguage } from "@opencode/app/desktop"
import { Button } from "@opencode/ui/button"
import { Schema } from "effect"
import { createSignal, Show } from "solid-js"
import { DesktopLegacyMigrationFailure } from "../../shared/ipc-rpc/app"
import type { ElectronAPI } from "../api-types"

const guide =
  "https://github.com/gooddaytoday/loginom-ai-agent/blob/f7532b248a5afc9ed70c01095ed3f6d78a536540/docs/release/upgrade-from-0.4.md#если-нужно-вернуться-на-04x"

export const isLegacyMigrationFailure = Schema.is(DesktopLegacyMigrationFailure)

export function LegacyMigrationRecovery(props: {
  failure: typeof DesktopLegacyMigrationFailure.Type
  api: Pick<ElectronAPI, "exportDebugLogs" | "openBrowser" | "openPath" | "runDesktopMenuAction">
}) {
  const { t } = useLanguage()
  const [exporting, setExporting] = createSignal(false)
  const [feedback, setFeedback] = createSignal("")

  async function exportDiagnostics() {
    setExporting(true)
    setFeedback("")

    try {
      const path = await props.api.exportDebugLogs()

      if (path) setFeedback(t("desktop.migrationFailure.exported", { path }))
    } catch {
      setFeedback(t("desktop.migrationFailure.exportFailed"))
    } finally {
      setExporting(false)
    }
  }

  return (
    <main class="flex h-dvh overflow-y-auto p-4 sm:p-8">
      <div class="m-auto flex w-full max-w-xl flex-col gap-4 text-sm text-text-base">
        <h1 class="text-lg font-medium text-text-strong">{t("desktop.migrationFailure.title")}</h1>
        <p>{t("desktop.migrationFailure.preserved")}</p>
        <p>
          {t("desktop.migrationFailure.source")}
          <code class="mt-1 block [overflow-wrap:anywhere] select-text">{props.failure.source}</code>
        </p>
        <p>{t("desktop.migrationFailure.instructions")}</p>
        <a
          href={guide}
          class="w-fit underline"
          onClick={(event) => {
            event.preventDefault()
            void props.api.openBrowser(guide).then(
              (opened) => {
                if (!opened) setFeedback(t("desktop.migrationFailure.guideFailed"))
              },
              () => setFeedback(t("desktop.migrationFailure.guideFailed")),
            )
          }}
        >
          {t("desktop.migrationFailure.guide")}
        </a>
        <div class="flex flex-wrap gap-2">
          <Button size="large" variant="submit" disabled={exporting()} onClick={exportDiagnostics}>
            {t("desktop.migrationFailure.export")}
          </Button>
          <Button
            size="large"
            variant="outline"
            onClick={() => {
              void props.api
                .openPath(props.failure.directory)
                .catch(() => setFeedback(t("desktop.migrationFailure.openFailed")))
            }}
          >
            {t("desktop.migrationFailure.open")}
          </Button>
          <Button size="large" variant="ghost" onClick={() => void props.api.runDesktopMenuAction("window.close")}>
            {t("desktop.migrationFailure.close")}
          </Button>
        </div>
        <Show when={feedback()}>
          <p role="status" class="[overflow-wrap:anywhere] select-text">
            {feedback()}
          </p>
        </Show>
      </div>
    </main>
  )
}
