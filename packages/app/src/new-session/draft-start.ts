import { createEffect, createSignal } from "solid-js"
import type { ComposerModel } from "@/composer/model"

type Pending = {
  text: string
  file?: string
  /** An upload was seen, so its disappearance without the file means it failed. */
  uploaded: boolean
}

export function draftStartText(task: string, typed: string) {
  const own = typed.trim()

  return own && !own.startsWith(task) ? `${task}\n\n${own}` : own || task
}

export function draftStartStep(pending: Pending, draft: { value: string; attached: string[]; uploading: boolean }) {
  if (draft.value !== pending.text) return "drop"

  if (draft.uploading) return "uploading"

  if (!pending.file || draft.attached.includes(pending.file)) return "send"

  return pending.uploaded ? "lost" : "wait"
}

/** One click that fills the draft, attaches a file and sends, once the file has reached the server. */
type Draft = Pick<ComposerModel, "value" | "attachments" | "uploads" | "addAttachments" | "submit">

export function createDraftStart(model: Draft, insert: (text: string, origin: string) => void) {
  const [pending, setPending] = createSignal<Pending>()

  createEffect(() => {
    const current = pending()

    if (!current) return

    const step = draftStartStep(current, {
      value: model.value(),
      attached: model.attachments().map((attachment) => attachment.filename),
      uploading: model.uploads().length > 0,
    })

    if (step === "wait") return

    if (step === "uploading") {
      if (!current.uploaded) setPending({ ...current, uploaded: true })

      return
    }

    // A finished upload leaves the list a moment before its file is attached, so give the file that moment.
    if (step === "lost") {
      setTimeout(() => {
        if (!model.attachments().some((attachment) => attachment.filename === current.file))
          setPending((latest) => (latest === current ? undefined : latest))
      })

      return
    }

    setPending(undefined)

    if (step === "send") model.submit()
  })

  return (task: string, origin: string, file?: File) => {
    const text = draftStartText(task, model.value())
    insert(text, origin)

    if (file) model.addAttachments([file])
    setPending({ text, file: file?.name, uploaded: false })
  }
}
