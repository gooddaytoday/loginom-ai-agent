import { packageReviewPlanMarker, type PackageReviewPlan, type PackageReviewReport } from "@loginom-ai-agent/loginom-agent/package-review"
import { usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { SessionMessage } from "@opencode/schema/session-message"
import { Button } from "@opencode/ui/button"
import { Checkbox } from "@opencode/ui/checkbox"
import { Collapsible } from "@opencode/ui/collapsible"
import { Icon } from "@opencode/ui/icon"
import { uuid } from "@opencode/util/uuid"
import { createMemo, createSignal, createUniqueId, For, onCleanup, Show, type Signal } from "solid-js"
import type definition from "./index"
import {
  addCustomItem,
  buildReviewSubmission,
  canSubmitSelection,
  clearAllSelections,
  getFindingSelection,
  initialReviewSelectionState,
  isCustomFindingSelection,
  removeCustomItem,
  selectAllFindings,
  selectedCount,
  selectErrorFindings,
  setExecutionMode,
  setFindingApproach,
  setFindingNote,
  toggleFinding,
  updateCustomItem,
  type ReviewSelectionState,
} from "./package-review-machine"
import type { PackageSchemaNavigation } from "./package-schema/renderer"

// Owner decision base-skills-set: what the agent fixes, what the analyst decides, and notes.
const kinds = ["fix", "decision", "note"] as const
const modes = ["batch", "stepwise"] as const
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

  const grouped = createMemo(() => ({
    error: props.report.findings.filter((finding) => finding.category === "error"),
    structure: props.report.findings.filter((finding) => finding.category === "structure"),
    readability: props.report.findings.filter((finding) => finding.category === "readability"),
  }))
  const byKind = createMemo(() => ({
    fix: props.report.findings.filter((finding) => (finding.kind ?? "fix") === "fix"),
    decision: props.report.findings.filter((finding) => finding.kind === "decision"),
    note: props.report.findings.filter((finding) => finding.kind === "note"),
  }))
  const openSchema = () => props.openStoredSchema?.(props.session, props.report.packagePath)

  async function submit() {
    const selection = state()
    const pending = selection.submission

    if (submitted() || busy() || pending.kind === "sending" || !canSubmitSelection(selection)) return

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
      <header class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 id={headingID} class="min-w-0 text-14-medium wrap-anywhere">
          {ctx.t("packageReview.title", { name: props.report.packageName })}
        </h3>
        <Show when={!submitted()}>
          <span class="rounded-md border border-v2-border-border-muted px-2 py-0.5 text-12-regular text-v2-text-text-muted">
            {ctx.t("packageReview.readOnly")}
          </span>
        </Show>
      </header>

      <Show when={!submitted()}>
        <div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <p class="min-w-0 text-12-regular text-v2-text-text-muted wrap-anywhere">
            {ctx.t("packageReview.counts", {
              errors: grouped().error.length,
              structure: grouped().structure.length,
              readability: grouped().readability.length,
            })}
          </p>
          <Show when={props.openStoredSchema}>
            <Button size="small" variant="outline" icon="branch" class={chipClass} onClick={openSchema}>
              {ctx.t("packageReview.openSchema")}
            </Button>
          </Show>
        </div>
      </Show>

      <Show when={submitted()} fallback={
        <>
          <ReportOverview report={props.report} />
          <Show when={props.report.findings.length}>
            <div class="flex min-w-0 flex-wrap items-center gap-1.5">
              <Show when={grouped().error.length}>
                <Button
                  size="small"
                  variant="outline"
                  class={chipClass}
                  disabled={editor.locked}
                  onClick={() => editor.update((value) => selectErrorFindings(value, props.report))}
                >
                  {ctx.t("packageReview.selectErrors", { count: grouped().error.length })}
                </Button>
              </Show>
              <Button size="small" variant="outline" class={chipClass} disabled={editor.locked}
                onClick={() => editor.update((value) => selectAllFindings(value, props.report))}>
                {ctx.t("packageReview.selectAll")}
              </Button>
              <Show when={Object.keys(state().selected).length}>
                <Button size="small" variant="ghost" class={chipClass} disabled={editor.locked}
                  onClick={() => editor.update(clearAllSelections)}>
                  {ctx.t("packageReview.clear")}
                </Button>
              </Show>
            </div>
          </Show>
          <ReviewFindings grouped={byKind()} editor={editor} openSchema={props.openStoredSchema ? openSchema : undefined} />

          <div class="flex min-w-0 flex-col items-start gap-2 border-t border-v2-border-border-muted pt-3">
            <Show when={state().customItems.length}>
              <h4 class="text-13-medium">{ctx.t("packageReview.customItems")}</h4>
              <For each={state().customItems.map((item) => item.id)}>
                {(id) => (
                  <div class="flex w-full min-w-0 items-start gap-2">
                    <textarea
                      rows={2}
                      class={inputClass}
                      aria-label={ctx.t("packageReview.customItem")}
                      placeholder={ctx.t("packageReview.customItem")}
                      disabled={editor.locked}
                      value={state().customItems.find((item) => item.id === id)?.text ?? ""}
                      onInput={(event) => editor.update((value) => updateCustomItem(value, id, event.currentTarget.value))}
                    />
                    <Button size="small" variant="ghost" class="shrink-0" icon="trash"
                      aria-label={ctx.t("packageReview.removeCustom")} title={ctx.t("packageReview.removeCustom")}
                      disabled={editor.locked} onClick={() => editor.update((value) => removeCustomItem(value, id))}
                    />
                  </div>
                )}
              </For>
            </Show>
            <Button size="small" variant="ghost" class={chipClass} disabled={editor.locked}
              onClick={() => editor.update((value) => addCustomItem(value, uuid()))}>
              {ctx.t("packageReview.addCustom")}
            </Button>
          </div>

          <footer class="flex min-w-0 flex-col gap-2 border-t border-v2-border-border-muted pt-3">
            <div class="flex min-w-0 flex-wrap items-start justify-between gap-3">
              <div class="flex min-w-0 flex-col gap-1.5">
                <div role="group" aria-label={ctx.t("packageReview.mode")} class="flex min-w-0 flex-wrap gap-1.5">
                  <For each={modes}>
                    {(mode) => (
                      <Button size="small" variant={state().mode === mode ? "contrast" : "outline"}
                        class={chipClass} aria-pressed={state().mode === mode} disabled={editor.locked}
                        onClick={() => editor.update((value) => setExecutionMode(value, mode))}>
                        {ctx.t(`packageReview.mode.${mode}`)}
                      </Button>
                    )}
                  </For>
                </div>
                <p class="text-12-regular text-v2-text-text-muted wrap-anywhere">
                  {ctx.t(`packageReview.modeHint.${state().mode}`)}
                </p>
              </div>
              <Button
                size="small"
                variant="contrast"
                class={chipClass}
                disabled={busy() || editor.locked || !canSubmitSelection(state())}
                onClick={() => void submit()}
              >
                {ctx.t("packageReview.submit", { count: selectedCount(state()) })}
              </Button>
            </div>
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
          </footer>
        </>
      }>
        {(plan) => (
          <>
            <p role="status" class="min-w-0 text-v2-text-text-muted wrap-anywhere">
              {ctx.plural("packageReview.submitted", plan().selected.length + plan().customItems.length, {
                findings: plan().selected.length,
                custom: plan().customItems.length,
                mode: ctx.t(`packageReview.mode.${plan().mode}`),
              })}
            </p>
            <Collapsible variant="ghost">
              <Collapsible.Trigger class="group min-w-0 gap-1.5 text-start">
                <Icon name="outline-chevron-right" class="shrink-0 group-aria-expanded:rotate-90" />
                <span class="min-w-0 wrap-anywhere">{ctx.t("packageReview.showReport")}</span>
              </Collapsible.Trigger>
              <Collapsible.Content class="flex min-w-0 flex-col gap-3 pt-2">
                <ReportOverview report={props.report} />
                <ReviewFindings grouped={byKind()} openSchema={props.openStoredSchema ? openSchema : undefined} />
              </Collapsible.Content>
            </Collapsible>
          </>
        )}
      </Show>
    </section>
  )
}

