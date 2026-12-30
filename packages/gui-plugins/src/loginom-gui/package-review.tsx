import {
  groupBlocksFindingId,
  isOffer,
  offerFindingIds,
  packageReviewPlanMarker,
  tidySchemeFindingId,
  totalChanged,
  type PackageReviewReport,
} from "@loginom-ai-agent/loginom-agent/package-review"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { SessionMessage } from "@opencode/schema/session-message"
import { Button } from "@opencode/ui/button"
import { Collapsible } from "@opencode/ui/collapsible"
import { Icon } from "@opencode/ui/icon"
import { createMemo, createSignal, createUniqueId, For, onCleanup, Show, type JSX, type Signal } from "solid-js"
import type definition from "./index"
import { nodeRows, packageChangeDiagram, shownChanges, type ChangesWithSchema } from "./package-changes-data"
import { ChangedNode, type ChangedRow } from "./package-changes-rows"
import { cutRows, sameSettings, splitRows, type ReviewChanges } from "./package-review-changes"
import {
  askAgain,
  asked,
  blockList,
  buildReviewSubmission,
  chooseApproach,
  findingGroup,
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
import { unbroken } from "./turn-decisions"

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

/** `told`: what came of comparing the last save stands right under this card, so the card does not repeat it. */
export type ShownReviewChanges = ReviewChanges & { told?: boolean }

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
  /** What the two files say about the fixes, once a fix has ended. */
  changes?: ShownReviewChanges
  /** Tells the diagram's button of this place from the others, to give the focus back to it. */
  openerID?: string
  openComparison?(changes: ChangesWithSchema, button: HTMLButtonElement): void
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
  const offer = () => (props.running ? [] : split().offer.filter((finding) => !sent().has(finding.id)))
  const chosen = () => offer().some((finding) => getFindingSelection(state(), finding.id))
  const lists = createMemo(() => reviewLists(open(), state()))
  const question = createMemo(() => (props.running ? undefined : reviewQuestion(open(), state())))
  const count = () => selectedCount(state())
  const working = () => rounds().at(-1)?.plan.selected.map((item) => item.findingId) ?? []

  // The numbers are those of the lists; the offer is named in words.
  const submitText = () => {
    const tidying = split().offer.filter((finding) => getFindingSelection(state(), finding.id)).length
    const goesOn = outcome()?.items.some(unfinished)

    if (tidying && count() === tidying) return ctx.t(goesOn ? "packageReview.tidy.finish" : "packageReview.tidy.offer")
    const text = ctx.t(goesOn ? "packageReview.finish" : "packageReview.submit", { count: count() - tidying })

    return tidying ? ctx.t("packageReview.tidy.with", { text }) : text
  }

  const edit = () => (props.running ? undefined : editor)
  let asking: HTMLDivElement | undefined
  let actions: HTMLDivElement | undefined

  // After a fix the news is in the copy: beside its original where the comparison has both diagrams, or else by itself.
  const schema = createMemo(() => {
    const changes = props.current === false ? undefined : props.changes
    const review = changes?.review
    const schemaDiff = review && packageChangeDiagram(shownChanges(review))

    if (schemaDiff && props.openComparison)
      return {
        label: "packageReview.compareSchema" as const,
        open: (button: HTMLButtonElement) => props.openComparison?.({ ...review, schemaDiff }, button),
      }

    if (props.openStoredSchema)
      return {
        label: changes?.copyPath ? "packageReview.openCopy" as const : "packageReview.openSchema" as const,
        open: (button: HTMLButtonElement) =>
          props.openStoredSchema?.(props.session, changes?.copyPath ?? props.report.packagePath, undefined, button),
      }
  })

  // With nothing else to fix or to answer, one press is enough.
  const atOnce = () => !count() && !question()

  const about = () => {
    const blocks = offer().find((finding) => finding.id === groupBlocksFindingId)

    if (!blocks) return ctx.t("packageReview.tidy.about")

    return ctx.t(offer().length > 1 ? "packageReview.tidy.aboutBoth" : "packageReview.tidy.aboutBlocks", {
      steps: ctx.plural("packageReview.tidy.steps", blocks.nodes.length),
      blocks: ctx.plural("packageReview.tidy.blocks", blockList(blocks).length),
    })
  }

  // Its parts go into the fix and leave it together.
  const choose = (approach: (finding: Finding) => string | undefined) => {
    const parts = offer()
    editor.move((value) => parts.reduce((next, finding) => chooseApproach(next, finding, approach(finding)), value))
  }

  function tidy() {
    const send = atOnce()
    choose((finding) => proposedApproach(finding)?.id)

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
        <Show when={schema()}>
          {(target) => (
            <Button id={props.openerID} size="small" variant="ghost" icon="branch" class={chipClass}
              onClick={(event: MouseEvent & { currentTarget: HTMLButtonElement }) => target().open(event.currentTarget)}>
              {ctx.t(target().label)}
            </Button>
          )}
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
                <Show when={outcome()}>
                  {(value) => (
                    <>
                      <ReviewNumbers outcome={value()} />
                      <ReviewResults outcome={value()} report={shown()} changes={props.changes} />
                    </>
                  )}
                </Show>
                <ReviewList list="leave" rows={lists().leave} />
                <ReviewList list="note" rows={lists().note} />
                <ReviewChecked report={shown()} />
              </Collapsible.Content>
            </Collapsible>
          </Show>
        </>
      }>
        <Show when={!props.running && outcome()} fallback={<ReviewHeadline report={split().rest} lists={lists()} running={props.running} />}>
          {(value) => (
            <>
              <OutcomeHeadline outcome={value()} changes={props.changes} />
              <ReviewNumbers outcome={value()} />
            </>
          )}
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
              {ctx.t(onlyOffer(working()) ? "packageReview.tidy.working" : "packageReview.working", { count: working().filter((id) => !isOffer(id)).length })}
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
                    {(left) => <>{" "}{ctx.t("packageReview.unanswered", { count: left() })}</>}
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

        <Show when={outcome()}>
          {(value) => <ReviewResults outcome={value()} report={shown()} running={props.running} changes={props.changes} />}
        </Show>
        <ReviewList list="fix" rows={lists().fix} editor={edit()} />
        <ReviewList list="leave" rows={lists().leave} editor={edit()} />
        <ReviewList list={lists().fix.length || lists().leave.length || outcome() ? "more" : "note"} rows={lists().note} editor={edit()} />
        <Show when={offer().length}>
          <div data-finding-id={offer()[0]?.id} class={ownLine}>
            <FindingLine findings={offer()} title={ctx.t("packageReview.tidy.title")} editor={editor}
              line={chosen()
                ? `${offer().map((finding) => proposedApproach(finding)?.label).join(". ")} · ${ctx.t("packageReview.by.added")}`
                : about()}
              action={chosen()
                ? { label: ctx.t("packageReview.drop"), run: () => choose(() => undefined) }
                : { label: ctx.t("packageReview.tidy.offer"), run: tidy, disabled: atOnce() && busy() }} />
          </div>
        </Show>
        <ReviewChecked report={shown()} />
      </Show>
    </section>
  )
}

