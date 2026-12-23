import { createEffect, createMemo, createSignal, onCleanup, untrack, type Accessor } from "solid-js"
import { unwrap } from "solid-js/store"
import type { PromptAttachment } from "@opencode/client/promise"
import { SessionMessage } from "@opencode/schema/session-message"
import { uuid } from "@opencode/util/uuid"
import type { ComposerDelivery, ComposerQueue, ComposerSession } from "@/composer/adapter"
import type { ComposerStateTarget } from "@/composer/submission-state"
import { uploads } from "@/composer/attachments/uploads"
import { contextItemKey, type NoteContextItem, type TimelineQuoteSource } from "@/composer/schema"
import type { ContextItem, ImageAttachmentPart, Prompt } from "@/composer/state"
import { clonePrompt, promptLength } from "@/composer/prompt-parts"
import { buildPromptRequest } from "@/composer/request"
import { commentContextItem, formatPromptComment, readPromptPresentation } from "@/composer/comment-note"
import { type BlobReference, blobDataUrl } from "@/runtime/persistence/drafts"
import { pinPromptMedia } from "@/composer/media"
import { extractPromptContext, extractPromptFromMessage } from "@/composer/prompt"
import { useData } from "@/runtime/server/current"
import { useServerSDK } from "@/runtime/server/client"
import { useWorkspaceLocation } from "@/workspaces/location"
import { useLanguage } from "@/runtime/i18n/language"
import { showToast } from "@/shell/notifications/toast"
import {
  createQueueState,
  editableQueueItem,
  editingAttempt,
  editingID,
  holdsQueue,
  isComposerAttachment,
  isPristine,
  mergePrompt,
  QUEUE_MUTATION_TIMEOUT_MS,
  queuedPromptNotes,
  queuedPromptText,
  transitionQueue,
  viewQueue,
  type ActiveOperation,
  type EditOperation,
  type QueueEffect,
  type QueueEvent,
  type QueueMutationStage,
  type QueueToastKey,
  type QueuedPrompt,
  type RejectedPromptContext,
} from "./queue-machine"

