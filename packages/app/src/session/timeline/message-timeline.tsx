import { useModels } from "@/providers/models/models"
import { useServerSDK } from "@/runtime/server/client"
import { ModelRetry, ModelStop, readModelContinuation, stopReason } from "./model-stop"
import { MODEL_STOP_ACTION_TIMEOUT_MS } from "./model-stop-machine"
import { sameModel } from "../free-limit-reset"
import { modelConnectionRestricted, useSessionConfig } from "../config"
import { createEffect, createMemo, createSignal, onCleanup, For, Match, Show, Switch, type Accessor, type JSX } from "solid-js"
import { Predicate, Schema } from "effect"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { abort } from "@opencode/util/abort"
import { createAnimatedPresence } from "@/runtime/animated-presence"
import type { ModelRef, SessionMessageAgentSelected, SessionMessageAssistant, SessionMessageUser } from "@opencode/client/promise"
import type { SessionUserActions } from "@opencode/session-ui/actions"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Menu } from "@opencode/ui/menu"
import { InlineInput } from "@opencode/ui/inline-input"
import { Keybind } from "@opencode/ui/keybind"
import { TextShimmer } from "@opencode/ui/text-shimmer"
import type { BackgroundTask, MountedSession, SessionScreen } from "@opencode/plugin/gui"
import { TurnResultRenderer } from "@opencode/plugin/gui/builtin"
import { usePluginHost } from "@/runtime/plugin/host"
import { Contribution, PluginSlot } from "@/runtime/plugin/render"
import { useLanguage } from "@/runtime/i18n/language"
import { useSettings } from "@/settings/model"
import { useServer } from "@/runtime/server/current"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { Persistence } from "@/runtime/persistence/schema"
import { useLocation } from "@solidjs/router"
import { useWorkspaceLocation } from "@/workspaces/location"
import { Timeline, type TimelineRow } from "@opencode/session-ui/timeline/projection"
import { createSessionTimelineRowRenderer } from "@opencode/session-ui/timeline/row"
import { createNextTimelineRowRenderer, laneGap, StatusLane, timelineStatus } from "@opencode/session-ui/timeline-next"
import { getReadyMarkdown, preloadMarkdown } from "@opencode/session-ui/markdown-cache"
import { createTimelineController, type TimelineController, type TimelineSessionSource } from "./controller"
import type { TimelineFollow } from "./follow"
import { createTimelineVirtualizer, type TimelineRouteReveal } from "./virtualizer"
import { createTurnPresentation, TurnPresentationRow, type TurnDisclosure } from "./turn-presentation"
import { createSelectedEffect } from "./selected-effect"
import { containsDirectory } from "@opencode/util/path"
import { isWorkspaceDirectory } from "@/workspaces/paths"
import { parseCommentNote, readPromptPresentation, readShownText } from "@/composer/comment-note"
import { parseVoiceDelegation } from "./voice-delegation"
import { isPlanAnswer, planner, planOf, waitingPlan } from "@/composer/planning"
import { PlanAnswer } from "./plan-answer"
import { useCommand } from "@/shell/commands/command"
import { usePluginScoped } from "@/runtime/plugin/commands"
import { hiddenConversation, useManagedNavigationConnection } from "@/runtime/plugin/navigation"
import {
  SessionAncestorTrail,
  SessionHeaderLayout,
  SessionLocation,
  SessionTitleHeader,
} from "../session-identity-header"
import { SessionHeaderSpacer } from "@/session/header/session-header"
import { SessionHeaderGap } from "@/session/header/drag-area"
import { SessionWorkingIndicator } from "@/session/header/session-working-indicator"

type BlockingTask = { type: "shell"; partID: string; id?: string; label?: string; started: number }

type SessionBackground = {
  blocking: Accessor<BlockingTask[]>
  tasks: Accessor<readonly BackgroundTask[]>
  move: () => Promise<void>
}

export function BackgroundMoveHint(props: { keybind?: string[]; onMove?: () => void }) {
  const language = useLanguage()
  const command = useCommand()
  const keys = () => props.keybind ?? command.keybindParts("session.background")
  const keybind = () => props.keybind?.join("+") ?? command.keybind("session.background")

  return (
    <Button
      data-component="session-background-hint"
      type="button"
      variant="ghost-faint"
      size="small"
      class="max-w-full"
      aria-label={language.t("session.background.moveInline", { keybind: keybind() })}
      onClick={() => props.onMove?.()}
    >
      <span class="min-w-0 truncate">{language.t("session.background.moveRunning")}</span>
      <Keybind keys={keys()} variant="neutral" />
    </Button>
  )
}

