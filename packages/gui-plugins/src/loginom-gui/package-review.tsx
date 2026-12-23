import { packageReviewPlanMarker, type PackageReviewPlan, type PackageReviewReport } from "@loginom-ai-agent/loginom-agent/package-review"
import { usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { SessionMessage } from "@opencode/schema/session-message"
import { Button } from "@opencode/ui/button"
import { Collapsible } from "@opencode/ui/collapsible"
import { Icon } from "@opencode/ui/icon"
import { createMemo, createSignal, createUniqueId, For, onCleanup, Show, type Signal } from "solid-js"
import type definition from "./index"
import {
  askAgain,
  buildReviewSubmission,
  chooseApproach,
  decideForMe,
  getFindingSelection,
  initialReviewSelectionState,
  keeps,
  readableReport,
  reviewGroups,
  reviewHeadline,
  reviewLeft,
  reviewQuestion,
  selectedCount,
  setFindingNote,
  type ReviewSelectionState,
} from "./package-review-machine"
import type { PackageSchemaNavigation } from "./package-schema/renderer"

const chipClass = "h-auto min-h-6 min-w-0 max-w-full whitespace-normal py-0.5 text-start wrap-anywhere"

const inputClass =
  "w-full min-w-0 resize-y rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 py-1.5 " +
  "text-13-regular placeholder:text-v2-text-text-muted focus-visible:outline-2 focus-visible:outline-v2-border-border-focus"

type Finding = PackageReviewReport["findings"][number]

type Editor = {
  readonly state: ReviewSelectionState
  readonly locked: boolean
  update(transition: (state: ReviewSelectionState) => ReviewSelectionState): void
}

type DraftState = {
  selection: ReviewSelectionState
  request?: ReturnType<typeof buildReviewSubmission>
  acceptedPlan?: PackageReviewPlan
}

export type PackageReviewDraft = {
  state: Signal<DraftState>
  signal: AbortSignal
}

export function PackageReviewCard(props: {
  report: PackageReviewReport
  turnID: string
  session: MountedSession
  submittedPlan?: PackageReviewPlan
  openStoredSchema?: PackageSchemaNavigation["openPackage"]
  draft?: PackageReviewDraft
}) {
  const ctx = usePlugin<typeof definition>()
  const [draft, setDraft] = props.draft?.state ?? createSignal<DraftState>({ selection: initialReviewSelectionState(props.report) })
  const state = () => draft().selection
  const submitted = () => props.submittedPlan ?? draft().acceptedPlan

  const busy = () =>
    !props.session.server.connected || props.session.pending ||
    props.session.server.data.session.status(props.session.id) === "running"

  const lifetime = new AbortController()
  const signal = props.draft?.signal ?? lifetime.signal
  const headingID = createUniqueId()

  onCleanup(() => lifetime.abort())

  const editor: Editor = {
    get state() {
      return state()
    },
    get locked() {
      return state().submission.kind !== "idle"
    },
    update(transition) {
      if (!editor.locked) setDraft((current) => ({ ...current, selection: transition(current.selection) }))
    },
  }

  // What is printed; selection and submission keep the report as published.
  const shown = createMemo(() => readableReport(props.report))
  const question = createMemo(() => reviewQuestion(shown(), state()))
  const count = () => selectedCount(state())
  let asked: HTMLDivElement | undefined
  let actions: HTMLDivElement | undefined

  // The answered buttons leave the page; the keyboard stays at the next question.
  const answer = (transition: (state: ReviewSelectionState) => ReviewSelectionState) => {
    editor.update(transition)
    queueMicrotask(() => (asked?.isConnected ? asked : actions?.querySelector("button"))?.focus())
  }

  const openSchema = () => props.openStoredSchema?.(props.session, props.report.packagePath)

  async function submit() {
    const selection = state()
    const pending = selection.submission

    if (submitted() || busy() || pending.kind === "sending" || !selectedCount(selection)) return

    // A timeout can follow successful admission. Retry its original payload with the same message ID.
    const id = pending.kind === "failed" ? pending.id : SessionMessage.ID.create()
    const submission = draft().request ?? buildReviewSubmission(props.report, props.turnID, selection)
    const session = props.session

    setDraft({ request: submission, selection: { ...selection, submission: { kind: "sending", id, plan: submission.plan } } })

    await session.server.client.session.prompt(
      {
        id,
        sessionID: session.id,
        text: submission.prompt,
        metadata: {
          [packageReviewPlanMarker]: submission.plan,
          displayText: submission.displayText,
          comments: [],
          attachments: [],
        },
      },
      { signal: AbortSignal.any([signal, ctx.signal, AbortSignal.timeout(15_000)]) },
    ).then(
      () => {
        if (signal.aborted || ctx.signal.aborted) return
        setDraft((current) => ({ ...current, acceptedPlan: submission.plan }))
      },
      () => {
        if (signal.aborted || ctx.signal.aborted) return
        setDraft({ request: submission, selection: { ...selection, submission: { kind: "failed", id, plan: submission.plan } } })
      },
    )
  }

  return (
    <section
      data-loginom-package-review
      aria-labelledby={headingID}
      class="flex w-full min-w-0 max-w-full flex-col gap-3 rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3 text-13-regular text-v2-text-text-base sm:p-4"
    >
      <header class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 id={headingID} class="min-w-0 text-12-regular text-v2-text-text-muted wrap-anywhere">
          {ctx.t("packageReview.title", { name: props.report.packageName })}
        </h3>
        <Show when={props.openStoredSchema}>
          <Button size="small" variant="ghost" icon="branch" class={chipClass} onClick={openSchema}>
            {ctx.t("packageReview.openSchema")}
          </Button>
        </Show>
      </header>

      <ReviewHeadline report={shown()} />

      <Show when={submitted()} fallback={
        <>
          <Show when={question()}>
            {(current) => (
              <div ref={asked} tabindex="-1" role="group" aria-labelledby={`${headingID}-question`}
                class="flex min-w-0 flex-col gap-2 rounded-md border border-v2-border-border-muted p-3">
                <p class="text-12-regular text-v2-text-text-muted">
                  {ctx.t("packageReview.question", { index: current().index, total: current().total })}
                </p>
                <p id={`${headingID}-question`} class="min-w-0 text-14-medium wrap-anywhere">{current().finding.title}</p>
                <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                  <For each={current().finding.approaches}>
                    {(item) => (
                      <Button size="small" variant="outline" class={chipClass} disabled={editor.locked}
                        onClick={() => answer((value) => chooseApproach(value, current().finding, item.id))}>
                        {item.label}
                      </Button>
                    )}
                  </For>
                  <Button size="small" variant="ghost" class={chipClass} disabled={editor.locked}
                    onClick={() => answer((value) => decideForMe(value, current().finding))}>
                    {ctx.t("packageReview.decide")}
                  </Button>
                </div>
              </div>
            )}
          </Show>

          <Show when={props.report.findings.length}>
            <div ref={actions} class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <Show when={count()} fallback={<p class="text-v2-text-text-muted">{ctx.t("packageReview.nothing")}</p>}>
                {/* The screen's one red action; the light theme's own submit button is graphite. */}
                <Button variant="submit" size="normal" disabled={busy() || editor.locked} onClick={() => void submit()}
                  style={{ "--v2-background-bg-icon-button-contrast": "var(--v2-background-bg-accent)" }}>
                  {ctx.t("packageReview.submit", { count: count() })}
                </Button>
                <span class="min-w-0 text-12-regular text-v2-text-text-muted wrap-anywhere">
                  {reviewLeft(props.report, count())
                    ? ctx.plural("packageReview.inCopyLeft", reviewLeft(props.report, count()), {})
                    : ctx.t("packageReview.inCopy")}
                </span>
              </Show>
              <Show when={!question() && reviewQuestion(props.report, askAgain(state()))}>
                <Button size="small" variant="ghost" class={chipClass} disabled={editor.locked}
                  onClick={() => editor.update(askAgain)}>
                  {ctx.t("packageReview.again")}
                </Button>
              </Show>
            </div>
          </Show>
          <Show when={state().submission.kind === "sending"}>
            <p role="status" class="text-12-regular text-v2-text-text-muted">{ctx.t("packageReview.sending")}</p>
          </Show>
          <Show when={state().submission.kind === "failed"}>
            <div class="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md bg-v2-state-bg-danger p-2">
              <p role="alert" class="min-w-0 text-v2-state-fg-danger wrap-anywhere">{ctx.t("packageReview.sendFailed")}</p>
              <Button size="small" variant="outline" class={chipClass} disabled={busy()} onClick={() => void submit()}>
                {ctx.t("packageReview.retry")}
              </Button>
            </div>
          </Show>

          <ReviewGroups report={shown()} editor={editor} />
          <ReviewChecked report={shown()} />
        </>
      }>
        {(plan) => (
          <>
            <p role="status" class="min-w-0 text-v2-text-text-muted wrap-anywhere">
              {reviewLeft(props.report, plan().selected.length)
                ? ctx.t("packageReview.submittedSome", { count: plan().selected.length, total: props.report.findings.length })
                : ctx.t("packageReview.submitted", { count: plan().selected.length + plan().customItems.length })}
            </p>
            <Collapsible variant="ghost">
              <Disclosure label={ctx.t("packageReview.showReport")} />
              <Collapsible.Content class="flex min-w-0 flex-col gap-2 pt-2">
                <ReviewGroups report={shown()} />
                <ReviewChecked report={shown()} />
              </Collapsible.Content>
            </Collapsible>
          </>
        )}
      </Show>
    </section>
  )
}

function Disclosure(props: { label: string }) {
  return (
    <Collapsible.Trigger class="group min-w-0 gap-1.5 text-start">
      <Icon name="outline-chevron-right" class="shrink-0 group-aria-expanded:rotate-90" />
      <span class="min-w-0 wrap-anywhere">{props.label}</span>
    </Collapsible.Trigger>
  )
}

function ReviewHeadline(props: { report: PackageReviewReport }) {
  const ctx = usePlugin<typeof definition>()
  const headline = createMemo(() => reviewHeadline(props.report))
  const text = () => {
    const value = headline()
    if (value.kind === "impact") return value.text
    if (value.kind === "clean") return ctx.t("packageReview.headline.clean")
    return ctx.plural(`packageReview.headline.${value.kind}`, value.count, {})
  }

  return (
    <div class="flex min-w-0 flex-col gap-0.5">
      <p data-review-headline class="min-w-0 text-[20px] leading-7 font-[600] wrap-anywhere">{text()}</p>
      <Show when={!headline().priced}>
        <p class="min-w-0 text-v2-text-text-muted wrap-anywhere">{ctx.t("packageReview.unpriced")}</p>
      </Show>
    </div>
  )
}

function ReviewChecked(props: { report: PackageReviewReport }) {
  const ctx = usePlugin<typeof definition>()

  return (
    <Collapsible variant="ghost">
      <Disclosure label={ctx.t("packageReview.checked")} />
      <Collapsible.Content class="flex min-w-0 flex-col gap-1.5 pt-1.5 ps-5 text-12-regular text-v2-text-text-muted">
        <p class="min-w-0 wrap-anywhere whitespace-pre-line">{props.report.summary}</p>
        <Show when={props.report.exportsPresent.length}>
          <p class="min-w-0 wrap-anywhere">
            {ctx.t("packageReview.exports", { names: props.report.exportsPresent.map((node) => node.label).join(", ") })}
          </p>
        </Show>
      </Collapsible.Content>
    </Collapsible>
  )
}

function ReviewGroups(props: { report: PackageReviewReport; editor?: Editor }) {
  const ctx = usePlugin<typeof definition>()

  return (
    <div class="flex min-w-0 flex-col gap-1">
      <For each={reviewGroups(props.report)}>
        {(group) => (
          <Collapsible variant="ghost" data-review-group={group.id}>
            <Disclosure label={`${ctx.t(`packageReview.group.${group.id}`)} · ${group.findings.length}`} />
            <Collapsible.Content class="min-w-0 ps-5">
              <ul class="min-w-0 divide-y divide-v2-border-border-muted">
                <For each={group.findings}>
                  {(finding) => <FindingRow finding={finding} editor={props.editor} />}
                </For>
              </ul>
            </Collapsible.Content>
          </Collapsible>
        )}
      </For>
    </div>
  )
}

function FindingRow(props: { finding: Finding; editor?: Editor }) {
  const ctx = usePlugin<typeof definition>()
  const selection = () => props.editor && getFindingSelection(props.editor.state, props.finding.id)
  // A finding with no «leave as is» answer of its own gets one here.
  const options = () => [
    ...props.finding.approaches.map((item) => ({ id: item.id, label: item.label, leaves: keeps(item) })),
    ...(props.finding.approaches.some(keeps)
      ? []
      : [{ id: undefined, label: ctx.t("packageReview.leave"), leaves: true }]),
  ]
  const mark = () => {
    if (props.finding.kind === "note") return ctx.t("packageReview.noteOnly")
    if (props.editor && !selection()) return ctx.t("packageReview.left")
    if (props.finding.confirmed) return ctx.t("packageReview.confirmed")
  }

  return (
    <li data-finding-id={props.finding.id} class="flex min-w-0 flex-col gap-1 py-2">
      <p class="min-w-0 text-13-medium wrap-anywhere">
        {props.finding.title}
        <Show when={mark()}>
          {(text) => <span class="ms-2 text-12-regular text-v2-text-text-muted">{text()}</span>}
        </Show>
      </p>
      <Collapsible variant="ghost">
        <Disclosure label={ctx.t("packageReview.details")} />
        <Collapsible.Content class="flex min-w-0 flex-col gap-2 pt-1.5 ps-5 text-12-regular">
          <Show when={props.finding.nodes.length}>
            <p class="min-w-0 text-v2-text-text-muted wrap-anywhere">
              {ctx.t("packageReview.nodes", { names: props.finding.nodes.map((node) => node.label).join(", ") })}
            </p>
          </Show>
          <p class="min-w-0 text-v2-text-text-muted wrap-anywhere whitespace-pre-line">{props.finding.evidence}</p>
          {/* What the chosen answer does; a note's advice has nothing to choose, so it is read in full. */}
          <For each={props.finding.approaches.filter((item) =>
            props.finding.kind === "note" || !props.editor || item.id === selection()?.approachId)}>
            {(item) => <p class="min-w-0 text-v2-text-text-muted wrap-anywhere">{`${item.label}: ${item.description}`}</p>}
          </For>
          <Show when={props.finding.kind !== "note" && props.editor}>
            {(editor) => (
              <>
                <div role="group" aria-label={ctx.t("packageReview.choice")} class="flex min-w-0 flex-wrap gap-1.5">
                  <For each={options()}>
                    {(item) => {
                      const active = () => (selection() ? selection()?.approachId === item.id : item.leaves)

                      return (
                        <Button size="small" variant={active() ? "contrast" : "outline"} class={chipClass}
                          aria-pressed={active()} disabled={editor().locked}
                          onClick={() => editor().update((value) => chooseApproach(value, props.finding, item.id))}>
                          {item.label}
                        </Button>
                      )
                    }}
                  </For>
                </div>
                <Show when={selection()}>
                  <textarea
                    rows={2}
                    class={inputClass}
                    aria-label={ctx.t("packageReview.note")}
                    placeholder={ctx.t("packageReview.note")}
                    disabled={editor().locked}
                    value={selection()?.note ?? ""}
                    onInput={(event) =>
                      editor().update((value) => setFindingNote(value, props.finding.id, event.currentTarget.value))}
                  />
                </Show>
              </>
            )}
          </Show>
        </Collapsible.Content>
      </Collapsible>
    </li>
  )
}
