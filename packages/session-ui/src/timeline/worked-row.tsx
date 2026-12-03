import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client/promise"
import { Collapsible } from "@opencode/ui/collapsible"
import { useI18n } from "@opencode/ui/context/i18n"
import { Icon } from "@opencode/ui/icon"
import { createMemo, Show, type JSX } from "solid-js"
import { timelinePreset, type TimelineDetail } from "./detail"
import { workedDuration } from "./worked"

export function WorkedRow(props: {
  user: SessionMessageInfo | undefined
  steps: readonly SessionMessageAssistant[]
  instructions?: true
  summarized?: true
  grouped?: boolean
  children?: JSX.Element
  detail?: TimelineDetail
  open: boolean
  onOpenChange(open: boolean): void
}) {
  const i18n = useI18n()

  const detailed = createMemo(() => {
    const preset = props.detail && timelinePreset(props.detail)?.id

    return preset === "detailed" || preset === "everything"
  })

  const label = createMemo(() => {
    const user = props.user?.type === "user" ? props.user : undefined
    const ms = workedDuration(user, props.steps, props.instructions)

    if (ms === undefined) return i18n.t("ui.timeline.activity.workedUnknown")
    const total = Math.round(ms / 1000)
    const numfmt = new Intl.NumberFormat(i18n.locale())

    return i18n.t("ui.timeline.activity.worked", {
      duration:
        total < 60
          ? i18n.t("ui.message.duration.seconds", { count: numfmt.format(total) })
          : i18n.t("ui.message.duration.minutesSeconds", {
              minutes: numfmt.format(Math.floor(total / 60)),
              seconds: numfmt.format(total % 60),
            }),
    })
  })

  const instructions = () => (
    <ul role="list" class="mt-2 list-none">
      <li class="flex items-center gap-1.5">
        <Icon name="post-skill" size="small" />
        <span>{i18n.t("ui.timeline.activity.instructionsUsed")}</span>
      </li>
      {props.children}
    </ul>
  )

  return (
    <div class="w-full text-13-regular leading-text-compact text-v2-text-text-muted">
      <Show
        when={props.instructions && props.grouped && !detailed()}
        fallback={
          <>
            <Show when={!props.summarized}>{label()}</Show>
            <Show when={props.instructions}>{instructions()}</Show>
          </>
        }
      >
        <Collapsible open={props.open} onOpenChange={props.onOpenChange}>
          <Collapsible.Trigger class="flex w-full cursor-pointer! items-center gap-1.5 text-start">
            <Icon name={props.open ? "chevron-down" : "chevron-right"} size="small" />
            <span>
              {props.open ? label() : i18n.t("ui.timeline.activity.instructionsUsedSummary", { worked: label() })}
            </span>
          </Collapsible.Trigger>
          <Collapsible.Content>{instructions()}</Collapsible.Content>
        </Collapsible>
      </Show>
    </div>
  )
}