type MessageTimelineProps = {
  hideHeader?: boolean
  /** Hands the header's empty gap to the pane's window drag area. */
  registerHeaderGap?: (gap: HTMLElement) => () => void
  active?: boolean
  session: TimelineSessionSource
  view: MountedSession
  screen: SessionScreen
  background: SessionBackground
  actions?: SessionUserActions
  scroll: { overflow: boolean; jump: boolean }
  onResumeScroll: (behavior?: ScrollBehavior) => void
  setScrollRef: (el: HTMLDivElement | undefined) => void
  onScheduleScrollState: (el: HTMLDivElement) => void
  follow: TimelineFollow
  onUserScroll: (target?: EventTarget | null) => void
  onHistoryScroll: () => void
  centered: boolean
  reserveReviewToggle: boolean
  onContentResize: () => void
  bottomInset?: number
  setVisibleRef?: (el: HTMLDivElement | undefined) => void
  anchor: (id: string) => string
  setRevealMessage?: (fn: (id: string, partID?: string) => void) => void
  setScrollToEnd?: (fn: (behavior?: ScrollBehavior) => void) => void
  setPage?: (fn: (direction: 1 | -1) => void) => void
  reveal?: TimelineRouteReveal
  search?: JSX.Element
  footer?: JSX.Element
}

const TurnDisclosureSchema = Persistence.struct({ open: Persistence.array(Schema.String) })

export function MessageTimeline(props: MessageTimelineProps) {
  const settings = useSettings()
  const server = useServerSDK()

  const [state, setState] = persisted(
    Persist.serverScoped(server.scope, props.view.directory, props.session.identity.sessionID(), "turn-disclosure"),
    TurnDisclosureSchema,
    { open: [] },
  )

  const turnDisclosure: TurnDisclosure = {
    open: (id) => state.open.includes(id),
    setOpen: (id, open) =>
      setState("open", (ids) => (open ? [...new Set([...ids, id])] : ids.filter((item) => item !== id))),
  }

  // The New timeline experiment builds its own projection and rows, so turning it on or off mounts the timeline again.
  return (
    <Show
      when={settings.general.newTimeline()}
      fallback={<MountedTimeline {...props} next={false} turnDisclosure={turnDisclosure} />}
    >
      <MountedTimeline {...props} next turnDisclosure={turnDisclosure} />
    </Show>
  )
}

function MountedTimeline(props: MessageTimelineProps & { next: boolean; turnDisclosure: TurnDisclosure }) {
  const controller = createTimelineController({
    session: props.session,
    active: () => props.active !== false,
    next: props.next,
  })

  const tail = props.follow.following() ? controller.data.projection.rows().at(-1) : undefined

  if (tail?._tag === "AssistantPart" && tail.group.type === "part") {
    const message = controller.data.projection.messageByID().get(tail.group.ref.messageID)

    if (message?.type === "assistant" && message.time.completed !== undefined) {
      const content = Timeline.resolveContent(message, tail.group.ref.partID)

      // Start the required worker job while the rest of the selected view is constructed.
      if (content?.type === "text" && content.text.trim()) {
        const preload = new AbortController()
        onCleanup(() => abort(preload))
        void preloadMarkdown(content.text, tail.group.ref.partID, preload.signal).catch(() => undefined)
      }
    }
  }

  return <MessageTimelineView {...props} data={controller.data} action={controller.action} title={controller.title} />
}

