import { createEffect, createMemo, createSignal, on, onMount, untrack, type Accessor } from "solid-js"
import { useDialog } from "@opencode/ui/context/dialog"
import type { ComposerControls } from "@/composer/adapter"
import { setCursorPosition } from "@/composer/editor/dom"
import { promptLength } from "@/composer/prompt-parts"
import { createComposerModel } from "@/composer/model"
import { createMemoryComposerState } from "@/composer/state"
import { useSettings } from "@/settings/model"
import { useLanguage } from "@/runtime/i18n/language"
import { useServer } from "@/runtime/server/current"
import { useCommand } from "@/shell/commands/command"
import { useTabs } from "@/shell/tabs/tabs"
import { createActiveComposerAdapter } from "./adapter"
import { useComposerFocus } from "./focus"
import { needsRealComposerFocus } from "./focus-machine"
import { createSessionQueue } from "./queue"
import { queueRecoveryRequests } from "./queue-recovery"
import { createSessionComposerRegionController } from "./session-composer-region-controller"

export function createSessionComposerController(input: {
  sessionID: string
  sessionKey: Accessor<string>
  controls: Accessor<ComposerControls>
  dock: Parameters<typeof createSessionComposerRegionController>[0]
}) {
  const settings = useSettings()
  const dialog = useDialog()
  const language = useLanguage()
  const command = useCommand()
  const recovery = queueRecoveryRequests(useTabs(), useServer().key, input.sessionID)
  const focus = useComposerFocus(input.sessionID)
  const region = createSessionComposerRegionController(input.dock)
  const [editor, setEditor] = createSignal<HTMLDivElement>()
  const [editEditor, setEditEditor] = createSignal<HTMLDivElement>()
  const editDraft = createMemoryComposerState()

  const focusAt = (element: Accessor<HTMLDivElement | undefined>, cursor: number) => {
    requestAnimationFrame(() => {
      const target = element()

      if (!target?.isConnected) return
      target.focus()
      setCursorPosition(target, cursor)
    })
  }

  const background = () => input.dock.state.background.steer(input.sessionID)

  const adapter = createActiveComposerAdapter({
    sessionID: input.sessionID,
    sessionKey: input.sessionKey,
    controls: input.controls,
    submitted: region.onResponseSubmit,
    background,
    setEditor: (element) => {
      setEditor(element)
      region.setPromptRef(element)
    },
  })

  const queue = createSessionQueue({
    sessionID: input.sessionID,
    draft: adapter.state,
    editDraft,
    working: adapter.working,
    behavior: settings.general.followUpBehavior,
    modelLimited: (): boolean => composer.modelLimited(),
    background,
    restoreFocus: (cursor) => focusAt(editor, cursor),
    focusEdit: (cursor) => focusAt(editEditor, cursor),
  })

  const composer = createComposerModel(adapter, { queue: { ...queue, editing: () => undefined } })

  const queueEditor = createComposerModel(
    { ...adapter, state: editDraft, setEditor: setEditEditor },
    { queue: { ...queue, alternate: queue.editAlternate }, inlineEdit: true },
  )

  const editable = createMemo(() => region.showComposer() && !region.child())

  createEffect(() => {
    const id = recovery.pending()[0]

    if (!id || !adapter.ready() || queue.recovering()) return

    untrack(() => {
      recovery.take()
      void queue.recover(id)
    })
  })

  command.register("queue-recovery", () =>
    queue.hasSavedEdits()
      ? [
          {
            id: "session.queue.recoverRejected",
            title: language.t("session.queue.recoverRejected"),
            disabled: !adapter.ready() || queue.recovering(),
            onSelect: () => queue.recover(),
          },
        ]
      : [],
  )

  // This controller is recreated when a session becomes active, which is when its composer takes focus
  // (focus-machine.ts). It waits for the draft, the editor and any request dock or dialog to clear.
  focus.bindReal({ target: () => input.sessionID, element: editor, editable })
  onMount(() => focus.dispatch({ type: "real.mounted", target: input.sessionID }))
  createEffect(() => {
    if (!needsRealComposerFocus(focus.state(), input.sessionID)) return

    if (!adapter.ready() || !editor() || !editable() || dialog.active) return
    const cursor = untrack(() => adapter.state.cursor() ?? promptLength(adapter.state.current()))
    focus.dispatch({ type: "real.ready", target: input.sessionID, cursor })
  })
  // Requests hide the view without disposing its draft or queue edit.
  createEffect(on(editable, () => composer.clearDrag()))

  return {
    region,
    queue,
    queueEditor,
    composer,
    drop: {
      active: () => editable() && composer.state.drag === "active",
      input: () => composer.model.selection.current()?.capabilities.input,
    },
  }
}

export type SessionComposerController = ReturnType<typeof createSessionComposerController>
