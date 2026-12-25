import { packageReviewPlanMarker, tidySchemeFindingId, type PackageReviewReport } from "@loginom-ai-agent/loginom-agent/package-review"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { SessionMessage } from "@opencode/schema/session-message"
import { Button } from "@opencode/ui/button"
import { Collapsible } from "@opencode/ui/collapsible"
import { Icon } from "@opencode/ui/icon"
import { createMemo, createSignal, createUniqueId, For, onCleanup, Show, type JSX, type Signal } from "solid-js"
import type definition from "./index"
import {
  askAgain,
  asked,
  buildReviewSubmission,
  chooseApproach,
  getFindingSelection,
  keeps,
  onlyOffer,
  proposedApproach,
  readableReport,
  reviewDraftState,
  reviewHeadline,
  reviewLists,
  reviewOutcome,
  reviewQuestion,
  selectedCount,
  setFindingNote,
  splitOffer,
  unanswered,
  unfinished,
  type ReviewDraftState,
  type ReviewOutcome,
  type ReviewRound,
  type ReviewRow,
  type ReviewSelectionState,
} from "./package-review-machine"
import type { PackageSchemaNavigation } from "./package-schema/renderer"

const chipClass = "h-auto min-h-6 min-w-0 max-w-full whitespace-normal py-0.5 text-start wrap-anywhere"

const inputClass =
  "w-full min-w-0 resize-y rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 py-1.5 " +
  "text-13-regular placeholder:text-v2-text-text-muted focus-visible:outline-2 focus-visible:outline-v2-border-border-focus"

type Finding = PackageReviewReport["findings"][number]

type Transition = (state: ReviewSelectionState) => ReviewSelectionState

type Editor = {
  readonly state: ReviewSelectionState
  readonly locked: boolean
  update(transition: Transition): void
  /** For a button that leaves the page with its finding: the keyboard goes on from the top. */
  move(transition: Transition): void
}

export type PackageReviewDraft = {
  state: Signal<ReviewDraftState>
  signal: AbortSignal
}

/**
 * One review, wherever its latest news is: under the review itself until a fix ends, then under the agent's answer to
 * that fix. `current` is false for the places it has left; there it names what was sent and points down.
 */
