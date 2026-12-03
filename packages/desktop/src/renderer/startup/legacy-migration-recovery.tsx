import { useLanguage } from "@opencode/app/desktop"
import { Button } from "@opencode/ui/button"
import { Schema } from "effect"
import { createSignal, For, Show } from "solid-js"
import { DesktopLegacyMigrationFailure } from "../../shared/ipc-rpc/app"
import type { ElectronAPI } from "../api-types"

const guideUrl =
  "https://github.com/gooddaytoday/loginom-ai-agent/blob/da5de1302b7089c016ea503ba07b99a5d6cc4be0/docs/release/upgrade-from-0.4.md"

export const isLegacyMigrationFailure = Schema.is(DesktopLegacyMigrationFailure)

export function LegacyMigrationRecovery(props: {
  failure: typeof DesktopLegacyMigrationFailure.Type
  api: Pick<ElectronAPI, "exportDebugLogs" | "openBrowser" | "openPath" | "runDesktopMenuAction">
}) {
  const { locale, t } = useLanguage()
  const guide = () => `${guideUrl}#${locale() === "ru" ? "если-нужно-вернуться-на-04x" : "how-to-return-to-version-04x"}`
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
        <h1 class="text-lg font-medium text-text-strong">
          {t(
            props.failure.state === "unreadable"
              ? "desktop.migrationFailure.unreadable"
              : "desktop.migrationFailure.title",
          )}
        </h1>
        <Show when={props.failure.state === "preserved"}>
          <p>{t("desktop.migrationFailure.preserved")}</p>
        </Show>
        <Show
          when={props.failure.state === "uncertain"}
          fallback={
            <p>
              {t(
                props.failure.state === "unreadable"
                  ? "desktop.migrationFailure.database"
                  : "desktop.migrationFailure.source",
              )}
              <code class="mt-1 block [overflow-wrap:anywhere] select-text">{props.failure.source}</code>
            </p>
          }
        >
          <p>{t("desktop.migrationFailure.uncertain")}</p>
          <p>
            {t("desktop.migrationFailure.directory")}
            <code class="mt-1 block [overflow-wrap:anywhere] select-text">{props.failure.directory}</code>
          </p>
          <Show when={props.failure.files.length}>
            <ul class="list-disc ps-5 [overflow-wrap:anywhere] select-text">
              <For each={props.failure.files}>
                {(file) => (
                  <li>
                    <code>{file}</code>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Show>
        <p>
          {t(
            props.failure.state === "preserved"
              ? "desktop.migrationFailure.instructions"
              : "desktop.migrationFailure.preserveProfile",
          )}
        </p>
        <Show when={props.failure.state !== "unreadable"}>
          <a
            href={guide()}
            class="w-fit underline"
            onClick={(event) => {
              event.preventDefault()
              void props.api.openBrowser(guide()).then(
                (opened) => {
                  if (!opened) setFeedback(t("desktop.migrationFailure.guideFailed"))
                },
                () => setFeedback(t("desktop.migrationFailure.guideFailed")),
              )
            }}
          >
            {t("desktop.migrationFailure.guide")}
          </a>
        </Show>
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