export function createSessionQueue(input: {
  sessionID: string
  draft: ComposerStateTarget
  editDraft: ComposerStateTarget
  working: Accessor<boolean>
  behavior: Accessor<ComposerDelivery>
  modelLimited: Accessor<boolean>
  restoreFocus: (cursor: number) => void
  focusEdit: (cursor: number) => void
  background: NonNullable<ComposerSession["background"]>
}) {
  const data = useData()
  const server = useServerSDK()
  const location = useWorkspaceLocation()
  const language = useLanguage()
  const recoveryLifetime = new AbortController()
  const [recovering, setRecovering] = createSignal(false)
  const [composer, setComposer] = input.draft.store
  const savedEdits = () => composer().queueEdits ?? []

  type SavedEdit = ReturnType<typeof savedEdits>[number]

  const putSavedEdit = (edit: SavedEdit) =>
    setComposer("queueEdits", [edit, ...savedEdits().filter((saved) => saved.id !== edit.id)])

  const restoring = new Set<string>()

  const discardSavedEdit = (id: string) => {
    const edits = savedEdits()
    const remaining = edits.filter((edit) => edit.id !== id)

    restoring.delete(id)

    if (remaining.length !== edits.length) setComposer("queueEdits", remaining.length ? remaining : undefined)
  }

  const queued = createMemo(() =>
    data.session.pending
      .list(input.sessionID)
      .filter((item): item is QueuedPrompt => item.type === "user" && item.delivery === "queue"),
  )

  const [state, setState] = createSignal(createQueueState(untrack(queued)))
  const view = createMemo(() => viewQueue(state(), { working: input.working(), behavior: input.behavior() }))
  // OS handles for the machine's expiry timers, keyed by its expiry IDs.
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  // The bound on the operation in flight, and each running operation's progress, keyed by attempt.
  let mutationTimer: ReturnType<typeof setTimeout> | undefined
  const runs = new Map<number, MutationProgress>()
  let opening: { id: string } | undefined
  let hold: ReturnType<typeof createHold> | undefined

  function createHold() {
    const target = { sessionID: input.sessionID, token: uuid() }
    let pending: Promise<void> | undefined

    const acquire = (inboxID?: string) => {
      const send = () =>
        server.api.experimental.session.inbox.hold(
          { ...target, active: true, inboxID },
          { signal: AbortSignal.timeout(10_000) },
        )

      const request = pending ? pending.catch(() => undefined).then(send) : send()

      pending = request

      return request.finally(() => {
        if (pending === request) pending = undefined
      })
    }

    const timer = setInterval(() => {
      if (!pending) void acquire().catch(() => undefined)
    }, 10_000)

    const stopRenewal = () => clearInterval(timer)

    return {
      acquire,
      stopRenewal,
      release: () => {
        stopRenewal()
        // A late acquire must settle before we release its token.
        void Promise.resolve(pending)
          .catch(() => undefined)
          .then(() => server.api.experimental.session.inbox.hold({ ...target, active: false }))
          .catch(() => undefined)
      },
    }
  }

  const releaseUnusedHold = () => {
    if (opening || holdsQueue(state())) return

    hold?.release()
    hold = undefined
  }

  // Effects read and write the composer, so neither the transition nor its effects subscribe the caller.
  const dispatch = (event: QueueEvent) =>
    untrack(() => {
      if ((event.type === "steer.requested" || event.type === "steer-first.requested") && input.modelLimited()) return

      const next = transitionQueue(state(), event)
      setState(next.state)
      releaseUnusedHold()
      next.effects.forEach(perform)
    })

  const editNotes = () =>
    input.editDraft.context.items().filter(
      (item): item is NoteContextItem & { key: string } => item.type === "note" && item.data !== undefined,
    )

  const saveUnsentEdit = (prompt: Prompt, notes: readonly NoteContextItem[]) => {
    const id = uuid()

    putSavedEdit({ id, unsent: true, prompt: clonePrompt(prompt), context: [...notes] })

    return id
  }

  const notifyEdit = (key: QueueToastKey, id?: string) =>
    showToast({
      title: language.t(key),
      actions: id
        ? [{ label: language.t("session.queue.recoverRejected"), onClick: () => void recover(id) }]
        : undefined,
    })

  const restoreRejectedContext = (recovery: RejectedPromptContext) => {
    const context: ContextItem[] = [...input.draft.context.items()]
    const sources = new Map<string, TimelineQuoteSource>()

    for (const item of recovery.context) {
      const key = contextItemKey(item)

      const occupied = context.some(
        (current) =>
          contextItemKey(current) === key || (item.commentID !== undefined && current.commentID === item.commentID),
      )

      const restored = occupied ? { ...item, commentID: uuid() } : item
      const source = recovery.sources?.find((entry) => entry.key === key)?.source

      context.push(restored)

      if (source) sources.set(contextItemKey(restored), source)
    }

    input.draft.context.replace(context)
    sources.forEach((source, key) => input.draft.quoteSource.add(key, source))
    discardSavedEdit(recovery.id)
  }

  const perform = (effect: QueueEffect) => {
    if (effect.type === "draft.load") {
      uploads.cancelScope(unwrap(input.editDraft.store[0]()))
      input.editDraft.context.replace(queuedPromptNotes(effect.item).map((note) => commentContextItem(note)))
      input.editDraft.set(effect.prompt, effect.cursor)
      input.focusEdit(effect.cursor)

      return
    }

    if (effect.type === "edit.close") {
      const current = input.editDraft.current()
      const notes = editNotes()
      const saved = effect.keep && !isPristine(effect.keep, current, notes) ? saveUnsentEdit(current, notes) : undefined

      uploads.cancelScope(unwrap(input.editDraft.store[0]()))
      input.editDraft.reset()
      input.editDraft.context.replace([])

      if (effect.focus) input.restoreFocus(input.draft.cursor() ?? promptLength(input.draft.current()))

      if (effect.key || saved) notifyEdit(effect.key ?? "session.queue.noLongerPending", saved)

      return
    }

    if (effect.type === "edit.recover") {
      const saved = saveUnsentEdit(effect.prompt, effect.notes)

      if (effect.key) notifyEdit(effect.key, saved)

      return
    }

    if (effect.type === "draft.pinned") {
      const current = input.editDraft.current()
      input.editDraft.set(
        current.map((part) => {
          const blob = part.type === "image" ? effect.blobs.get(part.id) : undefined

          return blob && part.type === "image" ? { ...part, blob } : part
        }),
        input.editDraft.cursor() ?? promptLength(current),
      )

      return
    }

    if (effect.type === "draft.merge" || effect.type === "draft.recover") {
      const prompt = mergePrompt(input.draft.current(), effect.prompt)
      input.draft.set(prompt, promptLength(prompt))

      if (effect.type === "draft.recover") return restoreRejectedContext(effect.recovery)

      effect.context.forEach((item) => input.draft.context.add(item))

      if (effect.focus !== false) input.restoreFocus(promptLength(prompt))

      return
    }

    if (effect.type === "media.pin") {
      // Images the user removed meanwhile stay removed; a pin for a row no longer open is rejected by the machine.
      void pinPromptMedia([...effect.attachments]).then(
        (pinned) =>
          dispatch({
            type: "edit.mediaPinned",
            attempt: effect.attempt,
            blobs: new Map(
              pinned.flatMap((part): [string, BlobReference][] =>
                part.type === "image" ? [[part.id, part.blob]] : [],
              ),
            ),
          }),
        () => undefined,
      )

      return
    }

    if (effect.type === "mutation.run") {
      const attempt = effect.operation.attempt
      const progress: MutationProgress = { controller: new AbortController(), hidden: [], stage: "running" }
      runs.set(attempt, progress)

      return void run(effect.operation, progress).finally(() => runs.delete(attempt))
    }

    if (effect.type === "mutation.abort") return runs.get(effect.attempt)?.controller.abort()

    if (effect.type === "mutation.timer.start") {
      clearTimeout(mutationTimer)
      mutationTimer = setTimeout(() => {
        const progress = runs.get(effect.attempt)

        dispatch({
          type: "mutation.timed-out",
          attempt: effect.attempt,
          hidden: progress ? [...progress.hidden] : [],
          stage: progress?.stage ?? "running",
        })
      }, QUEUE_MUTATION_TIMEOUT_MS)

      return
    }

    if (effect.type === "mutation.timer.clear") {
      clearTimeout(mutationTimer)
      mutationTimer = undefined

      return
    }

    if (effect.type === "timer.start") {
      timers.set(
        effect.expiry,
        setTimeout(() => {
          timers.delete(effect.expiry)
          dispatch({ type: "gone.expired", expiry: effect.expiry })
        }, 30_000),
      )

      return
    }

    if (effect.type === "timer.clear") {
      clearTimeout(timers.get(effect.expiry))
      timers.delete(effect.expiry)

      return
    }

    if (effect.type === "timer.clearAll") {
      timers.forEach(clearTimeout)
      timers.clear()
      clearTimeout(mutationTimer)
      mutationTimer = undefined

      return
    }

    showToast({ title: language.t(effect.key) })
  }

  // Runs the operation in flight and reports its progress. Each report carries the operation's attempt, so the machine
  // ignores one that arrives after the operation stopped being current.
  const run = async (operation: ActiveOperation, progress: MutationProgress) => {
    const attempt = operation.attempt

    if (operation.type === "steer") {
      // A steer can wait behind another queue operation while the model's limit starts. Its row returns, and the
      // composer's limit warning says why.
      if (input.modelLimited())
        return Promise.resolve().then(() => dispatch({ type: "mutation.failed", attempt, hidden: [], quiet: true }))

      const background = input.background()

      return server.api.session.inbox
        .update({ sessionID: input.sessionID, inboxID: operation.id, delivery: "steer" })
        .then(
          () => {
            void background?.move()
            dispatch({ type: "mutation.succeeded", attempt })
          },
          () => dispatch({ type: "mutation.failed", attempt, hidden: [] }),
        )
    }

    if (operation.type === "remove") {
      const { sessionID } = input
      const inboxID = operation.id
      const signal = progress.controller.signal
      let observed: "session.inbox.delivered" | "session.inbox.cancelled" | undefined

      const stop = server.event.listen((event) => {
        if (
          (event.type === "session.inbox.delivered" || event.type === "session.inbox.cancelled") &&
          event.data.sessionID === sessionID &&
          event.data.inboxID === inboxID
        )
          observed = event.type
      })

      try {
        await server.api.session.inbox.cancel({ sessionID, inboxID }, { signal })
        progress.hidden.push(inboxID)

        let delivered = observed === "session.inbox.delivered"

        if (!observed) {
          try {
            const message = await server.api.session.message.get({ sessionID, messageID: inboxID }, { signal })
            delivered = message.type === "user"
          } catch (error) {
            if (!(error instanceof Error && error.name === "MessageNotFoundError")) throw error
          }
        }

        dispatch(
          delivered
            ? { type: "mutation.failed", attempt, hidden: progress.hidden, conflict: "delivered" }
            : { type: "mutation.succeeded", attempt },
        )
      } catch {
        dispatch({ type: "mutation.failed", attempt, hidden: progress.hidden })
      } finally {
        stop()

        if (!observed && progress.hidden.length) {
          data.session.pending.invalidate(sessionID)
          void data.session.pending
            .sync(sessionID)
            .then(() => {
              data.session.message.invalidate(sessionID)

              return data.session.message.sync(sessionID)
            })
            .catch(() => undefined)
        }
      }

      return
    }

    if (operation.type === "undo") {
      const source = { id: operation.item.id, ...operation.item.payload }
      const context = extractPromptContext(source, { directory: location().directory })

      await undoQueuedPrompt({
        prompt: extractPromptFromMessage(source, {
          directory: location().directory,
          attachmentName: language.t("common.attachment"),
          sessionTitle: (id) => data.session.get(id)?.title,
        }),
        signal: progress.controller.signal,
        cancelInboxItem: () => {
          progress.stage = "committed"

          return server.api.session.inbox.cancel({ sessionID: input.sessionID, inboxID: operation.item.id })
        },
      }).then(
        (prompt) =>
          dispatch({ type: "mutation.undone", attempt, prompt, context: [...context.comments, ...context.files] }),
        () => dispatch({ type: "mutation.failed", attempt, hidden: [] }),
      )
      await data.session.pending.sync(input.sessionID).catch(() => undefined)

      return
    }

    const result = await (
      operation.type === "reorder" ? rewrite(attempt, progress, [...operation.inboxIDs]) : sendEdit(operation, progress)
    ).then(
      () => ({ type: "mutation.succeeded" as const, attempt }),
      (error) => ({
        type: "mutation.failed" as const,
        attempt,
        hidden: progress.hidden,
        conflict: error instanceof Error && error.name === "ConflictError" ? ("unavailable" as const) : undefined,
      }),
    )

    if (result.type === "mutation.succeeded") progress.stage = "settled"

    data.session.pending.invalidate(input.sessionID)
    // The rows keep their optimistic state until the server's queue has caught up.
    await data.session.pending.sync(input.sessionID).catch(() => undefined)
    dispatch(result)
  }

  const sendEdit = async (operation: EditOperation & { attempt: number }, progress: MutationProgress) => {
    const signal = progress.controller.signal
    const directory = location().directory

    const replacement = await editedPromptInput(
      directory,
      operation.item,
      operation.prompt,
      operation.raw,
      operation.notes,
    )

    const context = operation.notes.length
      ? extractPromptContext(
          {
            metadata: replacement.metadata,
            files: replacement.files.map(({ uri, ...file }) => ({ ...file, source: { type: "uri", uri } })),
          },
          { directory },
        )
      : undefined

    const saved = context
      ? {
          id: operation.original,
          prompt: await pinPromptMedia(operation.prompt),
          context: [
            ...operation.notes,
            ...context.comments.filter((comment) => comment.type !== "note" || comment.data === undefined),
            ...context.files,
          ],
        }
      : undefined

    signal.throwIfAborted()
    const target = { sessionID: input.sessionID, inboxID: operation.original }
    const previous = savedEdits().find((edit) => edit.id === operation.original)

    if (saved) putSavedEdit(saved)

    try {
      await server.api.session.inbox.edit({ ...replacement, ...target, delivery: operation.delivery }, { signal })
    } catch (error) {
      if (
        saved &&
        savedEdits().some((edit) => edit.id === saved.id) &&
        error instanceof Error &&
        error.name === "ConflictError"
      ) {
        if (previous) putSavedEdit(previous)
        else discardSavedEdit(saved.id)
      }

      throw error
    }

    if (!saved) discardSavedEdit(operation.original)
    dispatch({ type: "mutation.admitted", attempt: operation.attempt })

    if (operation.delivery === "steer") void input.background()?.move()
  }

  const rewrite = async (attempt: number, progress: MutationProgress, inboxIDs: string[]) => {
    const signal = progress.controller.signal
    signal.throwIfAborted()
    const pending = await server.api.session.inbox.list({ sessionID: input.sessionID })
    signal.throwIfAborted()

    if (pending.some((item) => item.delivery === "queue" && item.type !== "user"))
      throw new Error("Queued control items block reordering")
    const current = pending.filter((item): item is QueuedPrompt => item.type === "user" && item.delivery === "queue")
    const ordered = inboxIDs.flatMap((id) => current.filter((item) => item.id === id))

    if (ordered.length !== current.length || ordered.length !== inboxIDs.length)
      throw new Error("Queued prompts changed before reordering")
    const changed = ordered.findIndex((item, index) => item.id !== current[index]?.id)

    if (changed < 0) return

    // Existing inbox APIs cannot reorder rows, so replace only the changed suffix. A replacement
    // can fail (its file may be gone), so withdraw the ones already sent to keep the queue intact.
    // Each ID is recorded before sending: the server can admit a prompt whose response then fails.
    const replacements: string[] = []

    const withdraw = () =>
      Promise.all(
        replacements.map((inboxID) =>
          server.api.session.inbox.cancel({ sessionID: input.sessionID, inboxID }).then(
            () => {
              discardSavedEdit(inboxID)
              progress.hidden.push(inboxID)
            },
            () => undefined,
          ),
        ),
      )

    // A rewrite stopped by its bound withdraws what it sent, as a failed one does.
    const stopped = async () => {
      if (!signal.aborted) return
      await withdraw()
      signal.throwIfAborted()
    }

    const moved = Object.fromEntries(ordered.slice(changed).map((item) => [item.id, SessionMessage.ID.create()]))

    dispatch({ type: "mutation.moved", attempt, moved })

    for (const item of ordered.slice(changed)) {
      const admission = {
        id: moved[item.id],
        sessionID: input.sessionID,
        text: item.payload.text,
        files: item.payload.files?.map((file) => ({
          uri: storedFileUri(file),
          name: file.name,
          description: file.description,
          mention: file.mention,
        })),
        agents: item.payload.agents,
        skills: item.payload.skills,
        metadata: item.payload.metadata,
        delivery: "queue" as const,
        resume: false,
      }

      const id = admission.id ?? SessionMessage.ID.create()

      await stopped()
      const saved = savedEdits().find((edit) => edit.id === item.id)

      if (saved) putSavedEdit({ ...saved, id })

      replacements.push(id)
      await data.session.prompt({ ...admission, id }).catch(async (error) => {
        await withdraw()
        throw error
      })
    }

    await stopped()
    // Every copy is in, so the originals must go, however long that takes, or the queue holds both.
    progress.stage = "committed"

    for (const item of current.slice(changed)) {
      await server.api.session.inbox.cancel({ sessionID: input.sessionID, inboxID: item.id })
      discardSavedEdit(item.id)
      progress.hidden.push(item.id)
    }
  }

  createEffect(() => {
    const items = queued()
    const openingID = opening?.id

    if (openingID && !items.some((item) => item.id === openingID)) opening = undefined

    dispatch({ type: "inbox.synced", items })
  })

  const findRecoverableEdit = async (signal: AbortSignal) => {
    const unsent = savedEdits().find((item) => item.unsent && !restoring.has(item.id))

    if (unsent) return unsent

    const { sessionID } = input
    const pending = await server.api.session.inbox.list({ sessionID }, { signal })

    for (const edit of savedEdits()) {
      if (restoring.has(edit.id) || pending.some((item) => item.id === edit.id)) continue

      if (edit.unsent) return edit

      try {
        await server.api.session.message.get({ sessionID, messageID: edit.id }, { signal })
        discardSavedEdit(edit.id)
      } catch (error) {
        if (!(error instanceof Error && error.name === "MessageNotFoundError")) throw error

        if (data.session.input.has(sessionID, edit.id)) continue

        return savedEdits().find((item) => item.id === edit.id)
      }
    }
  }

  const recover = async (inboxID?: string) => {
    if (recovering() || (inboxID && restoring.has(inboxID))) return

    if (input.draft.mode.current() === "shell") {
      showToast({ title: language.t("session.queue.undoShell") })

      return
    }

    const signal = recoveryLifetime.signal
    setRecovering(true)

    try {
      const source = inboxID ? savedEdits().find((edit) => edit.id === inboxID) : await findRecoverableEdit(signal)

      if (signal.aborted) return

      if (!source) {
        showToast({ title: language.t("session.queue.noRejectedPrompt") })

        return
      }

      if (input.draft.mode.current() === "shell") {
        showToast({ title: language.t("session.queue.undoShell") })

        return
      }

      restoring.add(source.id)
      dispatch({
        type: "draft.recover",
        prompt: source.prompt,
        recovery: { id: source.id, context: source.context ?? source.notes ?? [], sources: source.sources },
      })
    } catch {
      if (!signal.aborted) showToast({ title: language.t("common.requestFailed") })
    } finally {
      setRecovering(false)
    }
  }

  const stopRecoveryEvents = server.event.listen((event) => {
    if (event.type !== "session.inbox.delivered" && event.type !== "session.inbox.cancelled") return

    if (event.data.sessionID !== input.sessionID) return

    if (event.type === "session.inbox.cancelled" && event.data.reason) return

    discardSavedEdit(event.data.inboxID)
  })

  onCleanup(() => {
    stopRecoveryEvents()
    recoveryLifetime.abort()
    opening = undefined
    hold?.stopRenewal()
    dispatch({ type: "dispose" })
  })

  const reverted = () => !!data.session.get(input.sessionID)?.revert

  const edit = (id: string) => {
    if (editingID(state()) === id || opening?.id === id) return true

    if (!editableQueueItem(state(), id)) return false

    if (reverted()) {
      dispatch({ type: "edit.start", id, reverted: true })

      return false
    }

    const attempt = { id }
    opening = attempt
    hold ??= createHold()

    void hold.acquire(id).then(
      () => {
        if (opening !== attempt) return
        opening = undefined
        dispatch({ type: "edit.start", id, reverted: reverted() })
      },
      (error) => {
        if (opening !== attempt) return
        opening = undefined
        releaseUnusedHold()

        const conflict = error instanceof Error && error.name === "ConflictError"
        showToast({ title: language.t(conflict ? "session.queue.noLongerPending" : "common.requestFailed") })

        if (conflict) {
          data.session.pending.invalidate(input.sessionID)
          void data.session.pending.sync(input.sessionID).catch(() => undefined)
        }
      },
    )

    return true
  }

  const confirmEdit: ComposerQueue["confirmEdit"] = (delivery, check) => {
    const attempt = editingAttempt(state())

    if (attempt === undefined) return
    const notes = editNotes()
    const isCurrent = () => editingAttempt(state()) === attempt

    const confirm = () => {
      opening = undefined
      dispatch({
        type: "edit.confirm",
        delivery,
        reverted: reverted(),
        prompt: clonePrompt(input.editDraft.current()),
        notes,
      })
    }

    if (notes.length) return check({ notes, isCurrent, confirm })
    confirm()
  }

  return {
    hasSavedEdits: () => savedEdits().length > 0,
    recovery: { save: putSavedEdit, discard: discardSavedEdit },
    recovering,
    recover,
    count: () => view().rows.length,
    delivery: () => view().delivery,
    alternate: () => view().alternate,
    editAlternate: () => (editNotes().length ? ("steer" as const) : undefined),
    editing: () => view().editing,
    openingEdit: () => opening?.id,
    cancelOpeningEdit: () => {
      opening = undefined
      releaseUnusedHold()
    },
    confirmEdit,
    cancelEdit: () => dispatch({ type: "edit.cancel" }),
    editFirst: () => {
      const first = view().rows[0]

      if (!first) return false

      return edit(first.id)
    },
    rows: () => view().rows,
    moved: () => view().moved,
    busy: () => view().busy,
    undoing: () => view().undoing,
    working: input.working,
    steer: (id: string) => dispatch({ type: "steer.requested", id }),
    steerFirst: () => dispatch({ type: "steer-first.requested" }),
    remove: (id: string) => dispatch({ type: "remove.requested", id }),
    undo: (id: string) => dispatch({ type: "undo.requested", id, mode: input.draft.mode.current() }),
    edit,
    reorder: (inboxIDs: string[]) => dispatch({ type: "reorder.requested", inboxIDs, reverted: reverted() }),
    first: (id: string) => dispatch({ type: "first.requested", id, reverted: reverted() }),
  }
}