export function PackageReviewCard(props: {
  report: PackageReviewReport
  turnID: string
  session: MountedSession
  rounds?: readonly ReviewRound[]
  current?: boolean
  running?: boolean
  openStoredSchema?: PackageSchemaNavigation["openPackage"]
  draft?: PackageReviewDraft
}) {
  const ctx = usePlugin<typeof definition>()
  const rounds = () => props.rounds ?? []
  const [draft, setDraft] = props.draft?.state ?? createSignal<ReviewDraftState>(reviewDraftState(props.report, rounds()))
  const state = () => draft().selection

  const busy = () =>
    !props.session.server.connected || props.session.pending ||
    props.session.server.data.session.status(props.session.id) === "running"

  const lifetime = new AbortController()
  const signal = props.draft?.signal ?? lifetime.signal
  let started = rounds().at(-1)?.promptID ?? ""
  const headingID = createUniqueId()

  onCleanup(() => lifetime.abort())
  // A fix that has reached the conversation, or was undone there, starts the choices over from what is left.
  createKeyed(() => rounds().at(-1)?.promptID ?? "", (round) => {
    if (round !== started) setDraft(reviewDraftState(props.report, rounds()))
    started = round
  })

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
    // To the next question, or beside «Исправить» and not on it: the same key pressed again must not send the fix.
    move(transition) {
      editor.update(transition)
      queueMicrotask(() => (question() ? asking : actions)?.focus())
    },
  }

  // What is printed; selection and submission keep the report as published.
  const shown = createMemo(() => readableReport(props.report))
  const split = createMemo(() => splitOffer(shown()))
  const outcome = createMemo(() => (rounds().length ? reviewOutcome(rounds()) : undefined))
  const sent = createMemo(() => new Set(outcome()?.items.map((entry) => entry.item.findingId)))
  // A finding that was sent has a line with its result, so the choices below are about the others.
  const open = createMemo(() => ({ ...split().rest, findings: split().rest.findings.filter((finding) => !sent().has(finding.id)) }))
  const offer = () => (props.running || sent().has(tidySchemeFindingId) ? undefined : split().offer)
  const lists = createMemo(() => reviewLists(open(), state()))
  const question = createMemo(() => (props.running ? undefined : reviewQuestion(open(), state())))
  const count = () => selectedCount(state())
  const working = () => rounds().at(-1)?.plan.selected.map((item) => item.findingId) ?? []
  // The numbers are those of the lists; the offer is named in words.
  const submitText = () => {
    const named = !!getFindingSelection(state(), tidySchemeFindingId)
    const goesOn = outcome()?.items.some(unfinished)
    if (named && count() === 1) return ctx.t(goesOn ? "packageReview.tidy.finish" : "packageReview.tidy.offer")
    const text = ctx.t(goesOn ? "packageReview.finish" : "packageReview.submit", { count: count() - (named ? 1 : 0) })
    return named ? ctx.t("packageReview.tidy.with", { text }) : text
  }
  const edit = () => (props.running ? undefined : editor)
  let asking: HTMLDivElement | undefined
  let actions: HTMLDivElement | undefined

  const openSchema = () => props.openStoredSchema?.(props.session, props.report.packagePath)
  // With nothing else to fix or to answer, one press is enough.
  const atOnce = () => !count() && !question()

  function tidy(finding: Finding) {
    const send = atOnce()
    editor.move((value) => chooseApproach(value, finding, proposedApproach(finding)?.id))
    if (send) void submit()
  }

  async function submit() {
    const selection = state()
    const pending = selection.submission

    if (props.running || busy() || pending.kind === "sending" || !selectedCount(selection)) return

    // A timeout can follow successful admission. Retry its original payload with the same message ID.
    const id = pending.kind === "failed" ? pending.id : SessionMessage.ID.create()
    const submission = draft().request ?? buildReviewSubmission(props.report, props.turnID, selection, outcome())
    const session = props.session

    setDraft({ request: submission, selection: { ...selection, submission: { kind: "sending", id, plan: submission.plan } } })
    actions?.focus()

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
    ).catch(() => {
      if (signal.aborted || ctx.signal.aborted) return
      setDraft({ request: submission, selection: { ...selection, submission: { kind: "failed", id, plan: submission.plan } } })
    })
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

      <Show when={props.current !== false} fallback={
        <>
          <p class="min-w-0 wrap-anywhere">
            {ctx.t(onlyOffer([...sent()]) ? "packageReview.tidy.movedDown" : "packageReview.movedDown", { count: outcome()?.total ?? 0 })}
          </p>
          <Show when={split().rest.findings.length}>
            <Collapsible variant="ghost">
              <Disclosure label={ctx.t("packageReview.showReport")} />
              <Collapsible.Content class="flex min-w-0 flex-col gap-3 pt-2">
                <Show when={outcome()}>{(value) => <ReviewResults outcome={value()} report={shown()} />}</Show>
                <ReviewList list="leave" rows={lists().leave} />
                <ReviewList list="note" rows={lists().note} />
                <ReviewChecked report={shown()} />
              </Collapsible.Content>
            </Collapsible>
          </Show>
        </>
      }>
        <Show when={!props.running && outcome()} fallback={<ReviewHeadline report={split().rest} lists={lists()} running={props.running} />}>
          {(value) => <OutcomeHeadline outcome={value()} />}
        </Show>

        <Show when={question()}>
          {(current) => (
            <div ref={asking} tabindex="-1" role="group" aria-labelledby={`${headingID}-question`}
              class="flex min-w-0 flex-col gap-2 rounded-md border border-v2-border-border-muted p-3">
              <p class="text-12-regular text-v2-text-text-muted">
                {ctx.t("packageReview.question", { index: current().index, total: current().total })}
              </p>
              <p id={`${headingID}-question`} class="min-w-0 text-14-medium wrap-anywhere">{current().finding.title}</p>
              <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                <For each={current().finding.approaches}>
                  {(item) => (
                    <Button size="small" variant="outline" class={chipClass} disabled={editor.locked}
                      onClick={() => editor.move((value) => chooseApproach(value, current().finding, item.id))}>
                      {item.label}
                      <Show when={item.recommended}>
                        <span class="ms-1.5 font-normal text-v2-text-text-muted">{ctx.t("packageReview.advised")}</span>
                      </Show>
                    </Button>
                  )}
                </For>
              </div>
            </div>
          )}
        </Show>

        <div ref={actions} tabindex="-1" class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 focus:outline-none">
          <Show when={!props.running} fallback={
            <p role="status" class="min-w-0 font-[600] wrap-anywhere">
              {ctx.t(onlyOffer(working()) ? "packageReview.tidy.working" : "packageReview.working", { count: working().filter((id) => id !== tidySchemeFindingId).length })}
            </p>
          }>
            <Show when={split().rest.findings.length || count()}>
              <Show when={count()} fallback={
                <p class="text-v2-text-text-muted">
                  {ctx.t(outcome()?.items.every((entry) => entry.status === "fixed") ? "packageReview.allFixed" : lists().note.some((row) => row.approach) || lists().leave.length
                    ? "packageReview.pick" : "packageReview.nothing")}
                </p>
              }>
                {/* The screen's one red action; the light theme's own submit button is graphite. */}
                <Button variant="submit" size="normal" disabled={busy() || editor.locked} onClick={() => void submit()}
                  style={{ "--v2-background-bg-icon-button-contrast": "var(--v2-background-bg-accent)" }}>
                  {submitText()}
                </Button>
                <span class="min-w-0 text-12-regular text-v2-text-text-muted wrap-anywhere">
                  {ctx.t(outcome() ? "packageReview.sameCopy" : "packageReview.inCopy")}
                  <Show when={unanswered(open(), state())}>
                    {(left) => ` ${ctx.t("packageReview.unanswered", { count: left() })}`}
                  </Show>
                </span>
              </Show>
            </Show>
          </Show>
        </div>
        <Show when={state().submission.kind === "sending" && !props.running}>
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

        <Show when={outcome()}>{(value) => <ReviewResults outcome={value()} report={shown()} running={props.running} />}</Show>
        <ReviewList list="fix" rows={lists().fix} editor={edit()} />
        <ReviewList list="leave" rows={lists().leave} editor={edit()} />
        <ReviewList list={lists().fix.length || lists().leave.length || outcome() ? "more" : "note"} rows={lists().note} editor={edit()} />
        <Show when={offer()}>
          {(finding) => {
            const chosen = () => !!getFindingSelection(state(), finding().id)
            return (
              <div data-finding-id={finding().id} class={ownLine}>
                <FindingLine finding={finding()} title={ctx.t("packageReview.tidy.title")} editor={editor}
                  line={chosen() ? `${proposedApproach(finding())?.label} · ${ctx.t("packageReview.by.added")}` : ctx.t("packageReview.tidy.about")}
                  action={chosen()
                    ? { label: ctx.t("packageReview.drop"), run: () => editor.move((value) => chooseApproach(value, finding(), undefined)) }
                    : { label: ctx.t("packageReview.tidy.offer"), run: () => tidy(finding()), disabled: atOnce() && busy() }} />
              </div>
            )
          }}
        </Show>
        <ReviewChecked report={shown()} />
      </Show>
    </section>
  )
}

