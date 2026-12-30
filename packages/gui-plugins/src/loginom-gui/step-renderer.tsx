import { Menu } from "@opencode/ui/menu"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Spinner } from "@opencode/ui/spinner"
import { Option, Predicate } from "effect"
import { createMemo, createResource, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js"
import { createKeyed, usePlugin, type Plugin } from "@opencode/plugin/gui"
import { builtinContext, ToolRenderer, type ToolRendererProps } from "@opencode/plugin/gui/builtin"
import { GraphNotices, readManualEdits } from "./graph-notices"
import { copyErrorText, copyText, readPackageCopy, reportUnavailableCopy, samePackage } from "./copy"
import { ExportCard } from "./export-card"
import { confirmedExport } from "./export-receipt"
import { readStepNode, type StepNode } from "./package-schema/contract"
import type definition from "./index"
import { stepActivity } from "./step-activity"
import { decodeNodeOutput } from "./node-output"
import type setupPackageSchema from "./package-schema/renderer"
import { NodeOutputPort } from "./node-output-view"
import type { createStepProtection } from "./step-busy"
import {
  busySnapshot,
  completedUpload,
  decodeFacts,
  decodeProgress,
  failureCode,
  failureReason,
  failureTitle,
  hostFailureTitle,
  loginomStepPhrase,
  nativeFailure,
  readableMessage,
  rowsPhrase,
  tableRows,
  verifiedFailureNode,
  stepDetails,
  stepErrorCopy,
  uploadPhrase,
} from "./step-phrase"
import { projectSteps } from "./step-timeline"


type OpenNode = ReturnType<typeof setupPackageSchema>["openNode"]

export type StepConfirmation = (sessionKey: string, id: string) => boolean

type OutputSelection = {
  current(turn: string): string | undefined
  toggle(turn: string, port: string): void
}

function hostErrorCode(metadata: ToolRendererProps["metadata"]) {
  const code = metadata.loginomHostError

  if (Predicate.isString(code)) return code
}

export function registerSteps(
  ctx: Parameters<Plugin.Setup<typeof definition>>[0],
  protection: ReturnType<typeof createStepProtection>,
  confirmed: StepConfirmation,
  packageSchema: ReturnType<typeof setupPackageSchema>,
  windowInSight: (sessionID: string) => boolean,
) {
  const timeline = builtinContext(ctx).timeline
  const isProtectedMetadata = (metadata: ToolRendererProps["metadata"]) => protection.row()?.metadata === metadata

  const isHostFailure = (metadata: ToolRendererProps["metadata"]) =>
    Boolean(hostFailureTitle(ctx, hostErrorCode(metadata)))

  function isProtected(call: ToolRendererProps["call"]) {
    const row = protection.row()

    return row !== undefined && call?.messageID === row.messageID && call.toolCallID === row.toolCallID
  }

  const [openPorts, setOpenPorts] = createSignal(new Map<string, string>())
  createKeyed(
    () => ctx.sessions.current()?.visit,
    () => setOpenPorts(new Map()),
  )

  const selection: OutputSelection = {
    current: (turn) => openPorts().get(turn),
    toggle: (turn, port) => {
      const next = new Map(openPorts())

      if (next.get(turn) === port) next.delete(turn)
      else next.set(turn, port)
      setOpenPorts(next)
    },
  }

  ctx.add(ToolRenderer, {
    tool: "loginom_*",
    get title() {
      return ctx.t("step.label")
    },
    separate: true,
    project: projectSteps,
    activity: (call) => stepActivity(ctx, call),
    matches: (status, metadata, stopped) =>
      (status === "completed" && metadata.loginomWindowRestarted === true) ||
      isProtectedMetadata(metadata) ||
      (status === "error" && (isHostFailure(metadata) || isPlanningRefusal(metadata))) ||
      Option.isSome(decodeFacts(metadata.loginom)) ||
      Option.isSome(readStepNode(metadata)) ||
      ((stopped || status === "running" || status === "streaming") &&
        (busySnapshot(metadata.loginom) !== undefined || Option.isSome(decodeProgress(metadata.loginomStep)))),
    handlesFailure: (metadata) => {
      const facts = Option.getOrUndefined(decodeFacts(metadata.loginom))

      return (
        isProtectedMetadata(metadata) ||
        isHostFailure(metadata) ||
        isPlanningRefusal(metadata) ||
        Boolean(completedUpload(facts) || failureCode(facts?.error?.code) || failureReason(ctx, facts))
      )
    },
    renderBeforeError: (props) => (
      <GraphNotices
        ctx={ctx}
        metadata={props.metadata}
        detailed={timeline.detail() === "detailed"}
        canInspect
        schema={packageSchema}
      />
    ),
    render: (props) => (
      <Show when={!isPlanningRefusal(props.metadata)} fallback={<PlanningRefusal />}>
        <Step
          {...props}
          confirmed={confirmed}
          packageSchema={packageSchema}
          selection={selection}
          // A warning not to touch the scenario means something only while the person can see it.
          showProtection={isProtected(props.call) && windowInSight(ctx.sessions.current()?.id ?? "")}
        />
      </Show>
    ),
  })
}

function StepActions(props: { node: StepNode; openNode: OpenNode; sessionKey?: string; showMenu: boolean; onSchema: boolean }) {
  const ctx = usePlugin<typeof definition>()
  const [request, setRequest] = createSignal<{ serverID: string; sessionID: string; directory: string }>()
  const [path] = createResource(request, (location) => readPackageCopy(ctx, location))

  const copy = () => {
    if (path.loading) return
    const current = path()

    if (current && current !== "workspaceUnavailable" && samePackage(current, props.node)) return current
  }

  const copyPackage = async () => {
    const location = request()
    const session = ctx.sessions.current()
    const node = props.node

    if (
      !location ||
      !session ||
      session.id !== location.sessionID ||
      session.server.id !== location.serverID ||
      session.directory !== location.directory ||
      !copy()
    )
      return

    const fresh = await readPackageCopy(ctx, location)

    if (ctx.sessions.current() !== session || props.node !== node) return

    if (fresh && fresh !== "workspaceUnavailable" && samePackage(fresh, node)) await copyText(ctx, fresh.path)
    else reportUnavailableCopy(ctx, fresh)
  }

  const copyBadge = () => {
    if (path.loading) return ctx.t("copy.loading")

    if (path() === "workspaceUnavailable") return ctx.t("target.workspaceUnavailable")

    if (copy()?.lastSave) return ctx.t("copy.lastSave")
  }

  const showNode = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    const session = ctx.sessions.current()

    if (session && (!props.sessionKey || session.key === props.sessionKey))
      props.openNode(session, props.node)
  }

  return (
    <>
      <Show when={props.onSchema}>
        <Button type="button" size="small" variant="ghost" data-loginom-schema-opener onClick={showNode}>
          {ctx.t("showOnSchema")}
        </Button>
      </Show>
      <Show when={props.showMenu}>
        <Menu
          modal={false}
          placement="bottom-end"
          onOpenChange={(open) => {
            const session = open && ctx.sessions.current()
            setRequest(
              session ? { serverID: session.server.id, sessionID: session.id, directory: session.directory } : undefined,
            )
          }}
        >
          <Menu.Trigger as={Button} size="small" variant="ghost" aria-label={ctx.t("step.actions")}>
            <Icon name="outline-dots" size="small" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content>
              <Menu.Item
                disabled={!copy()}
                badge={copyBadge()}
                onSelect={() => void copyPackage()}
              >
                {ctx.t("copy.path")}
              </Menu.Item>
              <Menu.Item
                disabled={!props.node.label}
                onSelect={() => {
                  const name = props.node.label

                  if (name) void copyText(ctx, name)
                }}
              >
                {ctx.t("copy.node")}
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu>
      </Show>
    </>
  )
}