export type SessionQueue = ReturnType<typeof createSessionQueue>

// What a running operation has done so far: the IDs it withdrew or cancelled, and how far it got.
type MutationProgress = { controller: AbortController; hidden: string[]; stage: QueueMutationStage }

// The slice of the queue the panel renders and drives. Without `moved`, a replaced row closes and its replacement opens.
export type SessionQueueView = Pick<
  SessionQueue,
  | "rows"
  | "editing"
  | "openingEdit"
  | "cancelOpeningEdit"
  | "working"
  | "busy"
  | "steer"
  | "remove"
  | "undo"
  | "edit"
  | "reorder"
> &
  Partial<Pick<SessionQueue, "moved">>

// Pin `media:<hash>` attachments before cancelling: the cancel releases the item's blob refs and sweeps blobs
// nothing else references, so a pin that fails leaves the item queued.
// An undo stopped while its media loads leaves the item queued.
export async function undoQueuedPrompt<A>(input: {
  prompt: Prompt
  signal?: AbortSignal
  cancelInboxItem: () => Promise<A>
}): Promise<Prompt> {
  const pinned = await pinPromptMedia(input.prompt)
  input.signal?.throwIfAborted()
  await input.cancelInboxItem()

  return pinned
}

// A stored file re-admits by the URI it came from, as the TUI does, so a file:// reference keeps its
// provenance (review comment files stay recognizable) instead of turning into an inline snapshot.
function storedFileUri(file: PromptAttachment) {
  const source = file.source

  return source?.type === "uri" ? source.uri : "uri" in file ? file.uri : `data:${file.mime};base64,${file.data}`
}

