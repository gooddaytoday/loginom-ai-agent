import { PermissionConversation } from "@loginom-ai-agent/loginom-host/permission-rpc"
import { isConflictError, isPermissionNotFoundError } from "@opencode/client/promise"
import { usePlugin } from "@opencode/plugin/gui"
import type { PermissionDockInput } from "@opencode/plugin/gui/builtin"
import { Permission } from "@opencode/schema/permission"
import { Button } from "@opencode/ui/button"
import { DockPrompt } from "@opencode/session-ui/dock-prompt"
import { abort } from "@opencode/util/abort"
import { Option, Schema } from "effect"
import { createSignal, For, onCleanup, onMount, Show } from "solid-js"
import type definition from "./index"
import { initialPermission, permissionTransition } from "./machine"
import { conversationScope, isPackageUpload, packageLocation, permissionDescription } from "./permission-model"

const decodeDetails = Schema.decodeUnknownOption(
  Schema.Struct({
    path: Schema.optional(Schema.String),
    upload: Schema.optional(Schema.Struct({ name: Schema.NonEmptyString, folder: Schema.NonEmptyString })),
    operation: Schema.optional(Schema.String),
    conflictPolicy: Schema.optional(Schema.Literals(["fail", "replace"])),
  }),
  { onExcessProperty: "ignore" },
)

const decodeInput = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

const decodeUpload = Schema.decodeUnknownOption(
  Schema.Struct({ file: Schema.NonEmptyString, destination: Schema.NonEmptyString }),
)

const decodeCopy = Schema.decodeUnknownOption(
  Schema.Struct({
    Пакет: Schema.NonEmptyString,
    Папка: Schema.NonEmptyString,
    Копия: Schema.optionalKey(Schema.NonEmptyString),
  }),
)

const decodeExports = Schema.decodeUnknownOption(Schema.NonEmptyArray(Schema.String))

const isString = Schema.is(Schema.String)

const isNotice = Schema.is(Schema.String.check(Schema.isMaxCodePoints(Permission.NoticeMaxLength)))

const isUnsavedGrant = Schema.is(Schema.Struct({ saved: Schema.Literal(false) }))

const isClosedRequest = Schema.is(Schema.Struct({ type: Schema.Literal("request_closed") }))

const isReplyInProgress = Schema.is(Schema.Struct({ type: Schema.Literal("reply_in_progress") }))

const replyTimeoutMs = 15_000

const traces = { once: "traceOnce", reject: "traceDeny", conversation: "traceConversation" } as const

