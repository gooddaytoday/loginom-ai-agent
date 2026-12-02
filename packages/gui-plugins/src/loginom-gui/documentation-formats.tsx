import { Format } from "@loginom-ai-agent/loginom-host/runner-rpc"
import { usePlugin } from "@opencode/plugin/gui"
import { For } from "solid-js"
import type definition from "./index"

export function DocumentationFormats(props: { selected: readonly Format[]; change(formats: Format[]): void }) {
  const { t } = usePlugin<typeof definition>()

  return (
    <fieldset class="flex flex-wrap gap-4">
      <legend class="mb-2 font-semibold">{t("docs.format")}</legend>
      <For each={Format.literals}>
        {(format) => (
          <label class="flex items-center gap-2">
            <input
              type="checkbox"
              checked={props.selected.includes(format)}
              onChange={(event) =>
                props.change(
                  event.currentTarget.checked
                    ? [...props.selected, format]
                    : props.selected.filter((item) => item !== format),
                )
              }
            />
            {t(`docs.${format}`)}
          </label>
        )}
      </For>
    </fieldset>
  )
}