/** The offer and its result stand apart from the lists of findings. */
const ownLine = "min-w-0 border-t border-v2-border-border-muted pt-3"

function Disclosure(props: { label: string; id?: string; class?: string }) {
  return (
    <Collapsible.Trigger class="group min-w-0 gap-1.5 text-start focus-visible:outline-2 focus-visible:outline-v2-border-border-focus">
      <Icon name="outline-chevron-right" class="shrink-0 group-aria-expanded:rotate-90" />
      <span id={props.id} class={`min-w-0 wrap-anywhere ${props.class ?? ""}`}>{props.label}</span>
    </Collapsible.Trigger>
  )
}

/** A finding is one line and what becomes of it; its title opens the facts. */
function FindingLine(props: { finding?: Finding; title: string; line?: JSX.Element; editor?: Editor; names?(finding: Finding): string; action?: { label: string; run(): void; disabled?: boolean } }) {
  const titleID = createUniqueId()

  return (
    <Collapsible variant="ghost">
      <div class="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div class="flex min-w-0 grow basis-56 flex-col">
          <Show when={props.finding} fallback={<p class="min-w-0 text-13-medium wrap-anywhere">{props.title}</p>}>
            <Disclosure id={titleID} label={props.title} class="text-13-medium text-v2-text-text-base" />
          </Show>
          <div class="min-w-0 ps-5 text-12-regular text-v2-text-text-muted wrap-anywhere">{props.line}</div>
        </div>
        <Show when={props.action}>
          {(action) => (
            <Button size="small" variant="outline" class={`${chipClass} max-sm:ms-5`} aria-describedby={titleID} disabled={props.editor?.locked || action().disabled}
              onClick={() => action().run()}>
              {action().label}
            </Button>
          )}
        </Show>
      </div>
      <Show when={props.finding}>{(finding) => <FindingDetails finding={finding()} editor={props.editor} names={props.names?.(finding())} />}</Show>
    </Collapsible>
  )
}