function ReportOverview(props: { report: PackageReviewReport }) {
  const ctx = usePlugin<typeof definition>()

  return (
    <>
      <p class="min-w-0 wrap-anywhere whitespace-pre-line">{props.report.summary}</p>
      <Show when={props.report.exportsPresent.length}>
        <div class="flex min-w-0 items-start gap-2 rounded-md border border-v2-border-border-muted p-2 text-12-regular text-v2-text-text-muted">
          <Icon name="info" size="small" class="mt-0.5 shrink-0" />
          <div class="min-w-0 wrap-anywhere">
            <p class="text-12-medium">{ctx.t("packageReview.exports")}</p>
            <p>{props.report.exportsPresent.map((node) => node.label).join(", ")}</p>
          </div>
        </div>
      </Show>
    </>
  )
}

function ReviewFindings(props: {
  grouped: Record<(typeof kinds)[number], readonly Finding[]>
  editor?: Editor
  openSchema?: () => void
}) {
  const ctx = usePlugin<typeof definition>()
  const empty = () => kinds.every((kind) => props.grouped[kind].length === 0)

  return (
    <Show when={!empty()} fallback={<p class="text-v2-text-text-muted">{ctx.t("packageReview.noFindings")}</p>}>
      <For each={kinds}>
        {(kind) => (
          <Show when={props.grouped[kind].length}>
            <section class="flex min-w-0 flex-col gap-2">
              <h4 class="text-13-medium">{ctx.t(`packageReview.kind.${kind}`)}</h4>
              <ul class="min-w-0 divide-y divide-v2-border-border-muted rounded-md border border-v2-border-border-muted">
                <For each={props.grouped[kind]}>
                  {(finding) => <FindingRow finding={finding} editor={props.editor} openSchema={props.openSchema} />}
                </For>
              </ul>
            </section>
          </Show>
        )}
      </For>
    </Show>
  )
}

