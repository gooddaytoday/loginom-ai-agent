import type { SessionMessageAssistant } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { createMemo, Show } from "solid-js"
import { planCommands, planOf } from "@/composer/planning"
import { useLanguage } from "@/runtime/i18n/language"
import { useCommand } from "@/shell/commands/command"
import "./plan-answer.css"

/**
 * What stands under an answer of the planning agent. An answer in the form of a plan becomes a card, whose frame
 * `plan-answer.css` draws around the answer's own text; the answer the conversation waits on also gets its buttons.
 */
export function PlanAnswer(props: { answer: SessionMessageAssistant; waiting: boolean }) {
  const command = useCommand()
  const language = useLanguage()
  const plan = createMemo(() => planOf(props.answer))
  const title = () => {
    const current = props.waiting ? plan() : undefined

    return current && language.t("session.plan.title", { title: current.title })
  }

  const enabled = (id: string) => command.options.some((option) => option.id === id && !option.disabled)

  return (
    <div
      data-component="plan-answer"
      data-card={plan() ? "" : undefined}
      role={title() ? "group" : undefined}
      aria-label={title()}
    >
      <Show when={props.waiting}>
        <Button
          data-action="plan-build"
          variant="contrast"
          size="large"
          disabled={!enabled(planCommands.build)}
          onClick={() => command.trigger(planCommands.build)}
        >
          {language.t("composer.loginom.plan.build")}
        </Button>
        <Show when={plan()}>
          <Button size="large" disabled={!enabled(planCommands.revise)} onClick={() => command.trigger(planCommands.revise)}>
            {language.t("composer.loginom.plan.correct")}
          </Button>
        </Show>
      </Show>
    </div>
  )
}