function Headline(props: { title: string; children: JSX.Element }) {
  return (
    <div class="flex min-w-0 flex-col gap-0.5">
      <h4 data-review-headline class="min-w-0 text-[20px] leading-7 font-[600] wrap-anywhere">{props.title}</h4>
      <p class="min-w-0 text-v2-text-text-muted wrap-anywhere">{props.children}</p>
    </div>
  )
}

function ReviewHeadline(props: { report: PackageReviewReport; lists: ReturnType<typeof reviewLists>; running?: boolean }) {
  const ctx = usePlugin<typeof definition>()
  const headline = createMemo(() => reviewHeadline(props.report))
  const title = () => {
    const value = headline()
    if (value.kind === "impact") return value.text
    if (value.kind === "clean") return ctx.t("packageReview.headline.clean")
    return ctx.plural(`packageReview.headline.${value.kind}`, value.count, {})
  }
  // The same numbers as over the lists below.
  const split = () =>
    (["fix", "leave", "note"] as const)
      .filter((list) => props.lists[list].length)
      .map((list) => ctx.t(`packageReview.split.${list}`, { count: props.lists[list].length }))
      .join(", ")

  return (
    <Headline title={title()}>
      <Show when={!props.running && split()}>{(text) => `${text()}. `}</Show>
      <Show when={!headline().priced}>
        {ctx.t(headline().kind === "clean" ? "packageReview.unproved" : "packageReview.unpriced")}
      </Show>
    </Headline>
  )
}

function OutcomeHeadline(props: { outcome: ReviewOutcome }) {
  const ctx = usePlugin<typeof definition>()
  const some = (status: ReviewOutcome["items"][number]["status"]) => props.outcome.items.some((entry) => entry.status === status)
  const title = () => {
    if (!props.outcome.reported) return ctx.t("packageReview.silent")
    if (onlyOffer(props.outcome.items.map((entry) => entry.item.findingId)))
      return ctx.t(`packageReview.tidy.${some("fixed") ? "fixed" : some("unchecked") ? "unchecked" : "failed"}`)
    if (!some("fixed") && !some("unchecked")) return ctx.t("packageReview.fixedNone")
    // Nothing but the names came out.
    if (!props.outcome.fixed && some("fixed") && !some("unchecked")) return ctx.t("packageReview.tidy.only")
    return ctx.t("packageReview.fixedSome", { count: props.outcome.fixed, total: props.outcome.total })
  }

  return (
    <Headline title={title()}>
      {ctx.t(
        !props.outcome.reported ? "packageReview.silentHint"
        : props.outcome.items.some((entry) => entry.status === "unchecked" && entry.item.findingId !== tidySchemeFindingId)
          ? "packageReview.uncheckedHint"
        : some("fixed") || some("unchecked") ? "packageReview.copyHint"
        : "packageReview.noneHint",
      )}
    </Headline>
  )
}

