import { Show } from "solid-js"
import { Button } from "@opencode/ui/button"
import { Keybind } from "@opencode/ui/keybind"
import { Tooltip } from "@opencode/ui/tooltip"
import { useLanguage } from "@/runtime/i18n/language"
import type { ComposerModel } from "./model"

function PlanIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true" class="shrink-0">
      <path d="M3 4.5l1.4 1.4L7 3.3M3 11.5l1.4 1.4L7 10.3M10 5h5M10 12h5" />
    </svg>
  )
}

/** What the task will turn into, in a line under the field. */
export function PlanNote(props: { on: boolean }) {
  const language = useLanguage()

  return (
    <p data-slot="composer-plan-note" class="text-13-regular text-v2-text-text-muted">
      {language.t(props.on ? "composer.loginom.plan.on" : "composer.loginom.plan.off")}
    </p>
  )
}

/** The product's «plan first» switch, beside «+» in every conversation. */
export function PlanFirstButton(props: {
  planning: NonNullable<ComposerModel["planning"]>
  loading: boolean
  keybind: string[]
}) {
  const language = useLanguage()

  return (
    <Tooltip
      placement="top"
      value={
        <span class="flex items-center gap-2">
          {props.planning.blocked ?? language.t("composer.loginom.plan.hint")}
          <Show when={!props.planning.blocked && props.keybind.length}>
            <Keybind keys={props.keybind} variant="neutral" />
          </Show>
        </span>
      }
    >
      <Button
        data-action="composer-plan"
        variant="ghost"
        class="ms-1 h-[34px] rounded-full border border-v2-border-border-base pe-[13px] font-[600] aria-disabled:cursor-default aria-disabled:opacity-60 aria-pressed:border-v2-text-text-accent aria-pressed:bg-v2-state-bg-danger aria-pressed:text-v2-text-text-accent pointer-coarse:h-9"
        aria-pressed={props.planning.on}
        // Still focusable while it waits, so the reason can be read.
        aria-disabled={props.loading || !!props.planning.blocked}
        aria-description={props.planning.blocked}
        // A press leaves the caret, and a phone's keyboard, where they are.
        onMouseDown={(event: MouseEvent) => event.preventDefault()}
        onClick={() => !props.loading && !props.planning.blocked && props.planning.toggle()}
      >
        <PlanIcon />
        <span class="whitespace-nowrap">{language.t("composer.loginom.plan")}</span>
      </Button>
    </Tooltip>
  )
}