function MessageTimelineView(
  props: MessageTimelineProps & {
    next: boolean
    turnDisclosure: TurnDisclosure
    data: TimelineController["data"]
    action: TimelineController["action"]
    title: TimelineController["title"]
  },
) {
  const language = useLanguage()
  const command = useCommand()
  const pluginScoped = usePluginScoped()
  const server = useServer()
  const { data, freeModelLimits } = server.ctx
  const sdk = useWorkspaceLocation()
  const sessionID = props.data.sessionID
  const sessionStatus = props.data.status
  const parentID = props.data.parentID
  const parentTitle = props.data.parentTitle
  const childTitle = props.data.childTitle

  const turns = createTurnPresentation(
    props.data.projection,
    props.turnDisclosure,
    props.data.timelineDetail,
    props.session.data,
    () => props.view.key,
    props.data.pendingInputIDs,
  )

  const projection = turns.projection
  const sessionDirectory = createMemo(() => props.session.data.info()?.location.directory ?? sdk().directory)

  const project = createMemo(() => {
    const session = props.session.data.info()
    const projects = server.ctx.sync.data.project

    return session
      ? server.ctx.projects.forSession(session)
      : projects.find((item) => containsDirectory(item.worktree, sessionDirectory()))
  })

  const workspaceSession = createMemo(() => isWorkspaceDirectory(project(), sessionDirectory()))

  const standalone = () => {
    const session = props.session.data.info()

    return !!managedConnection() && !!session && hiddenConversation(server.ctx, session)
  }

  const headerProject = createMemo(() => {
    const session = props.session.data.info()

    if (!session) return

    return server.ctx.projects.forSession(session)
  })

  createSelectedEffect(
    project,
    () => props.active !== false,
    (project) => {
      const directory = project?.worktree

      if (!directory) return
      void data.location.vcs.sync({ directory }).catch(() => undefined)
    },
  )
  const turnPadding = () => "px-4 md:px-6"
  const showHeader = createMemo(() => !props.hideHeader && (props.data.showHeader() || workspaceSession()))
  const messageByID = projection.messageByID
  const [extraHeaderHeight, setExtraHeaderHeight] = createSignal(0)

  const managedConnection = useManagedNavigationConnection()
  const location = useLocation()
  const virtualized = createTimelineVirtualizer({
    landsOnAnswer: () => !!managedConnection(),
    linked: () => !!location.hash,
    active: () => props.active !== false,
    sessionKey: () => `${server.key}/${sessionID()}`,
    // Each timeline measures and opens its own rows, so they keep separate caches.
    presentationKey: () => `${props.next ? "next:" : ""}${JSON.stringify(props.data.timelineDetail())}`,
    keepsDisclosure: props.next,
    projection,
    revealActivity: projection.revealActivity,
    working: () => sessionStatus().type !== "idle",
    keepToolVisible: turns.keepToolVisible,
    showHeader,
    extraHeaderHeight,
    follow: props.follow,
    scroll: () => props.scroll,
    onResumeScroll: props.onResumeScroll,
    setScrollRef: props.setScrollRef,
    onContentResize: props.onContentResize,
    bottomInset: () => props.bottomInset ?? 0,
    setVisibleRef: props.setVisibleRef,
    onScheduleScrollState: props.onScheduleScrollState,
    onUserScroll: props.onUserScroll,
    onHistoryScroll: props.onHistoryScroll,
    canRenderImmediately: (row, disclosure) => {
      if (
        Predicate.isTagged(row, "TurnPresentation") ||
        Predicate.isTagged(row, "TurnGap") ||
        Predicate.isTagged(row, "TurnDivider") ||
        Predicate.isTagged(row, "CompactionQueued") ||
        Predicate.isTagged(row, "Worked") ||
        Predicate.isTagged(row, "Activity")
      )
        return true

      if (Predicate.isTagged(row, "Notice")) {
        const message = messageByID().get(row.messageID)

        return (
          (message?.type === "system" || message?.type === "synthetic") &&
          (message.description ?? message.text).length <= 1024
        )
      }

      if (Predicate.isTagged(row, "UserMessage")) {
        const message = messageByID().get(row.userMessageID)

        if (message?.type !== "user" || message.text.length > 1024 || message.files?.length || message.agents?.length)
          return false
        const presentation = readPromptPresentation(message.metadata)

        return (
          (presentation?.displayText ?? message.text).length <= 1024 &&
          !presentation?.comments?.length &&
          !presentation?.attachments.length &&
          !parseCommentNote(message.text)
        )
      }

      if (!Predicate.isTagged(row, "AssistantPart") || row.group.type !== "part") return false
      const message = messageByID().get(row.group.ref.messageID)

      if (message?.type !== "assistant" || message.time.completed === undefined) return false
      const content = Timeline.resolveContent(message, row.group.ref.partID)

      if (content?.type === "reasoning")
        // The New timeline's finished thoughts start closed, so they render at once like any closed row.
        return !(disclosure[row.group.ref.partID] ?? (!props.next && props.data.reasoningMode() === "full"))

      return (
        content?.type === "text" &&
        content.text.length <= 1024 &&
        !!getReadyMarkdown({ raw: content.text, src: content.text }, `${row.group.ref.partID}:0:full`)
      )
    },
    setRevealMessage: props.setRevealMessage,
    setScrollToEnd: props.setScrollToEnd,
    setPage: props.setPage,
    reveal: props.reveal,
  })

  const VirtualizedTimeline = virtualized.View

  const title = props.title.view

  command.register(() =>
    props.active === false
      ? []
      : [
          {
            id: "session.rename",
            category: language.t("command.category.session"),
            title: language.t("command.session.rename"),
            keybind: "ctrl+r",
            disabled: !!props.hideHeader || !sessionID() || !!parentID() || title().editing,
            skip: (event) => pluginScoped(event.target),
            onSelect: props.title.edit,
          },
          {
            id: "session.delete",
            category: language.t("command.category.session"),
            title: language.t("command.session.delete"),
            disabled: !sessionID() || !!parentID(),
            onSelect: () => {
              const id = sessionID()

              if (id) props.action.showDelete(id)
            },
          },
        ],
  )

  const settings = useSettings()

  const pluginHost = usePluginHost()

  const models = useModels()
  const api = useServerSDK().api
  const history = props.session.history.messages
  const config = useSessionConfig(sessionDirectory)
  const [modelsManaged, setModelsManaged] = createSignal(false)
  // A new timeline's config observer can suspend even with cached data. Keep that read off the render path.
  createEffect(() => setModelsManaged(config.isSuccess && modelConnectionRestricted(config.data)))

  const modelName = (model: ModelRef | undefined) =>
    model ? (models.find({ modelID: model.id, providerID: model.providerID })?.name ?? model.id) : "—"

  const errorPresentation = (row: { userMessageID: string; resetAt?: number }) => {
    const messages = history()
    const start = messages.findIndex((message) => message.id === row.userMessageID)

    if (start < 0) return
    const end = messages.findIndex((message, index) => index > start && message.type === "user")
    const turn = messages.slice(start + 1, end < 0 ? undefined : end)

    const failure = turn.findLast(
      (message) => (message.type === "assistant" || message.type === "idle") && stopReason(message.error),
    )

    if (failure?.type !== "assistant" && failure?.type !== "idle") return
    const error = failure.error
    if (!error) return
    const reason = stopReason(error)
    if (!reason) return

    const model =
      turn.findLast((message) => message.type === "assistant")?.model ??
      (end < 0 ? props.session.data.info()?.model : undefined)

    return {
      userMessageID: row.userMessageID,
      reason,
      error,
      model,
      resetAt: row.resetAt,
    }
  }

  const turnResultPrompt = (row: TimelineRow.AssistantPart | TimelineRow.Worked, settled: boolean) => {
    const promptID = row.userMessageID

    if (!settled || !promptID) return

    const lastGroup = projection.lastAssistantGroupKey().get(promptID)
    const assistant = Predicate.isTagged(row, "AssistantPart")

    if (!lastGroup || (assistant && row.group.key !== lastGroup)) return

    const grouped = virtualized.workedSteps(promptID)?.some(
      (step) => Predicate.isTagged(step, "AssistantPart") && step.group.key === lastGroup,
    )

    if (assistant ? !grouped : grouped) return promptID
  }

  const rowInput = {
    foldUserMessages: settings.general.foldUserMessages,
    sessionID: () => sessionID()!,
    status: sessionStatus,
    projection,
    presentation: (message: SessionMessageUser) => {
      const value = readPromptPresentation(message.metadata)
      const parsed = value ? undefined : parseCommentNote(message.text)
      const voice = parseVoiceDelegation(value?.displayText ?? message.text)

      return {
        displayText: voice ? (voice.framing ?? voice.instruction) : (readShownText(message.metadata) ?? value?.displayText),
        comments: value?.comments ?? (parsed ? [parsed] : []),
        references: value?.attachments,
        voice: !!voice,
      }
    },
    actions: props.actions,
    errorPresentation,
    renderError: (presentation: Accessor<NonNullable<ReturnType<typeof errorPresentation>>>) => {
      const canContinue = () =>
        sessionStatus().type === "idle" &&
        history().findLast((message) => message.type === "user")?.id === presentation().userMessageID

      const canResumeSame = () => {
        const model = presentation().model

        return !!model && freeModelLimits.canSend(model)
      }

      const candidates = createMemo(() =>
        !canContinue()
          ? []
          : models.list().flatMap((item) => {
              const model = { id: item.id, providerID: item.provider.id }

              if (
                !models.visible({ modelID: model.id, providerID: model.providerID }) ||
                sameModel(model, presentation().model) ||
                !freeModelLimits.canSend(model)
              )
                return []

              return [{ model, name: item.name }]
            }),
      )

      return (
        <ModelStop
          reason={presentation().reason}
          error={presentation().error}
          model={presentation().model}
          modelName={modelName(presentation().model)}
          resetAt={presentation().resetAt}
          alternatives={candidates()}
          canResumeSame={canResumeSame()}
          canContinue={canContinue() && !!props.actions?.chooseModel}
          modelsManaged={modelsManaged()}
          connect={() => command.trigger("provider.connect")}
          resume={async (model) => {
            const id = sessionID()

            if (!id || !canContinue() || !freeModelLimits.canSend(model)) return
            const signal = AbortSignal.timeout(MODEL_STOP_ACTION_TIMEOUT_MS)
            await data.session.prompt({
              sessionID: id,
              prepare: async () => {
                await api.session.switchModel({ sessionID: id, model }, { signal })
                signal.throwIfAborted()
              },
              text: language.t("session.modelStop.continuePrompt"),
              metadata: { modelContinuation: modelName(model), previousModel: modelName(presentation().model) },
            })
            data.session.acceptSend(id)
          }}
        />
      )
    },
    renderRetry: ModelRetry,
    renderUserNotice: (message: SessionMessageUser) => {
      const continuation = readModelContinuation(message.metadata)

      if (!continuation) return

      return (
        <div class="text-sm text-v2-text-text-muted" role="status">
          {language.t("session.modelStop.continued", { model: continuation.modelContinuation })}
        </div>
      )
    },
    agentChange: (message: SessionMessageAgentSelected) => {
      if (!managedConnection()) return

      if (message.agent === planner) return language.t("session.plan.entered")

      if (message.previous === planner) return language.t("session.plan.left")
    },
    // A plan keeps its card also when a shorter answer follows it in the turn.
    notedAnswer: (answer: SessionMessageAssistant, partID: string) =>
      !!managedConnection() &&
      Timeline.resolveContent(answer, partID) === answer.content.findLast((part) => part.type === "text" && part.text.trim()) &&
      !!planOf(answer),
    renderAnswerNote: (userMessageID: string, answer: SessionMessageAssistant) => {
      if (managedConnection() && isPlanAnswer(answer))
        return (
          <PlanAnswer
            answer={answer}
            waiting={!parentID() && !data.session.input.list(sessionID() ?? "").length && waitingPlan(history())?.id === answer.id}
          />
        )

      const message = projection.messageByID().get(userMessageID)

      if (message?.type !== "user") return

      const continuation = readModelContinuation(message.metadata)

      if (!continuation) return

      const previous = continuation.previousModel
      const actual = modelName(answer.model)

      return (
        <div class="text-xs text-v2-text-text-muted">
          {previous && previous !== actual ? `${previous} → ${actual}` : actual}
        </div>
      )
    },
    timelineDetail: props.data.timelineDetail,
    disclosure: virtualized.disclosure,
    activityOpen: (id: string) => (turns.hasSummary(id) && turns.open(turns.summaryOwner(id)) ? true : undefined),
    centered: () => props.centered,
    padding: turnPadding,
    anchor: props.anchor,
    revealPart: virtualized.revealPart,
    renderTurnResult: (row: Accessor<TimelineRow.AssistantPart | TimelineRow.Worked>, settled: Accessor<boolean>) => (
      <Show when={turnResultPrompt(row(), settled())} keyed>
        {(promptID) => (
          <For each={pluginHost.items(TurnResultRenderer)}>
            {(item) => (
              <Contribution plugin={item.plugin}>
                {() =>
                  item.value.render({
                    get session() {
                      return props.view
                    },
                    promptID,
                    get messages() {
                      return projection.assistantMessagesByParent().get(promptID) ?? []
                    },
                    revealTool: (call) => virtualized.revealPart(call.toolCallID, call.messageID),
                  })
                }
              </Contribution>
            )}
          </For>
        )}
      </Show>
    ),
    work: {
      grouped: (turnID: string) => virtualized.workedSteps(turnID) !== undefined,
      render: (turnID: string, onSizeChange?: () => void): JSX.Element => (
        <For each={virtualized.workedSteps(turnID)}>
          {(step) => (
            <li>
              <rowRenderer.Row row={() => step} onSizeChange={onSizeChange} />
            </li>
          )}
        </For>
      ),
    },
  }

  const rowRenderer = props.next
    ? createNextTimelineRowRenderer(rowInput)
    : createSessionTimelineRowRenderer({
        ...rowInput,
        reasoningMode: props.data.reasoningMode,
        shellToolDefaultOpen: props.data.shellToolPartsExpanded,
        editToolDefaultOpen: props.data.editToolPartsExpanded,
      })

  const blockingPartID = createMemo(() => {
    const blocking = new Set(props.background.blocking().map((task) => task.partID))

    if (blocking.size === 0) return

    return projection
      .rows()
      .flatMap((row) =>
        Predicate.isTagged(row, "AssistantPart") ? (row.group.type === "part" ? [row.group.ref] : row.group.refs) : [],
      )
      .findLast((ref) => blocking.has(ref.partID))?.partID
  })

  // The New timeline's button to move work to the background waits until the shell has run for a moment,
  // so a quick command does not flash it. The wait counts from when the call started, so a call already running when
  // the timeline opens shows it at once.
  const [settledBlockingPartID, setSettledBlockingPartID] = createSignal<string>()

  createEffect(() => {
    if (!props.next) return
    const partID = blockingPartID()
    const started = props.background.blocking().find((task) => task.partID === partID)?.started

    if (!partID || started === undefined) return
    const timer = setTimeout(() => setSettledBlockingPartID(partID), Math.max(0, started + 300 - Date.now()))
    onCleanup(() => clearTimeout(timer))
  })

  const backgroundHintPartID = () => {
    const partID = blockingPartID()

    if (!props.next) return partID

    return partID && settledBlockingPartID() === partID ? partID : undefined
  }

  const [backgroundHintRef, setBackgroundHintRef] = createSignal<HTMLDivElement>()

  const backgroundHintPresence = createAnimatedPresence(
    backgroundHintPartID,
    () => backgroundHintRef() ?? null,
    sessionID,
    1000,
  )

  const showWorking = createMemo(() => {
    const id = sessionID()

    if (!id || sessionStatus().type !== "busy") return false

    if (data.session.permission.list(id)?.length || data.session.form.list(id)?.length) return false
    const active = projection.activeMessageID()

    if (!active) return false
    const assistant = projection.assistantMessagesByParent().get(active)?.at(-1)

    if (assistant?.retry) return false

    // Pending steers still project under the previous response until delivery.
    // Its error must not hide feedback for a newly submitted prompt.
    if (
      assistant?.error &&
      !data.session.pending.list(id).some((item) => item.type === "user" && item.delivery === "steer")
    )
      return false
    const content = assistant?.content.at(-1)

    if (
      assistant?.time.completed === undefined &&
      assistant?.time.streamed === undefined &&
      content?.type === "text" &&
      content.text.trim()
    )
      return false
    const background = new Set(props.background.tasks().map((task) => task.id))

    return !projection.rows().some((row) => {
      if (row.userMessageID !== active) return false

      if (Predicate.isTagged(row, "Thinking")) return true

      if (Predicate.isTagged(row, "Notice")) {
        const message = messageByID().get(row.messageID)

        return message?.type === "compaction" && message.status === "running"
      }

      if (!Predicate.isTagged(row, "AssistantPart")) return false

      // A live group of only thoughts reads as Thinking and stands in for Working.
      if (row.group.type === "context" && projection.lastAssistantGroupKey().get(active) === row.group.key)
        return row.group.refs.every(
          (ref) => Timeline.resolveContent(messageByID().get(ref.messageID), ref.partID)?.type === "reasoning",
        )

      // Used and read groups keep the fallback, so each new read does not swap Working out for its short call.
      if (row.group.type === "context" || row.group.type === "read") return false

      return (row.group.type === "part" ? [row.group.ref] : row.group.refs).some((ref) => {
        const content = Timeline.resolveContent(messageByID().get(ref.messageID), ref.partID)

        if (content?.type !== "tool") return false

        if (content.state.status === "streaming" || content.state.status === "running") return true
        const taskID = content.state.metadata?.[content.name === "subagent" ? "sessionID" : "shellID"]

        return Predicate.isString(taskID) && background.has(taskID)
      })
    })
  })

  // In the New timeline, the status line is the one live indicator: it stays below the turn while it works and says
  // the most useful thing happening, in place of each group showing its own.
  const nextStatus = createMemo(() => {
    if (!props.next) return
    const id = sessionID()
    const active = projection.activeMessageID()

    if (!id || !active || sessionStatus().type !== "busy") return

    return timelineStatus({
      blocked: data.session.permission.list(id)?.length
        ? "approval"
        : data.session.form.list(id)?.length
          ? "answer"
          : undefined,
      content: projection.assistantMessagesByParent().get(active)?.at(-1)?.content ?? [],
    })
  })

  // A thought the model is writing stands in for Working, as its row says Thinking. A wait still shows, so the user
  // sees what to act on.
  const liveThought = createMemo(() => {
    if (!props.next) return false
    const active = projection.activeMessageID()

    return projection.rows().some((row) => Predicate.isTagged(row, "Thinking") && row.userMessageID === active)
  })

  const laneSpacing = createMemo(() => {
    if (!props.next) return
    const active = projection.activeMessageID()

    if (!active) return

    return laneGap(projection.rows(), active, messageByID())
  })

  const working = () => {
    if (!props.next) return showWorking()
    const status = nextStatus()

    return !!status && (status !== "working" || !liveThought())
  }

  // Undelivered input waits below the work the model has seen, so live status moves into the row above it.
  const activityRow = createMemo(() => projection.rows().some((row) => Predicate.isTagged(row, "Activity")))

  const hint = (live: () => boolean) => (
    <Show when={live() && backgroundHintPresence.present() && !managedConnection()}>
      <div
        ref={setBackgroundHintRef}
        data-component="session-background-hint-row"
        class="duration-150 motion-reduce:animate-none"
        classList={{
          "animate-in fade-in": backgroundHintPresence.animate() && backgroundHintPresence.show(),
          "animate-out fade-out fill-mode-forwards": backgroundHintPresence.animate() && !backgroundHintPresence.show(),
        }}
      >
        <BackgroundMoveHint onMove={props.background.move} />
      </div>
    </Show>
  )

  // The lane keeps its height while empty, so Working and the hint come and go without moving the rows around it.
  // The bottom lane also keeps its height while live status moves into the Activity row, so the tail the activity pill
  // floats in never closes and a pinned timeline does not shift when input waits.
  const activity = (live: () => boolean) => (
    <div
      classList={{
        "min-w-0 w-full max-w-full": true,
        "md:max-w-session md:mx-auto": props.centered,
      }}
    >
      <Show
        when={props.next}
        fallback={
          <div class={`flex h-9 items-center gap-2 pt-3 text-[13px] font-[530] leading-text-compact ${turnPadding()}`}>
            {/* The product says what is under way in one line of its own, above. */}
            <Show when={live() && showWorking() && !managedConnection()}>
              <div data-component="session-working" role="status">
                <TextShimmer text={language.t("session.timeline.working")} active />
              </div>
            </Show>
            {hint(live)}
          </div>
        }
      >
        {/* The status line sits where the turn's next row will, so that row takes its place without moving; the
            thought the model is writing takes the lane's place, so the lane folds away under it. */}
        <StatusLane
          class={turnPadding()}
          spacing={laneSpacing()}
          label={live() && working() && !managedConnection() ? language.t(`session.timeline.status.${nextStatus() ?? "working"}`) : undefined}
          collapsed={live() && liveThought() && !working() && !backgroundHintPresence.present()}
        >
          {hint(live)}
        </StatusLane>
      </Show>
    </div>
  )

  return (
    <VirtualizedTimeline
      bottomContent={
        <div class={`w-full min-w-0 ${turnPadding()}`} classList={{ "md:max-w-session md:mx-auto": props.centered }}>
          <PluginSlot
            at="session.timeline.end"
            input={{
              get session() {
                return props.view
              },
              get active() {
                return props.active !== false
              },
              get busy() {
                return sessionStatus().type === "busy"
              },
            }}
          />
        </div>
      }
      bottomSpacer={
        <>
          {props.footer}
          {activity(() => !activityRow())}
        </>
      }
      deferred={(row) => {
        if (!Predicate.isTagged(row, "AssistantPart") || row.group.type !== "part") return false
        const content = Timeline.resolveContent(messageByID().get(row.group.ref.messageID), row.group.ref.partID)

        return content?.type === "tool" && ["edit", "write"].includes(content.name)
      }}
      renderRow={(row, onSizeChange) => {
        const summary = () => {
          const current = row()

          return Predicate.isTagged(current, "TurnPresentation") ? current : undefined
        }

        // Keep ordinary rows mounted when their projection data changes without changing their key.
        return (
          <Switch fallback={<rowRenderer.Row row={row} onSizeChange={onSizeChange} />}>
            <Match when={summary()}>
              {(current) => {
                const id = () => current().userMessageID

                const footer = () => current().placement === "footer" ? turns.footer(id()) : undefined

                return (
                  <Show when={footer()?.value ?? turns.description(id())}>
                    {(value) => (
                      <TurnPresentationRow
                        row={current()}
                        value={value()}
                        turn={{
                          get serverID() {
                            return server.key
                          },
                          get sessionID() {
                            return sessionID() ?? ""
                          },
                          get messageID() {
                            return id()
                          },
                          get promptIDs() {
                            return footer()?.prompts ?? []
                          },
                          get messages() {
                            return footer()?.messages ?? []
                          },
                        }}
                        open={turns.open(id())}
                        forcedOpen={turns.forcedOpen()}
                        toggle={() => props.turnDisclosure.setOpen(id(), !props.turnDisclosure.open(id()))}
                        padding={turnPadding}
                        centered={props.centered}
                      />
                    )}
                  </Show>
                )
              }}
            </Match>
            <Match when={Predicate.isTagged(row(), "Activity")}>
              {(_) => {
                // This row sits above input still waiting for delivery. Until live status first shows, it takes no room,
                // so the waiting input keeps the place delivery leaves it. Once shown, the lane stays for the life of the
                // row: Working hides and returns several times in one step, and each change would move that input 36px.
                const shown = createMemo((was) => was || working() || backgroundHintPresence.present(), false)

                return <Show when={shown()}>{activity(() => true)}</Show>
              }}
            </Match>
          </Switch>
        )
      }}
      header={
        <Show when={!props.hideHeader}>
          <SessionTitleHeader
            extraHeight={extraHeaderHeight()}
            extra={
              <div
                class="pointer-events-auto flow-root bg-v2-background-bg-base"
                ref={(element) => createResizeObserver(element, ({ height }) => setExtraHeaderHeight(height))}
              >
                <PluginSlot
                  at="session.header.below"
                  input={{
                    get session() {
                      return props.view
                    },
                    get screen() {
                      return props.screen
                    },
                    get active() {
                      return props.active !== false
                    },
                  }}
                />
              </div>
            }
          >
            <SessionHeaderLayout
              title={title().editing ? title().draft : childTitle()}
              location={
                <>
                  {/* A conversation without a project of the person's (its own folder or the home folder) names none. */}
                  <Show when={!standalone()}>
                    <SessionLocation
                      project={headerProject()}
                      directory={sessionDirectory()}
                      compact={!!parentID()}
                      trailing={!!(parentID() || childTitle() || title().editing)}
                      context={{
                        get session() {
                          return props.view
                        },
                        get screen() {
                          return props.screen
                        },
                      }}
                    />
                  </Show>
                  <Show when={parentID()}>
                    {(id) => (
                      <SessionAncestorTrail
                        sessionID={sessionID() ?? ""}
                        parentID={id()}
                        parentTitle={parentTitle()}
                        trailing={!!(childTitle() || title().editing)}
                      />
                    )}
                  </Show>
                </>
              }
              actions={(fit) => (
                <Show when={sessionID()} keyed>
                  {(_id) => (
                    <>
                      {props.search}
                      <PluginSlot
                        at="session.header"
                        input={{
                          get session() {
                            return props.view
                          },
                          get screen() {
                            return props.screen
                          },
                          get active() {
                            return props.active !== false
                          },
                          get compact() {
                            return fit.compact
                          },
                        }}
                      />
                      <SessionHeaderSpacer visible={props.reserveReviewToggle} />
                    </>
                  )}
                </Show>
              )}
            >
              <Show when={parentID() && childTitle()}>
                {(value) => (
                  <>
                    <SessionWorkingIndicator sessionID={sessionID()} />
                    <h1
                      data-slot="session-title-child"
                      dir="auto"
                      class="max-w-[45%] shrink-0 w-fit truncate rounded-[6px] px-1 py-1.5 text-[13px] font-[530] leading-4 tracking-[-0.04px] text-v2-text-text-base"
                    >
                      {value()}
                    </h1>
                  </>
                )}
              </Show>
              <Show when={!parentID() && (childTitle() || title().editing)}>
                <Show
                  when={title().editing}
                  fallback={
                    <h1
                      data-slot="session-title-child"
                      class="truncate text-[13px] font-[530] leading-4 tracking-[-0.04px] text-v2-text-text-base w-fit rounded-[6px] px-1 py-1.5 hover:bg-v2-overlay-simple-overlay-hover"
                      classList={{ "max-w-[45%] shrink-0": !!parentID() }}
                      onClick={props.title.edit}
                    >
                      {childTitle()}
                    </h1>
                  }
                >
                  <InlineInput
                    ref={props.title.setInput}
                    data-slot="session-title-child"
                    dir="auto"
                    value={title().draft}
                    disabled={title().saving}
                    class="block text-[13px] font-[530] leading-4 tracking-[-0.04px] text-v2-text-text-base field-sizing-content rounded-[6px] px-1 py-1.5"
                    classList={{ "max-w-[45%] shrink-0": !!parentID() }}
                    style={{
                      "text-align": "start",
                    }}
                    onInput={(event) => props.title.change(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      event.stopPropagation()

                      if (event.isComposing || event.keyCode === 229) return

                      if (event.key === "Enter") {
                        event.preventDefault()
                        props.title.submit()

                        return
                      }

                      if (event.key === "Escape") {
                        event.preventDefault()
                        props.title.cancel()
                      }
                    }}
                    onBlur={props.title.submit}
                  />
                </Show>
              </Show>
              <Show when={!parentID() && sessionID()} keyed>
                {(id) => (
                  <Menu
                    gutter={6}
                    placement="bottom-start"
                    open={title().menuOpen}
                    onOpenChange={props.title.toggleMenu}
                  >
                    <Menu.Trigger
                      as={IconButton}
                      icon={<Icon name="outline-dots" />}
                      variant="ghost-muted"
                      size="large"
                      class="shrink-0"
                      aria-label={language.t("common.moreOptions")}
                      aria-expanded={title().menuOpen}
                    />
                    <Menu.Portal>
                      <Menu.Content
                        class="session-options-menu w-max"
                        style={{ "min-width": "0" }}
                        onCloseAutoFocus={(event) => {
                          if (!title().editOnMenuClose) return
                          event.preventDefault()
                          props.title.menuClosed()
                        }}
                      >
                        <Menu.Item onSelect={props.title.chooseRename}>{language.t("common.rename")}</Menu.Item>
                        <Menu.Item disabled={props.action.exporting(id)} onSelect={() => props.action.export(id)}>
                          {language.t("common.export")}…
                        </Menu.Item>
                        <Menu.Separator />
                        <Menu.Item onSelect={() => props.action.showDelete(id)}>
                          {language.t("common.delete")}…
                        </Menu.Item>
                      </Menu.Content>
                    </Menu.Portal>
                  </Menu>
                )}
              </Show>
              <Show when={!title().editing}>
                <SessionHeaderGap active={props.active !== false} register={props.registerHeaderGap} />
              </Show>
            </SessionHeaderLayout>
          </SessionTitleHeader>
        </Show>
      }
    />
  )
}
