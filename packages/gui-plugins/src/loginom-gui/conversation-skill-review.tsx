import type { ConversationSkillDraft } from "@loginom-ai-agent/loginom-agent/conversation-skill"
import { usePlugin } from "@opencode/plugin/gui"
import { createMemo, For, Show } from "solid-js"
import { sensitiveDetails, type SkillDetail } from "./conversation-skill-details"
import type definition from "./index"

export function ConversationSkillReview(props: {
  draft: ConversationSkillDraft
  remove: (detail: SkillDetail) => void
  disabled: boolean
}) {
  const { t, ui } = usePlugin<typeof definition>()
  const details = createMemo(() => sensitiveDetails(props.draft))

  return (
    <Show when={details().length}>
      <section class="flex flex-col gap-2 rounded-lg border border-v2-border-border-muted p-3 text-13-regular">
        <h3 class="font-semibold">{t("conversationSkill.sensitive")}</h3>
        <ul class="flex flex-col gap-1">
          <For each={details()}>
            {(detail) => (
              <li class="flex items-center justify-between gap-2">
                <code class="min-w-0 wrap-anywhere">{detail.text}</code>
                <ui.Button type="button" disabled={props.disabled} onClick={() => props.remove(detail)}>
                  {t("conversationSkill.remove")}
                </ui.Button>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  )
}
