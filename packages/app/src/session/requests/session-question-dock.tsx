import { createMemo, Show } from "solid-js"
import { Option, Schema } from "effect"
import type { FormInfo } from "@opencode/client/promise"
import { QuestionRenderer } from "@opencode/plugin/gui/builtin"
import { useServerSDK } from "@/runtime/server/client"
import { useLanguage } from "@/runtime/i18n/language"
import { useOptionalPluginHost } from "@/runtime/plugin/host"
import { Contribution } from "@/runtime/plugin/render"
import { useSettings } from "@/settings/model"
import { createQuestionDock } from "./question-controller"
import { SessionQuestionDockClassic } from "./session-question-dock-classic"
import { SessionQuestionDockExperimental } from "./session-question-dock-experimental"

type Props = { request: FormInfo; onSubmit: () => void; keepOnEscape?: boolean }

const decodeTranslations = Schema.decodeUnknownOption(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      title: Schema.String,
      message: Schema.String,
      fields: Schema.Record(
        Schema.String,
        Schema.Struct({
          title: Schema.optional(Schema.String),
          options: Schema.optional(Schema.Record(Schema.String, Schema.String)),
        }),
      ),
    }),
  ),
)

export function SessionQuestionDock(props: Props) {
  const language = useLanguage()
  const request = createMemo(() => {
    const form = props.request
    const translations = Option.getOrUndefined(decodeTranslations(form.metadata?.translations))
    const copy = translations?.[language.locale()]
    if (!copy) return form

    const localize = (field: FormInfo["fields"][number]) => {
      if (!Object.hasOwn(copy.fields, field.key)) return field
      const fieldCopy = copy.fields[field.key]
      if (!fieldCopy) return field
      const title = fieldCopy.title ?? field.title
      const options = fieldCopy.options
      if (field.type !== "string" || !options) return { ...field, title }

      return {
        ...field,
        title,
        options: field.options?.map((option) => ({
          ...option,
          label: Object.hasOwn(options, option.value) ? (options[option.value] ?? option.label) : option.label,
        })),
      }
    }
    const [head, ...rest] = form.fields
    return {
      ...form,
      title: copy.title,
      metadata: { ...form.metadata, message: copy.message },
      fields: [localize(head), ...rest.map(localize)],
    } satisfies FormInfo
  })
  const settings = useSettings()
  const host = useOptionalPluginHost()
  const renderer = createMemo(() => host?.items(QuestionRenderer).find(({ value }) => value.matches(props.request)))

  const fallback = () => (
    <Show when={settings.general.newQuestionUI()} fallback={<SessionQuestionDockClassic {...props} request={request()} />}>
      <SessionQuestionDockExperimental {...props} request={request()} />
    </Show>
  )

  return (
    <Show when={renderer()} keyed fallback={fallback()}>
      {(entry) => (
        <Contribution plugin={entry.plugin} fallback={fallback}>
          {() => <PluginQuestionDock {...props} request={request()} renderer={entry.value} />}
        </Contribution>
      )}
    </Show>
  )
}

function PluginQuestionDock(props: Props & { renderer: QuestionRenderer }) {
  const form = createQuestionDock({
    sdk: useServerSDK(),
    language: useLanguage(),
    request: () => props.request,
    onSubmit: props.onSubmit,
  })

  return props.renderer.render({
    get request() {
      return props.request
    },
    get busy() {
      return form.busy()
    },
    get draft() {
      return form.draft(0).customText
    },
    setDraft: form.input,
    reply: form.reply,
  })
}
