import type { ProjectDocument } from "@loginom-ai-agent/loginom-agent/project-documents"

const kinds: Record<string, string> = {
  doc: "Word",
  docx: "Word",
  xls: "Excel",
  xlsx: "Excel",
  ppt: "PowerPoint",
  pptx: "PowerPoint",
}

/** What a person calls a file of this kind; nothing when its name has no extension. */
export function documentKind(name: string) {
  const extension = /\.([^.]+)$/.exec(name)?.[1]

  if (!extension) return

  return kinds[extension.toLowerCase()] ?? extension.toUpperCase()
}

export function documentSize(bytes: number, locale: string) {
  const [unit, size, digits] =
    bytes < 1024
      ? (["byte", bytes, 0] as const)
      : bytes < 1024 * 1024
        ? (["kilobyte", bytes / 1024, 0] as const)
        : (["megabyte", bytes / 1024 / 1024, 1] as const)

  return new Intl.NumberFormat(locale, { style: "unit", unit, maximumFractionDigits: digits }).format(size)
}

/**
 * Publishes the list, and asks again while a document's text is being prepared, for two minutes at most. A server that
 * has not opened the folder yet refuses at once, so a failed call is asked again for `grace` before it is an error.
 */
export async function watchDocuments(input: {
  list(signal: AbortSignal): Promise<readonly ProjectDocument[]>
  publish(documents: readonly ProjectDocument[]): void
  signal: AbortSignal
  interval?: number
  limit?: number
  grace?: number
}) {
  const deadline = Date.now() + (input.limit ?? 120_000)
  const ready = Date.now() + (input.grace ?? 15_000)

  while (!input.signal.aborted) {
    const documents = await input.list(input.signal).catch((error: unknown) => {
      if (!input.signal.aborted && Date.now() >= ready) throw error
    })

    if (input.signal.aborted) return

    if (documents) {
      input.publish(documents)

      if (!documents.some((document) => document.text.status === "preparing") || Date.now() >= deadline) return
    }

    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        input.signal.removeEventListener("abort", done)
        resolve()
      }
      const timer = setTimeout(done, input.interval ?? 1000)
      input.signal.addEventListener("abort", done, { once: true })
    })
  }
}