export default function PermissionPrompt(props: PermissionDockInput) {
  const ctx = usePlugin<typeof definition>()
  const request = props.request
  const scope = conversationScope(request)
  const lifetime = new AbortController()
  const lifetimeSignal = AbortSignal.any([ctx.signal, lifetime.signal])

  onCleanup(() => abort(lifetime))

  const [feedbackOpen, setFeedbackOpen] = createSignal(false)
  const [feedback, setFeedback] = createSignal("")
  const [state, setState] = createSignal(initialPermission)
  const pending = () => state().type === "pending"
  const text = () => feedback().trim()
  const feedbackNotice = (message: string) => ctx.t("traceInstead", { message })
  const feedbackTooLong = () => !isNotice(feedbackNotice(text()))

  const details = Option.getOrUndefined(decodeDetails(request.metadata?.loginom))
  const path = details?.path
  const { name, folder } = packageLocation(path)
  const save = scope === "scopeSave" && request.action !== "dashboard_publish"
  const copying = scope === "scopePackageCopy"
  const copy = copying ? Option.getOrUndefined(decodeCopy(request.metadata?.input)) : undefined
  const exports = scope === "scopeExport" ? Option.getOrUndefined(decodeExports(request.metadata?.loginomExports)) : undefined
  const uploadingPackage = isPackageUpload(request)
  const descriptionKey = permissionDescription(request)
  const uploading = descriptionKey === "permissionUploadData"
  const upload = uploading ? Option.getOrUndefined(decodeUpload(request.metadata?.input)) : undefined
  const legacyUpload = uploadingPackage ? details?.upload : undefined
  const showTable = !copy && !uploading && (save || path)

  const savingPackage =
    request.action === "loginom_dock_action_run" &&
    (details?.operation === "package.save_as" || details?.operation === "package.save_checkpoint")

  const conflictPolicy = savingPackage ? details.conflictPolicy : undefined

  const operation =
    conflictPolicy === "replace"
      ? ctx.t("permissionReplace")
      : (props.description ?? ctx.t(descriptionKey ?? "permissionAction"))

  const consequence =
    conflictPolicy === "replace"
      ? ctx.t("permissionSaveWithReplace")
      : conflictPolicy === "fail"
        ? ctx.t("permissionSaveWithoutReplace")
        : savingPackage
          ? ctx.t("permissionSaveAs")
          : operation

  const file = upload?.file ?? legacyUpload?.name
  const label = file ?? name

  const description = uploadingPackage && file
    ? ctx.t("permissionUpload", { name: file })
    : label
      ? `${operation} «${label}»`
      : operation

  const input = uploading || copy ? [] : Option.getOrElse(Option.map(decodeInput(request.metadata?.input), Object.entries), () => [])
  const showsCommand = request.action === "shell" && input.some(([key, value]) => key === "command" && isString(value))
  const resources = uploading || copying || exports || showsCommand ? [] : request.resources.filter((resource) => !save || resource !== "*")
  const decodeFailure = Schema.is(Schema.Struct({ type: Schema.Literal("not_grantable") }))

  function receipt(decision: keyof typeof traces) {
    const scopeNotice = decision === "conversation" && scope ? `. ${ctx.t("traceScope", { scope: ctx.t(scope) })}` : ""
    const notice = ctx.t(traces[decision], { action: description }) + scopeNotice

    return isNotice(notice) ? notice : ctx.t(traces[decision], { action: ctx.t("permissionAction") }) + scopeNotice
  }

  async function answer(decision: keyof typeof traces, message?: string) {
    const next = permissionTransition(state(), "submit")
    const notice = message ? feedbackNotice(message) : receipt(decision)

    if (lifetimeSignal.aborted || next === state() || (message && !isNotice(notice))) return

    setState(next)

    const target = {
      sessionID: request.sessionID,
      requestID: request.id,
      notice,
    }

    const attempt = new AbortController()
    // SSE can replace the dock before the conversation RPC reports a failed grant write.
    const responseLifetime = decision === "conversation" ? ctx.signal : lifetimeSignal
    const signal = AbortSignal.any([responseLifetime, attempt.signal])

    const timer = setTimeout(() => {
      abort(attempt)

      if (!lifetimeSignal.aborted) setState((current) => permissionTransition(current, "failed"))
    }, replyTimeoutMs)

    const clearDeadline = () => clearTimeout(timer)

    signal.addEventListener("abort", clearDeadline, { once: true })
    const options = { signal }

    try {
      if (decision === "conversation") {
        const result = await props.client
          .rpc(PermissionConversation)
          .conversation(
            { ...target, onceNotice: receipt("once") },
            { ...options, location: { directory: props.directory } },
          )

        if (!signal.aborted && isUnsavedGrant(result))
          ctx.toast.show({ variant: "error", title: ctx.t("permissionConversationNotSaved") })
      } else await props.client.permission.reply({ ...target, decision, message }, options)
    } catch (error) {
      if (signal.aborted || lifetimeSignal.aborted) return

      if (isClosedRequest(error)) {
        ctx.toast.show({ variant: "error", title: ctx.t("permissionRequestClosed") })
      } else if (!isPermissionNotFoundError(error)) {
        const event =
          isConflictError(error) || isReplyInProgress(error)
            ? "in_progress"
            : decodeFailure(error)
              ? "not_grantable"
              : "failed"

        setState((current) => permissionTransition(current, event))

        return
      }
    } finally {
      clearDeadline()
      signal.removeEventListener("abort", clearDeadline)
    }

    if (!signal.aborted && !lifetimeSignal.aborted) props.confirm()
  }

  const availableScope = () => (state().locked || exports ? undefined : scope)
  const scopeID = `permission-scope-${request.id}`

  const argumentsView = () => (
    <>
      <Show when={resources.length}>
        <ul class="m-0 list-none p-0 break-all" data-slot="permission-patterns">
          <For each={resources}>
            {(value) => (
              <li>
                <code>{value}</code>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={input.length}>
        <ul class="m-0 list-none p-0 max-h-[16vh] overflow-auto break-all" data-slot="permission-input" data-scrollable>
          <For each={input}>
            {([key, value]) => (
              <li>
                <code class={showsCommand && key === "command" ? "whitespace-pre-wrap" : undefined}>
                  {key}: {isString(value) ? value : JSON.stringify(value)}
                </code>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </>
  )

  return (
    <DockPrompt
      kind="permission"
      header={
        <>
          <strong class="block px-3 py-2 text-sm">{(copying || exports) && request.message ? request.message : ctx.t("permissionTitle", { action: description })}</strong>
          <Show when={exports}>
            {(nodes) => (
              <ul class="mx-3 mb-2 max-h-[20vh] list-disc overflow-auto break-words ps-4 text-sm" data-scrollable>
                <For each={nodes()}>{(label) => <li>{label}</li>}</For>
              </ul>
            )}
          </Show>
          <Show when={copy}>
            {(target) => (
              <dl class="mx-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                <dt class="font-medium">{ctx.t("permissionPackage")}</dt>
                <dd class="break-all">{target().Пакет}</dd>
                <dt class="font-medium">{ctx.t("permissionFolder")}</dt>
                <dd class="break-words">{target().Папка}</dd>
                <Show when={target().Копия}>
                  {(name) => (
                    <>
                      <dt class="font-medium">{ctx.t("permissionCopyName")}</dt>
                      <dd class="min-w-0 break-words">
                        <span>{name()}</span>
                        <small class="block text-text-weak">{ctx.t("permissionCopyNameNumber")}</small>
                      </dd>
                    </>
                  )}
                </Show>
              </dl>
            )}
          </Show>
          <Show when={upload} fallback={
            <Show when={legacyUpload}>
              {(target) => (
                <p class="m-0 px-3 text-sm break-all">{ctx.t("permissionUploadFolder", { folder: target().folder })}</p>
              )}
            </Show>
          }>
            {(target) => (
              <div class="mx-3">
                <table class="w-full table-fixed text-sm">
                  <tbody>
                    <tr>
                      <th scope="row" class="w-28 pe-3 text-start align-top">{ctx.t("permissionUploadFile")}</th>
                      <td class="break-all">{target().file}</td>
                    </tr>
                    <tr>
                      <th scope="row" class="pe-3 text-start align-top">{ctx.t("permissionUploadDestination")}</th>
                      <td class="break-all">{target().destination}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </Show>
          <Show when={!copying && !exports && request.message}>
            <p class="m-0 max-h-[12vh] overflow-auto px-3 text-sm" data-scrollable>
              {request.message}
            </p>
          </Show>
          <div data-slot="permission-footer-actions" class="flex flex-wrap gap-2 px-3 py-2">
            <Button variant="submit" size="normal" disabled={pending()} onClick={() => void answer("once")}>
              {ctx.t("permissionOnce")}
            </Button>
            <Show when={availableScope()}>
              <Button
                variant="neutral"
                size="normal"
                disabled={pending()}
                aria-describedby={scopeID}
                onClick={() => void answer("conversation")}
              >
                {ctx.t("permissionConversation")}
              </Button>
            </Show>
            <Button variant="ghost" size="normal" disabled={pending()} onClick={() => void answer("reject")}>
              {ctx.t("permissionDeny")}
            </Button>
          </div>
        </>
      }
      footer={
        <div class="w-full px-1 text-sm">
          <Show
            when={feedbackOpen()}
            fallback={
              <Button variant="ghost" size="normal" disabled={pending()} onClick={() => setFeedbackOpen(true)}>
                {ctx.t("permissionInstead")}
              </Button>
            }
          >
            <form
              class="flex flex-wrap gap-2 py-2"
              onSubmit={(event) => {
                event.preventDefault()
                const message = text()

                if (message) void answer("reject", message)
              }}
            >
              <label class="flex min-w-0 flex-1 flex-col gap-1">
                <span>{ctx.t("permissionFeedbackLabel")}</span>
                <input
                  class="min-w-0 rounded-md border border-border-base bg-background-base px-2 py-1"
                  ref={(element) => onMount(() => element.focus())}
                  value={feedback()}
                  onInput={(event) => setFeedback(event.currentTarget.value)}
                  disabled={pending()}
                  aria-invalid={feedbackTooLong()}
                  aria-describedby={feedbackTooLong() ? "permission-feedback-limit" : undefined}
                />
                <Show when={feedbackTooLong()}>
                  <span id="permission-feedback-limit" role="alert">
                    {ctx.t("permissionFeedbackTooLong", { max: Permission.NoticeMaxLength })}
                  </span>
                </Show>
              </label>
              <Button
                class="self-end"
                type="submit"
                variant="neutral"
                size="normal"
                disabled={pending() || !text() || feedbackTooLong()}
              >
                {ctx.t("permissionSend")}
              </Button>
            </form>
          </Show>
          <Show when={state().locked}>
            <p role="alert">{ctx.t("permissionNotGrantable")}</p>
          </Show>
          <Show when={state().type === "in_progress"}>
            <p role="alert">{ctx.t("permissionReplyInProgress")}</p>
          </Show>
          <Show when={state().type === "failed"}>
            <p role="alert">{ctx.t("permissionFailed")}</p>
          </Show>
        </div>
      }
    >
      <Show
        when={showTable || availableScope()}
        fallback={
          <div class="max-h-[36vh] overflow-auto px-3 text-sm" data-scrollable>
            {argumentsView()}
          </div>
        }
      >
        <details class="px-3 text-sm">
          <summary class="cursor-pointer py-1">{ctx.t("permissionDetails")}</summary>
          <div class="max-h-[36vh] overflow-auto" data-scrollable>
            <Show when={showTable}>
              <table class="w-full table-fixed text-start break-words">
                <tbody>
                  <tr>
                    <th scope="row" class="w-1/3 text-start">
                      {ctx.t("permissionPackage")}
                    </th>
                    <td>{name ?? "—"}</td>
                  </tr>
                  <tr>
                    <th scope="row" class="text-start">
                      {ctx.t("permissionFolder")}
                    </th>
                    <td>{folder ?? "—"}</td>
                  </tr>
                  <tr>
                    <th scope="row" class="text-start">
                      {ctx.t("permissionChange")}
                    </th>
                    <td>{consequence}</td>
                  </tr>
                </tbody>
              </table>
            </Show>
            {argumentsView()}
            <Show when={availableScope()}>
              {(key) => (
                <p id={scopeID} class="m-0 py-2 text-text-weak">
                  {ctx.t("permissionScope", { scope: ctx.t(key()) })}
                </p>
              )}
            </Show>
          </div>
        </details>
      </Show>
    </DockPrompt>
  )
}
