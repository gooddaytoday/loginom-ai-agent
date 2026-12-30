import { isRepeatSkill } from "@loginom-ai-agent/product"
import { ImagePreview } from "@opencode/ui/image-preview"
import { useDialog } from "@opencode/ui/context/dialog"
import type { ReferenceInfo } from "@opencode/client/promise"
import type { Links, MountedSession } from "@opencode/plugin/gui"
import { ComposerFileType, ComposerNoteHandler, type ComposerSlotInput } from "@opencode/plugin/gui/builtin"
import { createComponent, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
import { Predicate } from "effect"
import type { ComposerSuggestion } from "./types"
import { createComposerEditor, type ComposerEditorModel } from "./editor/interaction"
import { developerCommands, developerSkill, listsTerminalItems } from "@/runtime/product/terminal-items"
import { selectionFromLines, type SelectedLineRange, useFile } from "@/workspaces/files/model"
import { useComments } from "@/composer/comments"
import { planCommands, waitingPlan, withBuildRequest } from "./planning"
import { useCommand } from "@/shell/commands/command"
import { useLanguage } from "@/runtime/i18n/language"
import { usePluginHost } from "@/runtime/plugin/host"
import { usePluginAttachment } from "@/runtime/plugin/host-apis"
import { usePluginPageNavigation } from "@/runtime/plugin/pages"
import { usePlatform } from "@/runtime/platform/platform"
import { useWorkspaceLocation } from "@/workspaces/location"
import { useData, useServer } from "@/runtime/server/current"
import { useServerSDK } from "@/runtime/server/client"
import { useSettingsSurface, type SettingsPluginTab } from "@/settings/surface"
import { readLocalImage } from "@/runtime/server/image"
import { showToast } from "@/shell/notifications/toast"
import { formatServerError } from "@/runtime/server/errors"
import { Skill } from "@opencode/schema/skill"
import { Session } from "@opencode/schema/session"
import { abort } from "@opencode/util/abort"
import { parseSessionMention } from "@opencode/util/session-mention"
import { createKnownServerSessions, createServerSessionEntries } from "@/shell/commands/palette"
import { rankSessionTitle } from "./session-match"
import { useTabs } from "@/shell/tabs/tabs"
import type { ComposerAdapter, ComposerControls, ComposerQueue } from "./adapter"
import { isAttachment, promptLength } from "./prompt-parts"
import { waitsItsTurn, withSkillPrompt } from "./skill-prompt"
import { isCommentItem } from "./state"
import type { PromptHistoryComment } from "./history/entry"
import { createComposerHistory } from "./history/store"
import { createComposerSubmit, submissionText } from "./submit"
import { composerSubmitView } from "./machine"
import { useAttachmentDestination } from "./attachments/destination"
import { useManagedNavigationConnection } from "@/runtime/plugin/navigation"
import { parseClientSlashCommand, parseSlashCommand } from "./client-slash-command"

export type ComposerModel = ComposerEditorModel & {
  readonly draft: object
  /** The composer of the Loginom product, whose layout and keys differ from the OpenCode one. */
  readonly product?: () => boolean
  readonly trialSkill?: () => string | undefined
  readonly draftSkill?: () => { id: string; name: string } | undefined
  readonly model: ComposerControls["model"]
  readonly extension?: {
    readonly input: ComposerSlotInput
    customFile(file: { filename: string; mime: string }): boolean
  }
  readonly modelStatus?: { text: string; changeModel?: true; retry?: () => void }
  readonly slashDisabledReason?: string
  /** The product's planning mode, while the server offers its agent. */
  readonly planning?: {
    on: boolean
    /** Why the mode stays as it is for now. */
    blocked?: string
    toggle: () => void
  }
}

// SAFETY: The id of the page the Loginom plugin contributes; the toast that opens it shows only where the plugin runs.
// oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion
const networkPage = "network" as SettingsPluginTab

const sendFailedTitle = {
  shell: "prompt.toast.shellSendFailed.title",
  command: "prompt.toast.commandSendFailed.title",
  prompt: "prompt.toast.promptSendFailed.title",
} as const

export function createComposerModel(
  adapter: ComposerAdapter,
  options?: { queue?: ComposerQueue; inlineEdit?: boolean },
): ComposerModel & { readonly modelLimited: () => boolean } {
  const sdk = useWorkspaceLocation()
  const data = useData()
  const server = useServer()

  const available = () =>
    server.conn.type !== "plugin" || !server.conn.managed || server.ctx.sdk.connection.status() === "connected"

  const files = useFile()
  const host = usePluginHost()
  const links = host.links
  const pages = usePluginPageNavigation()

  const referenceMime = (filename: string) =>
    host.items(ComposerFileType).find(({ value }) => value.matches(filename))?.value.mime

  const plugins = usePluginAttachment()
  const comments = useComments()
  const dialog = useDialog()
  const command = useCommand()
  const language = useLanguage()
  const platform = usePlatform()
  const serverSDK = useServerSDK()
  const tabs = useTabs()
  const settings = useSettingsSurface()
  const managedConnection = useManagedNavigationConnection()
  const product = () => !!managedConnection()
  const prompt = adapter.state
  // Editor actions write the captured store directly, rather than going through the context methods.
  createEffect(
    on(
      () => prompt.context.items(),
      (items) => prompt.quoteSource.retain(items.map((item) => item.key)),
    ),
  )
  let editor: HTMLDivElement | undefined
  // A path attachment's image is read through the server, which can see both local and uploaded paths.
  const pathImages = new Map<string, Promise<string | undefined>>()
  const pathImageReads = new AbortController()
  onCleanup(() => {
    abort(pathImageReads)
    pathImages.forEach((url) => void url.then((value) => value && URL.revokeObjectURL(value)))
  })

  const mode = () => prompt.mode.current()
  const history = createComposerHistory()

  const recent = createMemo(() => {
    const all = plugins.files.opened()
    const active = plugins.files.active()

    return active ? [active, ...all.filter((path) => path !== active)] : all
  })

  const attachments = createMemo(() => prompt.current().filter(isAttachment))

  const commentCount = createMemo(() => {
    if (mode() === "shell") return 0

    return prompt.context.items().filter(isCommentItem).length
  })

  const draftText = createMemo(() => submissionText(prompt.current()))
  const blank = createMemo(() => draftText().trim().length === 0 && attachments().length === 0 && commentCount() === 0)

  const stopping = createMemo(() => adapter.working() && blank())

  const planning = (): ComposerModel["planning"] => {
    const plan = product() ? adapter.controls().agents.planning : undefined

    if (!plan) return

    return {
      on: plan.on,
      // A message sent into a running turn carries its agent, so the switch would change the turn under way.
      blocked: adapter.working() ? language.t("composer.loginom.plan.blocked") : undefined,
      toggle: () => plan.set(!plan.on),
    }
  }

  // The plan the person may now build or correct.
  const finishedPlan = createMemo(() => {
    if (!product() || adapter.kind !== "active-session") return false
    const id = adapter.session().id

    return !data.session.input.list(id).length && !!waitingPlan(data.session.message.list(id))
  })

  const buildPlan = () => {
    adapter.controls().agents.planning?.set(false)
    const next = withBuildRequest(prompt.current(), language.t("composer.loginom.plan.request"))
    prompt.set(next, promptLength(next))
    controller.submit()
    controller.restoreFocus()
  }

  const placeholder = () => {
    if (mode() === "shell") return language.t("prompt.placeholder.shell", { example: "git status" })

    if (product() && adapter.working()) return language.t("composer.loginom.working")

    if (planning()?.on)
      return language.t(finishedPlan() ? "composer.loginom.plan.revise" : "composer.loginom.plan.placeholder")

    if (adapter.working() || (options?.queue?.count() ?? 0) > 0)
      return language.t("ui.promptInput.placeholder.followUp", { slash: "/", at: "@" })

    if (product() && adapter.kind === "active-session") return language.t("composer.loginom.followUp")

    return language.t("ui.promptInput.placeholder.normal", { slash: "/", at: "@" })
  }

  const historyComments = () => {
    const byID = new Map(comments.all().map((item) => [`${item.file}\n${item.id}`, item] as const))

    return prompt.context.items().flatMap((item) => {
      const comment = item.comment?.trim()

      if (!comment || item.type !== "file") return []
      const selection = item.commentID ? byID.get(`${item.path}\n${item.commentID}`)?.selection : undefined

      const nextSelection =
        selection ??
        (item.selection
          ? ({ start: item.selection.startLine, end: item.selection.endLine } satisfies SelectedLineRange)
          : undefined)

      if (!nextSelection) return []

      return [
        {
          id: item.commentID ?? item.key,
          path: item.path,
          selection: { ...nextSelection },
          comment,
          time: item.commentID ? (byID.get(`${item.path}\n${item.commentID}`)?.time ?? Date.now()) : Date.now(),
          origin: item.commentOrigin,
          preview: item.preview,
        } satisfies PromptHistoryComment,
      ]
    })
  }

  const restoreHistoryComments = (items: PromptHistoryComment[]) => {
    comments.replace(
      items.map((item) => ({
        id: item.id,
        file: item.path,
        selection: { ...item.selection },
        comment: item.comment,
        time: item.time,
      })),
    )
    // History records file comments only; notes and quotes stay with the draft while it is browsed.
    prompt.context.replaceComments([
      ...prompt.context.items().filter((item) => item.type !== "file"),
      ...items.map((item) => ({
        type: "file" as const,
        path: item.path,
        selection: selectionFromLines(item.selection),
        comment: item.comment,
        commentID: item.id,
        commentOrigin: item.origin,
        preview: item.preview,
      })),
    ])
  }

  const referenceDescription = (reference: ReferenceInfo) =>
    reference.source.type === "git" ? reference.source.repository : reference.source.path

  const references = createMemo(() =>
    (data.location.reference.list({ directory: sdk().directory }) ?? [])
      .filter((reference) => !reference.hidden)
      .map((reference) => ({
        id: `reference:${reference.name}`,
        kind: "reference" as const,
        label: `@${reference.name}`,
        path: reference.path,
        description: reference.description ?? referenceDescription(reference),
        mention: {
          type: "file" as const,
          path: reference.path,
          content: `@${reference.name}`,
          start: 0,
          end: 0,
          mime: "application/x-directory",
          filename: reference.name,
        },
      })),
  )

  const skillList = createMemo(() => data.location.skill.list({ directory: sdk().directory }))
  const skills = () => skillList() ?? []

  const sessions = createServerSessionEntries({
    server: server.key,
    known: createKnownServerSessions(() => server.ctx),
    apply: server.ctx.data.session.apply,
    projects: server.ctx.projects.list,
    load: async (search, signal) => {
      const page = await serverSDK.api.session.list({ parentID: null, search, archived: false, limit: 50 }, { signal })
      page.data.forEach(data.session.remember)

      return page
    },
    get: async (sessionID, signal) => {
      const session = await serverSDK.api.session.get({ sessionID }, { signal })
      data.session.remember(session)

      return session
    },
    untitled: () => language.t("command.session.new"),
    category: () => language.t("command.category.session"),
    recentCategory: () => language.t("palette.group.recentSessions"),
    recentLimit: Number.POSITIVE_INFINITY,
  })

  const terminal = createMemo(() =>
    listsTerminalItems(server.conn.type, data.location.config.list({ directory: sdk().directory })),
  )

  const context = createMemo<ComposerSuggestion[]>(() => [
    ...references(),
    ...skills().filter((skill) => terminal() || skill.id !== developerSkill).map((skill) => ({
      id: `skill:${skill.id}`,
      kind: "skill" as const,
      label: `@${skill.id}`,
      description: skill.description,
      mention: {
        type: "skill" as const,
        id: Skill.ID.make(skill.id),
        name: Skill.Name.make(skill.name),
        content: `@${skill.id}`,
        start: 0,
        end: 0,
      },
    })),
    ...adapter
      .controls()
      .agents.available.filter((agent) => !agent.hidden && agent.mode !== "primary")
      .map((agent) => ({
        id: `agent:${agent.name}`,
        kind: "agent" as const,
        label: `@${agent.name}`,
        mention: { type: "agent" as const, name: agent.name, content: `@${agent.name}`, start: 0, end: 0 },
      })),
    ...recent().map((path) => ({
      id: `file:${path}`,
      kind: "file" as const,
      label: path,
      path,
      recent: true,
      mention: { type: "file" as const, path, content: `@${path}`, start: 0, end: 0 },
    })),
  ])

  const slashCommands = createMemo(() => [
    ...(data.location.command.list({ directory: sdk().directory }) ?? []).map((item) => ({
      id: `custom.${item.name}`,
      trigger: item.name,
      title: item.name,
      description: item.description,
      type: "custom" as const,
    })),
    ...command.options
      .filter((item) => !item.disabled && !item.id.startsWith("suggested.") && item.slash)
      .map((item) => ({
        id: item.id,
        trigger: item.slash!,
        title: item.title,
        description: item.description,
        arguments: item.slashArguments,
        type: "builtin" as const,
      })),
  ])

  const slashDisabledReason = createMemo(() => {
    if (mode() !== "normal") return

    const name = parseSlashCommand(draftText())?.name

    if (!name) return

    return command.options.find((item) => item.slash === name && item.disabled && item.slashDisabledReason)
      ?.slashDisabledReason
  })

  const commands = createMemo<ComposerSuggestion[]>(() => [
    ...slashCommands().filter((item) => terminal() || !developerCommands.has(item.trigger)).map((item) => ({
      id: item.id,
      kind: "command" as const,
      label: `/${item.trigger}`,
      trigger: item.trigger,
      title: item.title,
      description: item.description,
      keybind: command.keybindParts(item.id),
    })),
  ])

  const variants = createMemo(() => ["default", ...adapter.controls().model.selection.variant.list()])

  const selectedModel = () => {
    const key = adapter.controls().model.selection.key()

    return key && { id: key.modelID, providerID: key.providerID }
  }

  const { freeModelLimits } = server.ctx
  const modelLimited = () => !freeModelLimits.canSend(selectedModel())

  let accompany: Parameters<ComposerSlotInput["accompany"]>[0] | undefined

  const submission = createComposerSubmit({
    async checkNote(note, target, signal) {
      const mounted = plugins.current()

      const session =
        mounted && mounted.id === target?.id && mounted.directory === target.directory ? mounted : undefined

      const handler = host.items(ComposerNoteHandler).find((item) => item.plugin === note.origin)?.value

      if (!handler || note.data === undefined) return language.t("common.requestFailed")

      try {
        return await handler.check(note.data, session, signal)
      } catch {
        return language.t("common.requestFailed")
      }
    },
    adapter,
    mode,
    modelLimited,
    commands: () => data.location.command.list({ directory: sdk().directory }),
    editor: () => editor,
    queueScroll: () => requestAnimationFrame(() => editor?.scrollIntoView({ block: "nearest" })),
    addToHistory: (value, mode) => controller.addHistory(value, mode),
    removeFromHistory: (value, mode, comments) => history.remove(value, mode, mode === "shell" ? [] : comments),
    resetHistory: () => controller.resetHistory(),
    closePopover: () => controller.dispatch({ type: "popover.close" }),
    delivery: (alternate) => {
      const queue = options?.queue

      if (!queue) return "steer"

      return (alternate ? queue.alternate() : queue.delivery()) ?? "steer"
    },
    queueFirst: (inboxID) => options?.queue?.first(inboxID),
    recovery: options?.queue?.recovery,
    notify: {
      // The closed network takes the models it blocks out of the catalog, so a conversation that used one has none.
      missingSelection: () =>
        showToast(
          server.ctx.network()?.mode === "closed"
            ? {
                title: language.t("prompt.toast.modelNetworkClosed.title"),
                description: language.t("prompt.toast.modelNetworkClosed.description"),
                actions: [
                  { label: language.t("prompt.toast.modelNetworkClosed.open"), onClick: () => settings.open(networkPage) },
                ],
              }
            : {
                title: language.t("prompt.toast.modelAgentRequired.title"),
                description: language.t("prompt.toast.modelAgentRequired.description"),
              },
        ),
      unqueueable: () => showToast({ title: language.t("prompt.toast.unqueueable.title") }),
      failed: (kind, error) =>
        showToast({
          title: language.t(sendFailedTitle[kind]),
          description:
            kind === "command"
              ? formatServerError(error, language.t, language.t("common.requestFailed"))
              : composerErrorMessage(language, error),
        }),
    },
    accompany: (text) => accompany?.(text),
    comments: {
      capture: historyComments,
      clear: comments.clear,
      restore: restoreHistoryComments,
    },
    clientCommand: (text) => {
      const selected = parseClientSlashCommand(slashCommands(), text)

      if (!selected) return

      // A command declines only keys, so a slash command's `false` means nothing more.
      return async () => {
        await command.trigger(selected.id, "slash", selected.input)
      }
    },
  })

  const submitView = createMemo(() => composerSubmitView(submission.state()))

  const controller = createComposerEditor({
    store: prompt.store,
    history: {
      entries: (mode) => history.entries(mode).map((entry) => ({ prompt: entry.prompt, metadata: entry.comments })),
      add: (value, mode) => history.add(value, mode, mode === "shell" ? [] : historyComments()),
      capture: historyComments,
      // SAFETY: `entries` stores each entry's comments as its metadata, and the editor restores only metadata it read there.
      restore: (metadata) => restoreHistoryComments(metadata as PromptHistoryComment[]),
    },
    commands,
    context,
    shell: terminal,
    // The server narrows by the first word; the title match then needs the whole query.
    requestSessionSearch: (word, signal) => sessions.search(word, signal).then(() => undefined),
    searchSessions: (query) => {
      const project = sdk().current?.project.id

      const open = new Set(
        tabs.store.flatMap((tab) => (tab.type === "session" && tab.server === server.key ? [tab.sessionId] : [])),
      )

      return sessions
        .items("")
        .flatMap((entry) => {
          if (adapter.kind === "active-session" && entry.sessionID === adapter.session().id) return []
          const mention = entry.sessionID && parseSessionMention(entry.sessionID)

          if (!mention) return []
          const local = !project || entry.project?.id === project || entry.directory === sdk().directory

          // A bare `@` offers this project's recent sessions; other projects appear once a title is typed.
          if (!query && !local) return []
          const rank = query ? rankSessionTitle(entry.title, query) : 0

          if (rank === undefined) return []

          const suggestion: ComposerSuggestion = {
            id: `session:${mention.id}`,
            kind: "session",
            label: entry.title,
            description: entry.description,
            mention: {
              type: "session",
              id: Session.ID.make(mention.id),
              content: `@${entry.title}`,
              start: 0,
              end: 0,
            },
          }

          return [{ suggestion, local, rank, open: open.has(mention.id), updated: entry.updated ?? 0 }]
        })
        .toSorted(
          (a, b) =>
            Number(b.local) - Number(a.local) ||
            a.rank - b.rank ||
            Number(b.open) - Number(a.open) ||
            b.updated - a.updated,
        )
        .slice(0, 5)
        .map((item) => item.suggestion)
    },
    searchContextFiles: async (query, signal) =>
      (await files.searchFilesAndDirectories(query, { signal })).map((path) => ({
        id: `file:${path}`,
        kind: "file",
        label: path,
        path,
        mention: { type: "file", path, content: `@${path}`, start: 0, end: 0 },
      })),
    onQuoteComment: (item, comment) => prompt.context.updateComment(item.commentID, { comment }),
    quoteComment: prompt.quoteComment,
    onContextRemove(item) {
      if (item.type === "file" && item.commentID) comments.remove(item.path, item.commentID)
    },
    openAttachment(attachment, origin) {
      void controller.previewAttachment(attachment).then((src) => {
        if (src) dialog.show(() => createComponent(ImagePreview, { src, alt: attachment.filename, origin }))
      })
    },
    readImage(path) {
      const existing = pathImages.get(path)

      if (existing) return existing

      const url = readLocalImage(serverSDK.api, sdk().directory, path, pathImageReads.signal)
        .then((blob) => blob && URL.createObjectURL(blob))
        .catch(() => undefined)

      pathImages.set(path, url)
      // A failed read retries the next time the attachment shows.
      void url.then((value) => value || pathImages.delete(path))

      return url
    },
    openContext(key) {
      const item = controller.contextItem(key)

      if (item?.type === "note") {
        // The plugin that attached the note reveals its subject.
        const href = item.live?.href ?? item.href

        if (href) links.open({ href, origin: item.origin, session: plugins.current() })

        return
      }

      if (item?.type === "file") openComment(item, links, plugins.current(), comments)
    },
    onEditor(element) {
      // SAFETY: the editor's only `setEditor` call passes its editable root, a `<div>` (`editor/editor.tsx`).
      editor = element as HTMLDivElement

      if (adapter.kind === "active-session") adapter.setEditor(editor)
    },
    onSuggestionSelect(item) {
      if (item.kind !== "command") return
      const selected = slashCommands().find((entry) => entry.id === item.id)

      if (!selected || selected.type === "custom") return

      if (selected.arguments) return

      return () => command.trigger(selected.id, "slash")
    },
    attachments: {
      referenceMime,
      picker: platform.openAttachmentPickerDialog,
      directory: () => sdk().directory,
      destination: useAttachmentDestination(adapter.controls),
      isDialogActive: () => !!dialog.active,
      duplicate: () => showToast({ title: language.t("prompt.toast.attachmentDuplicate.title") }),
      onUploadError: (error) =>
        showToast({
          variant: "error",
          title: language.t("prompt.toast.uploadFailed.title"),
          description: composerErrorMessage(language, error),
        }),
      onError: (error) =>
        showToast({
          variant: "error",
          title: language.t("common.requestFailed"),
          description: error instanceof Error ? error.message : String(error),
        }),
      readClipboardImage: platform.readClipboardImage,
      getPathForFile: platform.getPathForFile,
      onDragCancel: platform.onDragCancel,
      store: platform.draftStore?.putBlob,
    },
    view: {
      placeholder,
      get agent() {
        const agents = adapter.controls().agents

        return agents.visible && agents.options.length > 0
          ? {
              options: () => adapter.controls().agents.options.map((name) => ({ id: name, label: name })),
              current: () => adapter.controls().agents.current,
              onSelect: (value: string) => adapter.controls().agents.select(value),
              keybind: () => command.keybindParts("agent.cycle"),
            }
          : undefined
      },
      variant: {
        options: () => {
          const preview = adapter.controls().model.preview

          return (preview ? ["default", ...preview.variants] : variants()).map((value) => ({ id: value, label: value }))
        },
        current: () =>
          adapter.controls().model.preview?.variant ??
          adapter.controls().model.selection.variant.current() ??
          "default",
        onSelect: (value) => {
          if (adapter.controls().model.loading) return

          adapter.controls().model.selection.variant.set(value === "default" ? undefined : value)
        },
        keybind: () => command.keybindParts("model.variant.cycle"),
      },
      submit: {
        available,
        stopping,
        held: () => submitView().held,
        busy: () => submitView().busy,
        canSubmit: () => submitView().canSubmit && (mode() === "shell" || !modelLimited()),
        working: adapter.working,
        escapeStops: () => !product(),
        queue: options?.queue,
        quote:
          adapter.kind === "active-session"
            ? {
                available: () =>
                  available() &&
                  !adapter.controls().model.loading &&
                  !modelLimited() &&
                  submitView().canSubmit &&
                  !options?.queue?.undoing(),
                delivery: () => (adapter.working() ? (options?.queue?.alternate() ?? "steer") : undefined),
                onSubmit: submission.submitQuote,
              }
            : undefined,
        onSubmit: (submitOptions) => {
          if (!available() || slashDisabledReason()) return
          const queue = options?.queue

          if (queue?.undoing() || queue?.openingEdit()) return

          if (queue?.editing()) {
            if (!modelLimited() && submitView().canSubmit)
              queue.confirmEdit(submitOptions?.alternate ? "steer" : "queue", submission.checkEdit)

            return
          }

          if (options?.inlineEdit) return

          // With no draft to send, the explicit alternate shortcut acts on the next queued prompt.
          // Plain Enter, touch's primary send and an empty shell composer still do nothing.
          if (submitOptions?.alternate && mode() === "normal" && blank()) {
            if (adapter.working() && submitView().canSubmit && !modelLimited() && prompt.context.items().length === 0)
              queue?.steerFirst()

            return
          }

          void submission.submit(new Event("submit"), submitOptions)
        },
        onStop: () => void submission.stop(),
      },
    },
  })

  const draftSkill = () => {
    if (adapter.kind !== "new-session") return
    const part = prompt.current().find((part) => part.type === "skill" && part.trial)

    return part?.type === "skill" ? { id: part.id, name: part.name } : undefined
  }

  // A repeated calculation has its own heading on the draft screen, not the banner of a skill trial.
  const trialSkill = () => {
    const skill = draftSkill()

    return skill && !isRepeatSkill(skill.id) ? skill.name : undefined
  }

  const [oneClick, setOneClick] = createSignal<() => void>()
  createEffect(() => {
    const send = oneClick()

    if (!send || !adapter.ready()) return
    setOneClick(undefined)
    untrack(send)
  })

  const model = Object.assign(controller, {
    draft: prompt.identity,
    trialSkill,
    draftSkill,
    product,
  })

  const addSkillPrompt = (ids: readonly string[], text: string, shown?: string) => {
    const entries = ids.flatMap((id) => skills().find((item) => item.id === id) ?? [])

    if (entries.length !== ids.length) return false

    const next = withSkillPrompt(prompt.current(), entries, text, shown)
    prompt.set(next, promptLength(next))

    return true
  }

  const extension: NonNullable<ComposerModel["extension"]> = {
    customFile: (file) => referenceMime(file.filename) === file.mime,
    input: {
      draft: prompt.identity,
      isNewSession: adapter.kind === "new-session",
      server: server.key,
      get files() {
        return controller.attachments().filter((part) => part.type === "path")
      },
      attach: (file) => (file ? controller.addAttachments([file]) : controller.attach()),
      removeFile: controller.removeAttachment,
      focusEditor: () => controller.restoreFocus(),
      hasSkill: (id) => skillList()?.some((entry) => entry.id === id),
      accompany(read) {
        accompany = read
        onCleanup(() => {
          if (accompany === read) accompany = undefined
        })
      },
      ...pages,
      appendSkillPrompt(skill, text, shown) {
        if (addSkillPrompt([skill], text, shown)) controller.restoreFocus()
      },
      sendSkillPrompt(ids, text, shown) {
        // The same send as the person's own: its model, effort, folder, server and permissions.
        const send = () => {
          // Without its skills nothing is added, and the person's unfinished text is not sent alone.
          if (!addSkillPrompt(ids, text, shown)) return
          controller.restoreFocus()

          if (!options?.queue?.editing())
            controller.submit(waitsItsTurn(adapter.working(), options?.queue?.delivery()))
        }

        // A field just opened still loads its stored draft, which would replace what is written before.
        setOneClick(() => send)
      },
    },
  }

  Object.defineProperties(model, {
    model: { get: () => adapter.controls().model },
    slashDisabledReason: { get: slashDisabledReason },
    planning: { get: planning },
    modelStatus: {
      get: () => {
        if (freeModelLimits.unresolved().length)
          return {
            text: language.t("session.modelStop.limitUnresolved"),
            retry: freeModelLimits.canRetryUnresolved()
              ? () => {
                  if (mode() === "normal" && freeModelLimits.allowUnresolvedRetry()) controller.submit()
                }
              : undefined,
          }

        const model = selectedModel()
        const limit = model && freeModelLimits.limit(model)

        if (!limit) return

        if (limit.resetAt === null)
          return {
            text: language.t("session.modelStop.limitUnknown"),
            changeModel: true,
            retry: () => {
              const current = selectedModel()

              if (mode() === "normal" && current && freeModelLimits.allowRetry(current)) controller.submit()
            },
          }
        const time = new Intl.DateTimeFormat(language.locale(), { timeStyle: "short" }).format(limit.resetAt)

        return { text: language.t("session.modelStop.limitLabel", { time }), changeModel: true }
      },
    },
  })

  if (!options?.inlineEdit) {
    command.register("composer-editor", () => [
      // The product has one choice of agent, so it takes the command and the keys that cycle agents elsewhere.
      ...(product()
        ? [
            {
              id: "agent.cycle",
              title: language.t("composer.loginom.plan"),
              description: language.t("composer.loginom.plan.on"),
              category: language.t("command.category.agent"),
              keybind: "mod+.",
              disabled: !planning() || !!planning()?.blocked || adapter.controls().model.loading,
              onSelect: () => planning()?.toggle(),
            },
            ...(finishedPlan()
              ? [
                  {
                    id: planCommands.build,
                    title: language.t("composer.loginom.plan.build"),
                    category: language.t("command.category.agent"),
                    disabled:
                      adapter.working() ||
                      mode() !== "normal" ||
                      !available() ||
                      adapter.controls().model.loading ||
                      modelLimited() ||
                      !submitView().canSubmit,
                    onSelect: buildPlan,
                  },
                  {
                    id: planCommands.revise,
                    title: language.t("composer.loginom.plan.correct"),
                    category: language.t("command.category.agent"),
                    disabled: adapter.working(),
                    onSelect: () => {
                      adapter.controls().agents.planning?.set(true)
                      controller.restoreFocus()
                    },
                  },
                ]
              : []),
          ]
        : []),
      {
        id: "file.attach",
        title: language.t("prompt.action.attachFile"),
        category: language.t("command.category.file"),
        keybind: "mod+u",
        editable: true,
        disabled: mode() !== "normal",
        onSelect: () => controller.attach(),
      },
      {
        id: "prompt.mode.toggle",
        title: language.t("command.prompt.mode.toggle"),
        category: language.t("command.category.session"),
        keybind: "mod+shift+x",
        onSelect: () => void controller.dispatch({ type: mode() === "normal" ? "mode.shell" : "mode.normal" }),
      },
      {
        id: "prompt.mode.shell",
        title: language.t("command.prompt.mode.shell"),
        category: language.t("command.category.session"),
        disabled: mode() === "shell",
        onSelect: () => void controller.dispatch({ type: "mode.shell" }),
      },
      {
        id: "prompt.mode.normal",
        title: language.t("command.prompt.mode.normal"),
        category: language.t("command.category.session"),
        disabled: mode() === "normal",
        onSelect: () => void controller.dispatch({ type: "mode.normal" }),
      },
    ])
  }

  // SAFETY: the `model` getter defined on the controller above completes `ComposerModel`.
  return Object.assign(model as ComposerModel, { modelLimited, extension })
}

function composerErrorMessage(language: ReturnType<typeof useLanguage>, cause: unknown) {
  if (Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message)) return cause.message

  if (
    Predicate.hasProperty(cause, "data") &&
    Predicate.hasProperty(cause.data, "message") &&
    Predicate.isString(cause.data.message) &&
    cause.data.message
  )
    return cause.data.message

  return language.t("common.requestFailed")
}

function openComment(
  item: { path: string; commentID?: string; commentOrigin?: "review" | "file" },
  links: Links,
  session: MountedSession | undefined,
  comments: ReturnType<typeof useComments>,
) {
  if (!item.commentID) return
  // The plugin that owns the comment's origin reveals it (the review diff or a file tab), keeping the conversation.
  // It opens first, so a preview it replaces unmounts before the request, which then waits for the view to answer.
  links.open({ href: item.path, origin: item.commentOrigin, exact: true, background: true, session })
  comments.open({ file: item.path, id: item.commentID })
}