function FindingRow(props: { finding: Finding; editor?: Editor; openSchema?: () => void }) {
  const ctx = usePlugin<typeof definition>()
  const selection = () => props.editor && getFindingSelection(props.editor.state, props.finding.id)
  const single = () => props.finding.approaches.length === 1 ? props.finding.approaches[0] : undefined
  const approach = () => props.finding.approaches.find((item) => item.id === selection()?.approachId)
  const custom = () => isCustomFindingSelection(selection())
  const needsNote = () => custom() && !selection()?.note.trim()
  const noteHint = createUniqueId()
  const choose = (approachId: string, customMode?: false) =>
    props.editor?.update((value) => setFindingApproach(value, props.finding.id, approachId, customMode))

  return (
    <li data-finding-id={props.finding.id} class="flex min-w-0 flex-col gap-1.5 p-2.5">
      <div class="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
        <Show when={props.finding.kind !== "note" && props.editor} fallback={<span class="min-w-0 text-13-medium wrap-anywhere">{props.finding.title}</span>}>
          {(editor) => (
            <Checkbox appearance="compact" class="min-w-0 max-w-full"
              checked={!!selection()} disabled={editor().locked}
              onChange={() => editor().update((value) => toggleFinding(value, props.finding))}>
              <span class="text-13-medium wrap-anywhere">{props.finding.title}</span>
            </Checkbox>
          )}
        </Show>
        <span
          class="rounded px-1.5 text-12-regular"
          classList={{
            "bg-v2-state-bg-danger text-v2-state-fg-danger": props.finding.severity === "high",
            "bg-v2-state-bg-warning text-v2-state-fg-warning": props.finding.severity === "medium",
            "border border-v2-border-border-muted text-v2-text-text-muted": props.finding.severity === "low",
          }}
        >
          {ctx.t(`packageReview.severity.${props.finding.severity}`)}
        </span>
      </div>
      <Show when={props.finding.nodes.length}>
        <div class="flex min-w-0 flex-wrap items-center gap-1">
          <For each={props.finding.nodes}>
            {(node) => (
              <Show when={props.openSchema} fallback={
                <span class="min-w-0 max-w-full rounded-md border border-v2-border-border-muted px-2 py-0.5 text-12-regular text-v2-text-text-muted wrap-anywhere">
                  {node.label}
                </span>
              }>
                {(open) => (
                  <Button size="small" variant="outline" class={chipClass} onClick={() => open()()}>
                    {node.label}
                  </Button>
                )}
              </Show>
            )}
          </For>
        </div>
      </Show>
      <p class="min-w-0 text-12-regular text-v2-text-text-muted wrap-anywhere whitespace-pre-line">{props.finding.evidence}</p>

      <Show when={selection()}>
        {(selected) => (
          <div class="mt-1 flex min-w-0 flex-col gap-2 rounded-md bg-v2-background-bg-base p-2.5">
            <h5 class="text-13-medium">{ctx.t(props.finding.kind === "decision" ? "packageReview.answer" : "packageReview.how")}</h5>
            <Show when={single()} fallback={
              <>
                <div role="group" aria-label={ctx.t("packageReview.how")} class="flex min-w-0 flex-wrap gap-1.5">
                  <For each={props.finding.approaches}>
                    {(item) => {
                      const active = () => !custom() && selected().approachId === item.id

                      return (
                        <Button size="small" variant={active() ? "contrast" : "outline"}
                          class={chipClass} aria-pressed={active()} disabled={props.editor?.locked}
                          onClick={() => choose(item.id, false)}>
                          <span class="min-w-0 wrap-anywhere">
                            {item.label}
                            <Show when={item.recommended}>
                              <span class="ms-1.5 text-12-regular opacity-75">{ctx.t("packageReview.recommended")}</span>
                            </Show>
                          </span>
                        </Button>
                      )
                    }}
                  </For>
                  <Button size="small" variant={custom() ? "contrast" : "outline"}
                    class={chipClass} aria-pressed={custom()} disabled={props.editor?.locked} onClick={() => choose("custom")}>
                    {ctx.t("packageReview.custom")}
                  </Button>
                </div>
                <Show when={!custom() && approach()?.description}>
                  {(description) => <p class="text-v2-text-text-muted wrap-anywhere">{description()}</p>}
                </Show>
              </>
            }>
              {(item) => (
                <>
                  <p class="text-v2-text-text-muted wrap-anywhere">
                    {ctx.t("packageReview.agentPlan", { label: item().label, description: item().description })}
                  </p>
                  <Button size="small" variant={custom() ? "contrast" : "outline"} aria-pressed={custom()}
                    class={`${chipClass} self-start`} disabled={props.editor?.locked}
                    onClick={() => custom() ? choose(item().id, false) : choose("custom")}>
                    {ctx.t("packageReview.useCustom")}
                  </Button>
                </>
              )}
            </Show>
            <label class="flex min-w-0 flex-col gap-1">
              <span class="text-12-regular text-v2-text-text-muted">
                {ctx.t(custom() ? "packageReview.custom" : "packageReview.note")}
              </span>
              <textarea
                rows={2}
                class={inputClass}
                placeholder={ctx.t(custom() ? "packageReview.customNote" : "packageReview.note")}
                aria-required={custom()}
                aria-invalid={needsNote() || undefined}
                aria-describedby={needsNote() ? noteHint : undefined}
                disabled={props.editor?.locked}
                value={selected().note}
                onInput={(event) =>
                  props.editor?.update((value) => setFindingNote(value, props.finding.id, event.currentTarget.value))}
              />
            </label>
            <Show when={needsNote()}>
              <p id={noteHint} class="text-12-regular text-v2-text-text-muted">{ctx.t("packageReview.customRequired")}</p>
            </Show>
          </div>
        )}
      </Show>
    </li>
  )
}