/** The mode the person chose keeps the work for later: nothing went wrong, and no setting is to blame. */
const isPlanningRefusal = (metadata: ToolRendererProps["metadata"]) => metadata.permissionRefusal === "planning"

function PlanningRefusal() {
  const ctx = usePlugin<typeof definition>()

  return (
    <p class="flex items-center gap-2 text-13-regular leading-5 text-v2-text-text-muted">
      <Icon name="circle-ban-sign" size="small" class="shrink-0" />
      {ctx.t("planning.refused")}
    </p>
  )
}

function Step(
  props: ToolRendererProps & {
    confirmed: StepConfirmation
    packageSchema: ReturnType<typeof setupPackageSchema>
    selection: OutputSelection
    showProtection: boolean
  },
) {
  const ctx = usePlugin<typeof definition>()
  const timeline = builtinContext(ctx).timeline
  const outcome = createMemo(() => decodeFacts(props.metadata.loginom))
  const facts = () => Option.getOrUndefined(outcome())
  const windowRestarted = () => props.status === "completed" && props.metadata.loginomWindowRestarted === true
  const native = createMemo(() => nativeFailure(facts()))

  const upload = () => completedUpload(facts())
  const uploadIsPrimary = () => facts()?.kind === "upload"

  const node = createMemo(() => Option.getOrUndefined(readStepNode(props.metadata)))
  const output = createMemo(() => decodeNodeOutput(props.metadata.loginom))
  const ports = createMemo(() => output()?.ports.filter((port) => port.details) ?? [])

  const counters = createMemo(() => {
    const receipt = output()

    if (!receipt) return []

    return [
      ...receipt.ports.filter((port) => !port.details),
      ...receipt.reads.filter((read) => !receipt.ports.some((port) => port.guid === read.portGuid)),
    ]
  })

  const rowID = createUniqueId()
  const turnID = () => props.call?.turnID ?? rowID

  const failed = () =>
    !props.stopped &&
    (upload()?.issue === "open_unconfirmed" ||
      (facts()?.state === "settled" && facts()?.status !== undefined && facts()?.status !== "SUCCEEDED") ||
      (upload()?.issue !== "response_budget" && (props.status === "error" || props.metadata.isError === true)))

  const errorCopy = () => failed() ? stepErrorCopy(ctx, facts(), hostErrorCode(props.metadata)) : undefined

  const nodeOnSchema = createMemo(() => {
    if (!failed()) return node()
    const target = verifiedFailureNode(native())

    if (target && props.packageSchema.canOpen(props.sessionKey, target)) return target
  })

  const running = () => !props.stopped && !failed() && (props.status === "streaming" || props.status === "running")

  const receipt = createMemo(() => (failed() ? undefined : confirmedExport(props.tool, props.status, props.metadata)))

  const progress = createMemo(() =>
    running() ? Option.getOrUndefined(decodeProgress(props.metadata.loginomStep)) : undefined,
  )

  const [showSpinner, setShowSpinner] = createSignal(false)
  const [now, setNow] = createSignal(Date.now())
  createKeyed(running, () => {
    const timer = setTimeout(() => setShowSpinner(true), 1000)
    onCleanup(() => clearTimeout(timer))
  })

  createKeyed(
    () => progress()?.startedAt,
    () => {
      const tick = () => setNow(Date.now())

      tick()
      const timer = setInterval(tick, 1000)
      onCleanup(() => clearInterval(timer))
    },
  )

  const duration = (since: number) => {
    const seconds = Math.max(0, Math.floor((now() - since) / 1000))

    return seconds < 60
      ? ctx.t("duration.seconds", { seconds })
      : ctx.t("duration.minutes", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
  }

  const title = () => {
    if (props.stopped) return ctx.t("step.stopped")

    if (failed()) {
      if (props.tool === "loginom_dock_prepare" && props.input.copy_for_edit === true &&
        facts()?.step?.reason === "unknown_write") return ctx.t("failure.copyCheckRequired")

      if (upload()?.issue === "open_unconfirmed") return ctx.t("failure.packageOpenUnconfirmed")

      const failure = native()

      const message = failure && readableMessage(failure.message)

      if (failure && message) return ctx.t(`failure.${failure.kind}`, { message })

      return hostFailureTitle(ctx, hostErrorCode(props.metadata)) ?? failureTitle(ctx, facts())
    }

    if (receipt()) return ctx.t("export.step")

    if (!running()) {
      if (windowRestarted() && !facts()) return ctx.t("step.windowRestarted")

      const phrase = loginomStepPhrase(ctx, outcome(), {
        pending: props.metadata.loginomPending === true,
      })

      if (phrase !== ctx.t("step.done")) return phrase

      // The call's own input often says more than "a step was done".
      const said = stepActivity(ctx, { tool: props.tool, input: props.input, metadata: props.metadata, running: false })

      return said && !said.minor ? said.text : phrase
    }

    const step = progress()

    if (!step) return ctx.t("step.running")

    if (step.phase === "waiting" || step.stalledSince !== null) {
      const since = Math.max(step.startedAt, step.lastReplyAt ?? step.startedAt)

      return ctx.t("phase.waiting", { duration: duration(since) })
    }

    return ctx.t(`phase.${step.phase}`)
  }

  const shownPorts = createMemo(() => new Set(ports().map((port) => port.guid)))

  const details = createMemo(() => {
    const values = stepDetails(ctx, facts(), shownPorts(), Boolean(readManualEdits(props.metadata.loginom)))
    const substep = progress()?.substep

    return substep ? [...values, ctx.t("phase.fields", substep)] : values
  })

  // Outside the detailed view a table's size is the end of the step's own line.
  const size = () => {
    if (detailed()) return []

    const rows = tableRows([...ports(), ...counters()])

    return rows === undefined ? [] : [rowsPhrase(ctx, ctx.locale.locale(), rows)]
  }

  // Rows to look at, or the person's own edits to follow to their nodes.
  const viewable = () => ports().length > 0 || (readManualEdits(props.metadata.loginom)?.edits.length ?? 0) > 0
  const tablePrefix = () => JSON.stringify([props.call?.messageID, props.call?.toolCallID ?? rowID]).slice(0, -1)
  const tableID = (port: string) => JSON.stringify([props.call?.messageID, props.call?.toolCallID ?? rowID, port])

  const id = createUniqueId()
  const [localOpen, setLocalOpen] = createSignal(false)
  const detailed = () => timeline.detail() === "detailed"
  const open = () => detailed() || (props.open ?? localOpen())

  const icon = () => {
    if (props.stopped) return "stop"

    return failed() ? "outline-hexagonal-warning" : "check"
  }

  return (
    <div class="min-w-0 text-13-regular text-v2-text-text-muted">
      <GraphNotices
        ctx={ctx}
        metadata={props.metadata}
        detailed={open()}
        canInspect={!running()}
        schema={props.packageSchema}
      />
      <Show
        when={props.metadata.loginomUploadRepeated !== true && (running() || props.stopped || failed() || !uploadIsPrimary())
          ? upload()
          : undefined}
      >
        {(receipt) => (
          <div class="flex min-w-0 items-start gap-2">
            <span class="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
              <Icon name="check" size="small" />
            </span>
            <span class="min-w-0 break-words leading-5">{uploadPhrase(ctx, receipt())}</span>
          </div>
        )}
      </Show>
      <div class="group/step flex min-w-0 items-start gap-2">
        <span class="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
          <Show when={running()} fallback={<Icon name={icon()} size="small" />}>
            <Show when={showSpinner() || progress()}>
              <Spinner width={14} height={14} />
            </Show>
          </Show>
        </span>
        <span
          class="min-w-0 break-words leading-5"
          data-loginom-step-outcome={facts()?.step?.outcome}
          classList={{ "text-v2-text-text-base": failed() }}
          role={running() ? "status" : undefined}
          aria-live={running() ? "off" : undefined}
        >
          {[title(), ...size()].join(" · ")}
        </span>
        <Show when={progress()}>
          {(step) => (
            <span class="shrink-0 leading-5">{ctx.t("phase.elapsed", { duration: duration(step().startedAt) })}</span>
          )}
        </Show>
        <Show when={!detailed() && (details().length > 0 || viewable())}>
          <button
            type="button"
            class="flex size-5 shrink-0 items-center justify-center rounded leading-5 hover:bg-v2-overlay-simple-overlay-hover max-sm:min-h-6 max-sm:min-w-6"
            classList={{
              "opacity-0 group-hover/step:opacity-100 group-focus-within/step:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100":
                !viewable(),
            }}
            aria-label={ctx.t("detail.more")}
            aria-controls={id}
            aria-expanded={open()}
            onClick={() => {
              const next = !open()
              setLocalOpen(next)
              const first = ports()[0]

              // The rows are what a person opens the step for, so the first table comes opened.
              if (next && first && !props.selection.current(turnID())?.startsWith(tablePrefix()))
                props.selection.toggle(turnID(), tableID(first.guid))
              props.onOpenChange?.(next)
            }}
          >
            <Icon name="outline-chevron-right" size="small" classList={{ "rotate-90": open() }} aria-hidden="true" />
          </button>
        </Show>
        <div class="flex shrink-0 items-center gap-1 opacity-0 group-hover/step:opacity-100 group-focus-within/step:opacity-100 has-[[aria-expanded=true]]:opacity-100 [@media(hover:none)]:opacity-100">
        <Show when={nodeOnSchema()}>
          {(current) => (
            <StepActions
              node={current()}
              openNode={props.packageSchema.openNode}
              sessionKey={props.sessionKey}
              showMenu={!failed()}
              onSchema={props.packageSchema.canOpen(props.sessionKey, current())}
            />
          )}
        </Show>
        </div>
      </div>
      <Show when={errorCopy()}>
        {(text) => (
          <Button type="button" size="small" variant="ghost" class="ms-7" onClick={() => void copyErrorText(ctx, text())}>
            {ctx.t("failure.copy")}
          </Button>
        )}
      </Show>
      <Show when={props.showProtection}>
        <p
          class="flex items-start gap-2 ps-7 pt-1"
          role="status"
        >
          <Icon
            name="outline-hexagonal-warning"
            size="small"
            class="mt-0.5 shrink-0 text-v2-state-fg-warning"
            aria-hidden="true"
          />
          {ctx.t("phase.protected")}
        </p>
      </Show>
      <Show when={(progress()?.stalledSince ?? null) !== null}>
        <p role="status" class="ps-7 font-medium text-v2-text-text-base">
          {ctx.t("phase.stalled")}
        </p>
      </Show>
      <ul id={id} hidden={!open() || details().length === 0} class="min-w-0 break-words ps-7 text-v2-text-text-faint">
        <For each={details()}>{(detail) => <li>{detail}</li>}</For>
      </ul>
      <Show when={windowRestarted() && facts()}>
        <p role="status" class="ps-7">{ctx.t("step.windowRestarted")}</p>
      </Show>
      <Show when={props.sessionKey && props.id && props.confirmed(props.sessionKey, props.id)}>
        <p role="status" class="ps-7">
          {ctx.t("failure.retried")}
        </p>
      </Show>
      <Show when={receipt()}>
        {(file) => (
          <ExportCard
            receipt={file()}
            sessionKey={props.sessionKey}
          />
        )}
      </Show>
      <Show when={open() && output()}>
        {(receipt) => (
          <For each={ports()}>
            {(port) => {
              const id = () => tableID(port.guid)

              return (
                <NodeOutputPort
                  output={receipt()}
                  port={port}
                  call={props.call}
                  open={props.selection.current(turnID()) === id()}
                  onToggle={() => props.selection.toggle(turnID(), id())}
                />
              )
            }}
          </For>
        )}
      </Show>
      <Show when={detailed() && !open()}>
        <For each={counters()}>
          {(counter) => <div class="min-w-0 ps-7 leading-5">{ctx.plural("output.rows", counter.rowCount)}</div>}
        </For>
      </Show>
    </div>
  )
}