const tone = { fixed: "text-v2-state-fg-success", unchecked: "text-v2-state-fg-warning", failed: "text-v2-state-fg-danger" }

/** What came of everything that was sent, in the words the agent handed in. */
function ReviewResults(props: { outcome: ReviewOutcome; report: PackageReviewReport; running?: boolean }) {
  const ctx = usePlugin<typeof definition>()
  const headingID = createUniqueId()
  // By ID: the conversation re-reads its messages while the agent works, and an opened line must stay open.
  const ids = () => props.outcome.items.map((entry) => entry.item.findingId)
  const findings = () => ids().filter((id) => id !== tidySchemeFindingId)
  const entry = (id: string) => props.outcome.items.find((entry) => entry.item.findingId === id)
  // What the nodes are called now; without the steps at hand, the list is what it was before: a promise.
  const names = (finding: Finding) => {
    if (props.running) return finding.evidence
    if (!props.outcome.names.size && entry(finding.id)?.status !== "failed")
      return ctx.t("packageReview.tidy.promised", { list: finding.evidence })
    return finding.nodes
      .map((node) => {
        const name = props.outcome.names.get(node.guid?.toLowerCase() ?? "")
        return name ? `${node.label} → ${name}` : ctx.t("packageReview.tidy.kept", { name: node.label })
      })
      .join("\n")
  }
  const line = (id: string) => {
    const offer = id === tidySchemeFindingId
    const finding = () => props.report.findings.find((finding) => finding.id === id)
    const title = () => (offer ? ctx.t("packageReview.tidy.title") : (finding()?.title ?? entry(id)?.item.title ?? ""))
    // Nothing is calculated for a name, so its result is not called checked.
    const words = { fixed: "packageReview.tidy.done", unchecked: "packageReview.tidy.partly", failed: "packageReview.status.failed" } as const

    return (
      <FindingLine finding={finding()} title={title()} names={offer ? names : undefined} line={
        <Show when={entry(id)?.status}
          fallback={props.running ? entry(id)?.item.approachLabel : ctx.t("packageReview.status.silent")}>
          {(status) => (
            <span class={tone[status()]}>
              {ctx.t(offer ? words[status()] : `packageReview.status.${status()}`, { text: entry(id)?.text ?? "" })}
            </span>
          )}
        </Show>
      } />
    )
  }

  return (
    <>
      <Show when={props.outcome.total}>
        <section aria-labelledby={headingID} class="flex min-w-0 flex-col">
          <h4 id={headingID} class="text-13-regular font-[600]">
            {ctx.t(props.running ? "packageReview.list.working" : "packageReview.list.sent", { count: props.outcome.total })}
          </h4>
          <ul class="min-w-0 divide-y divide-v2-border-border-muted">
            <For each={findings()}>
              {(id) => <li data-finding-id={id} data-status={entry(id)?.status} class="min-w-0 py-2">{line(id)}</li>}
            </For>
          </ul>
        </section>
      </Show>
      <Show when={ids().includes(tidySchemeFindingId)}>
        <div data-finding-id={tidySchemeFindingId} data-status={entry(tidySchemeFindingId)?.status} class={ownLine}>
          {line(tidySchemeFindingId)}
        </div>
      </Show>
    </>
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

function ReviewList(props: { list: "fix" | "leave" | "note" | "more"; rows: readonly ReviewRow[]; editor?: Editor }) {
  const ctx = usePlugin<typeof definition>()
  const headingID = createUniqueId()

  return (
    <Show when={props.rows.length}>
      <section aria-labelledby={headingID} data-review-list={props.list === "more" ? "note" : props.list} class="flex min-w-0 flex-col">
        <h4 id={headingID} class="text-13-regular font-[600]">
          {ctx.t(`packageReview.list.${props.list}`, { count: props.rows.length })}
        </h4>
        <ul class="min-w-0 divide-y divide-v2-border-border-muted">
          {/* By ID: each choice builds the lists anew, and a line that stays keeps its open details and its text field. */}
          <For each={props.rows.map((row) => row.finding.id)}>
            {(id) => (
              <Show when={props.rows.find((row) => row.finding.id === id)}>
                {(row) => <FindingRow row={row()} editor={props.editor} />}
              </Show>
            )}
          </For>
        </ul>
      </section>
    </Show>
  )
}

function FindingRow(props: { row: ReviewRow; editor?: Editor }) {
  const ctx = usePlugin<typeof definition>()
  const finding = () => props.row.finding
  const chosen = () => !!props.editor && !!getFindingSelection(props.editor.state, finding().id)
  const line = () => {
    const by = props.row.by
    if (finding().kind === "note" && !props.row.approach)
      return [ctx.t("packageReview.cannot"), finding().approaches.map((item) => item.label).join(". ")].filter(Boolean).join(". ")
    return [props.row.approach?.label, by && ctx.t(`packageReview.by.${by}`)].filter(Boolean).join(" · ")
  }
  // A question that is not on screen is reached from its line; every other finding goes in or out of the fix there.
  const action = () => {
    const edit = props.editor
    if (!edit) return
    if (finding().kind === "decision") {
      // It waits in the line of questions above.
      if (props.row.by === "agent" && (asked(finding()) || edit.state.asking === finding().id)) return
      return { label: ctx.t("packageReview.change"), run: () => edit.move((value) => askAgain(value, finding())) }
    }
    if (chosen())
      return { label: ctx.t("packageReview.drop"), run: () => edit.move((value) => chooseApproach(value, finding(), undefined)) }
    const approach = proposedApproach(finding())
    return approach && { label: ctx.t("packageReview.fixToo"), run: () => edit.move((value) => chooseApproach(value, finding(), approach.id)) }
  }

  return (
    <li data-finding-id={finding().id} class="min-w-0 py-2">
      <FindingLine finding={finding()} title={finding().title} line={line()} editor={props.editor} action={action()} />
    </li>
  )
}

/** Facts for whoever knows the package; for a finding in the fix, also another way to do it and a word of one's own. */
function FindingDetails(props: { finding: Finding; editor?: Editor; names?: string }) {
  const ctx = usePlugin<typeof definition>()
  const selection = () => props.editor && getFindingSelection(props.editor.state, props.finding.id)
  const ways = () => props.finding.approaches.filter((item) => !keeps(item))

  return (
    <Collapsible.Content class="flex min-w-0 flex-col gap-2 pt-1.5 ps-5 text-12-regular">
      {/* The offer lists its nodes with their new names. */}
      <Show when={props.finding.nodes.length && props.finding.id !== tidySchemeFindingId}>
        <p class="min-w-0 text-v2-text-text-muted wrap-anywhere">
          {ctx.t("packageReview.nodes", { names: props.finding.nodes.map((node) => node.label).join(", ") })}
        </p>
      </Show>
      <p class="min-w-0 text-v2-text-text-muted wrap-anywhere whitespace-pre-line">{props.names ?? props.finding.evidence}</p>
      <For each={props.names ? [] : props.finding.approaches.filter((item) => !selection() || item.id === selection()?.approachId)}>
        {(item) => <p class="min-w-0 text-v2-text-text-muted wrap-anywhere">{`${item.label}: ${item.description}`}</p>}
      </For>
      <Show when={selection() && props.editor}>
        {(editor) => (
          <>
            <Show when={props.finding.kind !== "decision" && ways().length > 1}>
              <div role="group" aria-label={ctx.t("packageReview.choice")} class="flex min-w-0 flex-wrap gap-1.5">
                <For each={ways()}>
                  {(item) => (
                    <Button size="small" variant={selection()?.approachId === item.id ? "contrast" : "outline"} class={chipClass}
                      aria-pressed={selection()?.approachId === item.id} disabled={editor().locked}
                      onClick={() => editor().update((value) => chooseApproach(value, props.finding, item.id))}>
                      {item.label}
                    </Button>
                  )}
                </For>
              </div>
            </Show>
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
          </>
        )}
      </Show>
    </Collapsible.Content>
  )
}