// Confirming an edit submits the current composer content as the replacement:
// mentions and attachments are parsed like a normal submission, so removed
// attachments drop and added ones join. Stored file mentions and context files
// the composer cannot show are preserved. Structured notes are edited as chips
// and serialized from the edit's note context. Ambient review comments belong
// to the next fresh prompt.
async function editedPromptInput(
  directory: string,
  item: QueuedPrompt | undefined,
  prompt: Prompt,
  text: string,
  editedNotes: readonly NoteContextItem[],
) {
  const images = await Promise.all(
    prompt
      .filter((part): part is ImageAttachmentPart => part.type === "image")
      .map(async (part) => ({ ...part, dataUrl: await blobDataUrl(part.blob, part.mime) })),
  )

  const request = buildPromptRequest({
    prompt,
    context: editedNotes.map((note) => ({ ...note, key: contextItemKey(note) })),
    images,
    text,
    sessionDirectory: directory,
  })

  const payload = item?.payload
  const rebuildContext = queuedPromptNotes(item).length > 0
  // Copy the other comments' text and metadata while keeping their server-stored file references.

  const otherComments = rebuildContext
    ? (readPromptPresentation(payload?.metadata)?.comments ?? []).filter(
        (comment) => comment.type !== "note" || comment.data === undefined,
      )
    : []

  const display = item && !rebuildContext ? queuedPromptText(item) : ""
  const suffix = payload && display && payload.text.startsWith(display) ? payload.text.slice(display.length) : ""
  const legacyComments = suffix ? payload?.metadata?.["comments"] : undefined

  const mention = (value: { start: number; end: number; text: string } | undefined) => {
    if (!value) return undefined
    const start = text.indexOf(value.text)

    if (start < 0) return undefined

    return { text: value.text, start, end: start + value.text.length }
  }

  // Structured mentions degrade to plain text in the editor, so an original
  // agent or skill reference survives the edit as long as its mention text
  // still appears; newly typed structured mentions come from the request.
  const agents = [
    ...(payload?.agents?.filter(
      (agent) =>
        (!agent.mention || text.includes(agent.mention.text)) &&
        !request.agents.some((entry) => entry.name === agent.name),
    ) ?? []),
    ...request.agents,
  ]

  const skills = [
    ...(payload?.skills?.filter(
      (skill) =>
        (!skill.mention || text.includes(skill.mention.text)) && !request.skills.some((entry) => entry.id === skill.id),
    ) ?? []),
    ...request.skills,
  ]

  return {
    text: rebuildContext
      ? [request.text, ...otherComments.map(formatPromptComment)].filter(Boolean).join("\n")
      : request.text + suffix,
    files: [
      // A stored file whose mention the edit deleted is dropped; unmentioned context stays.
      ...(payload?.files
        ?.filter(
          (file) =>
            !isComposerAttachment(file) &&
            (!file.mention || text.includes(file.mention.text)) &&
            !request.files.some((entry) => entry.uri === storedFileUri(file)),
        )
        .map((file) => ({
          uri: storedFileUri(file),
          name: file.name,
          description: file.description,
          mention: mention(file.mention),
        })) ?? []),
      ...request.files.map((file) => ({
        uri: file.uri,
        name: file.name,
        description: file.description,
        mention: file.mention,
      })),
    ],
    agents: agents.map((agent) => ({ name: agent.name, mention: mention(agent.mention) })),
    skills: skills.map((skill) => ({ id: skill.id, mention: mention(skill.mention) })),
    // Record exactly the comments that still contribute model-visible context.
    metadata: {
      // An edited prompt is no longer the prefilled request its short line names.
      ...Object.fromEntries(Object.entries(payload?.metadata ?? {}).filter(([key]) => key !== "shownText")),
      comments: request.comments.length
        ? [...request.comments, ...otherComments, ...(Array.isArray(legacyComments) ? legacyComments : [])]
        : (legacyComments ?? otherComments),
      displayText: request.displayText,
      attachments: request.attachments,
    },
  }
}