/** The offer and its result stand apart from the lists of findings. */
const ownLine = "min-w-0 border-t border-v2-border-border-muted pt-3"

function Disclosure(props: { label: string; id?: string; class?: string; describedBy?: string }) {
  return (
    <Collapsible.Trigger aria-describedby={props.describedBy} class="group min-w-0 gap-1.5 text-start focus-visible:outline-2 focus-visible:outline-v2-border-border-focus">
      <Icon name="outline-chevron-right" class="shrink-0 group-aria-expanded:rotate-90" />
      <span id={props.id} class={`min-w-0 wrap-anywhere ${props.class ?? ""}`}>{props.label}</span>
    </Collapsible.Trigger>
  )
}

/** A finding, or the offer with its parts, is one line and what becomes of it; its title opens the facts. */
function FindingLine(props: { findings: readonly Finding[]; title: string; line?: JSX.Element; editor?: Editor; names?(finding: Finding): string; action?: { label: string; run(): void; disabled?: boolean } }) {
  const titleID = createUniqueId()

  return (
    <Collapsible variant="ghost">
      <div class="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div class="flex min-w-0 grow basis-56 flex-col">
          <Show when={props.findings.length} fallback={<p class="min-w-0 text-13-medium wrap-anywhere">{props.title}</p>}>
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
      <Show when={props.findings.length}><FindingDetails findings={props.findings} editor={props.editor} names={props.names} /></Show>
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
      .flatMap((list) => (props.lists[list].length ? [ctx.t(`packageReview.split.${list}`, { count: props.lists[list].length })] : []))
      .join(", ")

  return (
    <Headline title={title()}>
      <Show when={!props.running && split()}>{(text) => <>{`${text()}. `}</>}</Show>
      <Show when={!headline().priced}>
        {ctx.t(headline().kind === "clean" ? "packageReview.unproved" : "packageReview.unpriced")}
      </Show>
    </Headline>
  )
}

/** Whether the latest save was compared and has no edit at all. */
const sameScenario = (changes: ShownReviewChanges | undefined) => !!changes?.unchanged && !changes.deferred

function OutcomeHeadline(props: { outcome: ReviewOutcome; changes?: ShownReviewChanges }) {
  const ctx = usePlugin<typeof definition>()
  const some = (status: ReviewOutcome["items"][number]["status"]) => props.outcome.items.some((entry) => entry.status === status)

  const title = () => {
    if (!props.outcome.reported) return ctx.t("packageReview.silent")

    if (onlyOffer(props.outcome.items.map((entry) => entry.item.findingId)))
      return ctx.t(
        props.outcome.items.every((entry) => entry.status === "fixed") ? "packageReview.tidy.fixed"
        : some("fixed") || some("unchecked") ? "packageReview.tidy.unchecked"
        : "packageReview.tidy.failed",
      )

    if (!some("fixed") && !some("unchecked")) return ctx.t("packageReview.fixedNone")

    // Nothing but the names came out.
    if (!props.outcome.fixed && some("fixed") && !some("unchecked")) return ctx.t("packageReview.tidy.only")
    const { fixed: count, unchecked, total } = props.outcome

    return ctx.t(unchecked ? "packageReview.fixedUnchecked" : "packageReview.fixedSome", { count, unchecked, total })
  }

  return (
    <Headline title={title()}>
      {ctx.t(
        sameScenario(props.changes) ? (props.changes?.told ? "packageReview.sameHint" : "changes.unchanged")
        : !props.outcome.reported ? "packageReview.silentHint"
        : props.outcome.items.some((entry) => entry.status === "unchecked" && !isOffer(entry.item.findingId))
          ? "packageReview.uncheckedHint"
        : some("fixed") || some("unchecked") ? "packageReview.copyHint"
        : "packageReview.noneHint",
      )}
    </Headline>
  )
}

/** The main numbers of the result, before the fix and after it. A changed one is neither good nor bad, so it has no colour. */
function ReviewNumbers(props: { outcome: ReviewOutcome }) {
  const ctx = usePlugin<typeof definition>()
  const headingID = createUniqueId()

  const numbers = createMemo(() => {
    const { reported, totals = [], totalsMissing, totalsRead, totalsOld } = props.outcome
    const reason = totalsMissing?.trim()

    const missing = [
      totalsOld && ctx.t("packageReview.numbers.old"),
      totalsRead && ctx.t(totalsRead.after ? "packageReview.numbers.readBoth" : "packageReview.numbers.readBefore", { nodes: totalsRead.nodes.join(", ") }),
      reason && (totalsRead ? ctx.t("packageReview.numbers.said", { reason }) : reason),
    ].filter((line) => !!line)

    // A round that ended without its report may have changed the copy since these were read.
    if (!reported || (!totals.length && !missing.length)) return
    const changed = totals.filter(totalChanged)
    const kind = !totals.length ? "missing" : changed.length ? "changed" : "same"

    return { kind, missing, rows: [...changed, ...totals.filter((total) => !changed.includes(total))] } as const
  })

  return (
    <Show when={numbers()}>
      {(found) => (
        <section aria-labelledby={headingID} class="@container flex min-w-0 flex-col gap-1">
          <h4 id={headingID} class="min-w-0 text-13-regular font-[600] wrap-anywhere">{ctx.t(`packageReview.numbers.${found().kind}`)}</h4>
          <Show when={found().rows.length} fallback={
            <For each={found().missing}>{(line) => <p class="min-w-0 text-v2-text-text-muted wrap-anywhere">{line}</p>}</For>
          }>
            {/* The roles stay when a narrow card lays the rows out as pairs. */}
            <table role="table" aria-labelledby={headingID} class="w-full table-fixed border-collapse tabular-nums @max-md:block">
              <thead role="rowgroup" class="text-v2-text-text-muted @max-md:sr-only">
                <tr role="row">
                  <For each={["packageReview.numbers.name", "facts.before", "facts.after"] as const}>
                    {(name) => <th role="columnheader" scope="col" class="py-0.5 pe-3 text-start text-12-regular">{ctx.t(name)}</th>}
                  </For>
                </tr>
              </thead>
              <tbody role="rowgroup" class="@max-md:grid @max-md:gap-1">
                <For each={found().rows}>
                  {(total) => (
                    <tr role="row" class="align-top wrap-anywhere @max-md:grid @max-md:grid-cols-2"
                      classList={{ "text-v2-text-text-muted": !totalChanged(total) }}>
                      <th role="rowheader" scope="row" class="py-0.5 pe-3 text-start font-[440] @max-md:col-span-2 @max-md:pe-0">{total.name}</th>
                      <td role="cell" class="py-0.5 pe-3">
                        <PairLabel name="facts.before" />
                        {unbroken(total.before)}
                      </td>
                      <td role="cell" class="py-0.5" classList={{ "font-[600]": totalChanged(total) }}>
                        <PairLabel name="facts.after" />
                        {unbroken(total.after)}
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </Show>
        </section>
      )}
    </Show>
  )
}

/** The column's name beside the value, where a narrow card has no room for the header. */
function PairLabel(props: { name: "facts.before" | "facts.after" }) {
  const ctx = usePlugin<typeof definition>()

  return <span aria-hidden="true" class="me-1.5 hidden font-[440] text-v2-text-text-muted @max-md:inline">{ctx.t(props.name)}{" "}</span>
}

const tone = { fixed: "text-v2-state-fg-success", unchecked: "text-v2-state-fg-warning", failed: "text-v2-state-fg-danger" }

/** What came of everything that was sent, in the words the agent handed in. */
function ReviewResults(props: { outcome: ReviewOutcome; report: PackageReviewReport; running?: boolean; changes?: ShownReviewChanges }) {
  const ctx = usePlugin<typeof definition>()
  const headingID = createUniqueId()

  const compared = createMemo(() => props.changes?.review && shownChanges(props.changes.review))
  // Against an original that changed since: some of the differences are its own, and equal nodes prove nothing of a fix.
  const otherOriginal = () => !!compared()?.again && !!compared()?.original

  const rows = createMemo(() => {
    const review = compared()

    return review && nodeRows(review, ctx.t, ctx.locale.locale())
  })

  const split = createMemo(() => {
    const review = compared()
    const all = rows()

    return review && all && splitRows(all, { ...review, apart: props.changes?.apart }, props.report, props.outcome)
  })

  const others = (count: number) => ctx.t(otherOriginal() ? "packageReview.otherDifferences" : "packageReview.others", { count })

  // By ID: the conversation re-reads its messages while the agent works, and an opened line must stay open.
  const ids = () => props.outcome.items.map((entry) => entry.item.findingId)
  const findings = () => ids().filter((id) => !isOffer(id))
  const parts = () => offerFindingIds.filter((id) => ids().includes(id))
  const entry = (id: string) => props.outcome.items.find((entry) => entry.item.findingId === id)
  const published = (id: string) => props.report.findings.filter((finding) => finding.id === id)

  // What the nodes are called now; without the steps at hand, the list is what it was before: a promise. Blocks always are.
  const names = (finding: Finding) => {
    if (finding.id === groupBlocksFindingId) return props.running ? "" : ctx.t("packageReview.tidy.promisedBlocks")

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

  const result = (id: string) => {
    // Nothing is calculated for a name, so its result is not called checked.
    const words = { fixed: "packageReview.tidy.done", unchecked: "packageReview.tidy.partly", failed: "packageReview.status.failed" } as const

    return (
      <Show when={entry(id)?.status}
        fallback={props.running ? entry(id)?.item.approachLabel : ctx.t("packageReview.status.silent")}>
        {(status) => (
          <span class={tone[status()]}>
            {ctx.t(isOffer(id) ? words[status()] : `packageReview.status.${status()}`, { text: entry(id)?.text ?? "" })}
          </span>
        )}
      </Show>
    )
  }

  return (
    <>
      <Show when={props.changes?.deferred && split()}>
        <p role="note" class="min-w-0 text-12-regular text-v2-state-fg-warning wrap-anywhere">
          {ctx.t(props.changes?.told ? "packageReview.olderSettings" : "packageReview.olderChanges")}
        </p>
      </Show>
      <Show when={props.outcome.total}>
        <section aria-labelledby={headingID} class="flex min-w-0 flex-col">
          <h4 id={headingID} class="text-13-regular font-[600]">
            {ctx.t(props.running ? "packageReview.list.working" : "packageReview.list.sent", { count: props.outcome.total })}
          </h4>
          <ul class="min-w-0 divide-y divide-v2-border-border-muted">
            <For each={findings()}>
              {(id) => (
                <li data-finding-id={id} data-status={entry(id)?.status} class="min-w-0 py-2">
                  <Show when={props.running ? undefined : entry(id)}
                    fallback={<FindingLine findings={published(id)} title={published(id)[0]?.title ?? entry(id)?.item.title ?? ""} line={result(id)} />}>
                    {(sent) => (
                      <FindingResult finding={published(id)[0]} sent={sent()} result={result(id)}
                        rows={sameScenario(props.changes) && !props.changes?.apart.has(id) ? [] : split()?.findings.get(id)} others={!!split()?.rest.length} older={!!props.changes?.deferred || otherOriginal()} />
                    )}
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </section>
      </Show>
      <Show when={parts().length}>
        <div class={ownLine}>
          <FindingLine findings={parts().flatMap((id) => published(id))} title={ctx.t("packageReview.tidy.title")} names={names} line={
            <For each={parts()}>
              {(id) => (
                <div data-finding-id={id} data-status={entry(id)?.status}>
                  <Show when={parts().length > 1 && !props.running}>
                    {ctx.t(id === tidySchemeFindingId ? "packageReview.tidy.names" : "packageReview.tidy.gathered")}
                    {" · "}
                  </Show>
                  {result(id)}
                </div>
              )}
            </For>
          } />
        </div>
      </Show>
      <Show when={split()?.rest.length}>
        {(count) => (
          <Collapsible variant="ghost" class={ownLine}>
            <Disclosure label={others(count())} />
            <Collapsible.Content class="pt-1.5 ps-5 text-12-regular">
              <ul aria-label={others(count())} class="grid min-w-0 gap-2">
                <For each={split()?.rest}>{(row) => <ChangedNode row={row} />}</For>
              </ul>
            </Collapsible.Content>
          </Collapsible>
        )}
      </Show>
    </>
  )
}

/**
 * What came of one finding: the agent's words, and one press below them the settings from the two files and then the
 * facts of the review. A record without the words shows the first of the settings itself.
 */
function FindingResult(props: {
  finding?: Finding
  sent: ReviewOutcome["items"][number]
  result: JSX.Element
  /** Undefined when nothing is known of the nodes. */
  rows?: readonly ChangedRow[]
  /** The copy has edits that belong to no finding: this one may have been fixed with them. */
  others: boolean
  /** The rows are not of the copy and the package that it was made from as they are now. */
  older: boolean
}) {
  const ctx = usePlugin<typeof definition>()
  const titleID = createUniqueId()
  const changed = () => props.sent.status === "fixed" || props.sent.status === "unchecked"

  const words = () => {
    const before = props.sent.before?.trim()
    const after = props.sent.after?.trim()

    return changed() && before && after ? { before, after } : undefined
  }

  const lines = createMemo(() => {
    const rows = (props.rows ?? []).map((row) => ({ ...row, facts: row.facts.filter((fact) => !fact.same) }))

    return words() || props.sent.status === "failed" ? { shown: [], more: rows } : cutRows(rows, 3)
  })

  // The files answer for the agent. A finding about names asks for nothing but a name.
  const doubt = () => {
    if (!changed() || props.older || !props.rows || !sameSettings(props.rows)) return

    if (!props.rows.length) return props.others ? "packageReview.sameNodesOthers" : "packageReview.sameNodes"

    if (!props.finding || findingGroup(props.finding) !== "reading") return "packageReview.sameSettings"
  }

  const label = () => {
    const { shown, more } = lines()

    if (!more.length) return ctx.t("packageReview.details")

    if (shown.length) return ctx.t("packageReview.moreChanged")

    return more.length > 1
      ? ctx.t("packageReview.nodesChanged", { count: more.length })
      : ctx.t("packageReview.nodeChanged", { name: more[0]?.label ?? "" })
  }

  const nodes = (rows: readonly ChangedRow[]) => (
    <Show when={rows.length}>
      <ul class="grid min-w-0 gap-2 text-12-regular">
        <For each={rows}>{(row) => <ChangedNode row={row} open />}</For>
      </ul>
    </Show>
  )

  return (
    <Collapsible variant="ghost">
      <div class="flex min-w-0 flex-col gap-1">
        <p id={titleID} class="min-w-0 text-13-medium wrap-anywhere">{props.finding?.title ?? props.sent.item.title}</p>
        <div class="min-w-0 text-12-regular text-v2-text-text-muted wrap-anywhere">{props.result}</div>
        <Show when={words()}>
          {(said) => (
            <dl class="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
              <dt class="text-v2-text-text-muted">{ctx.t("facts.before")}</dt>
              <dd class="wrap-anywhere">{said().before}</dd>
              <dt class="text-v2-text-text-muted">{ctx.t("facts.after")}</dt>
              <dd class="wrap-anywhere">{said().after}</dd>
            </dl>
          )}
        </Show>
        <Show when={doubt()}>
          {(text) => <p class="min-w-0 text-12-regular text-v2-state-fg-warning wrap-anywhere">{ctx.t(text())}</p>}
        </Show>
        {nodes(lines().shown)}
        <Show when={props.finding || lines().more.length}>
          <Disclosure label={label()} describedBy={titleID} class="text-12-regular text-v2-text-text-muted" />
        </Show>
      </div>
      <FindingDetails findings={props.finding ? [props.finding] : []}>{nodes(lines().more)}</FindingDetails>
    </Collapsible>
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
    const approach = proposedApproach(finding())

    // Left as is, a question with one way to do it goes into the fix from here; with more, the person has to say which.
    if (finding().kind === "decision" && (chosen() || finding().approaches.filter((item) => !keeps(item)).length !== 1)) {
      // It waits in the line of questions above.
      if (chosen() && props.row.by === "agent" && (asked(finding()) || edit.state.asking === finding().id)) return

      return { label: ctx.t("packageReview.change"), run: () => edit.move((value) => askAgain(value, finding())) }
    }

    if (chosen())
      return { label: ctx.t("packageReview.drop"), run: () => edit.move((value) => chooseApproach(value, finding(), undefined)) }

    return approach && { label: ctx.t("packageReview.fixToo"), run: () => edit.move((value) => chooseApproach(value, finding(), approach.id)) }
  }

  return (
    <li data-finding-id={finding().id} class="min-w-0 py-2">
      <FindingLine findings={[finding()]} title={finding().title} line={line()} editor={props.editor} action={action()} />
    </li>
  )
}

/** Facts for whoever knows the package; for a finding in the fix, also another way to do it and a word of one's own. */
function FindingDetails(props: { findings: readonly Finding[]; editor?: Editor; names?(finding: Finding): string; children?: JSX.Element }) {
  const ctx = usePlugin<typeof definition>()

  const facts = (finding: Finding) =>
    props.names ? props.names(finding) : finding.id === groupBlocksFindingId ? "" : finding.evidence

  const chosen = (finding: Finding) => props.editor && getFindingSelection(props.editor.state, finding.id)
  // The parts of the offer are chosen together, share one note and have one way each: the first one speaks for all.
  const selection = () => props.findings.map(chosen)[0]

  const ways = () =>
    props.findings.slice(0, 1).flatMap((finding) => (finding.kind === "decision" ? [] : finding.approaches.filter((item) => !keeps(item))))

  return (
    <Collapsible.Content class="flex min-w-0 flex-col gap-2 pt-1.5 ps-5 text-12-regular">
      {props.children}
      <For each={props.findings}>
        {(finding) => (
          <>
            {/* The offer lists its nodes with their new names or by blocks. */}
            <Show when={finding.nodes.length && !isOffer(finding.id)}>
              <p class="min-w-0 text-v2-text-text-muted wrap-anywhere">
                {ctx.t("packageReview.nodes", { names: finding.nodes.map((node) => node.label).join(", ") })}
              </p>
            </Show>
            <Show when={facts(finding)}>
              {(text) => <p class="min-w-0 text-v2-text-text-muted wrap-anywhere whitespace-pre-line">{text()}</p>}
            </Show>
            <Show when={finding.id === groupBlocksFindingId}>
              <ul class="flex min-w-0 flex-col gap-1 text-v2-text-text-muted wrap-anywhere">
                <For each={blockList(finding)}>
                  {(block) => <li><span class="text-v2-text-text-base">{block.name}</span>{`: ${block.steps}`}</li>}
                </For>
              </ul>
            </Show>
            <For each={props.names ? [] : finding.approaches.filter((item) => !chosen(finding) || item.id === chosen(finding)?.approachId)}>
              {(item) => <p class="min-w-0 text-v2-text-text-muted wrap-anywhere">{`${item.label}: ${item.description}`}</p>}
            </For>
          </>
        )}
      </For>
      <Show when={selection() && props.editor}>
        {(editor) => (
          <>
            <Show when={ways().length > 1}>
              <div role="group" aria-label={ctx.t("packageReview.choice")} class="flex min-w-0 flex-wrap gap-1.5">
                <For each={ways()}>
                  {(item) => (
                    <Button size="small" variant={selection()?.approachId === item.id ? "contrast" : "outline"} class={chipClass}
                      aria-pressed={selection()?.approachId === item.id} disabled={editor().locked}
                      onClick={() => editor().update((value) =>
                        props.findings.reduce((next, finding) => chooseApproach(next, finding, item.id), value))}>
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
                editor().update((value) =>
                  props.findings.reduce((next, finding) => setFindingNote(next, finding.id, event.currentTarget.value), value))}
            />
          </>
        )}
      </Show>
    </Collapsible.Content>
  )
}
