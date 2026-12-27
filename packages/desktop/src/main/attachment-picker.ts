import { randomUUID } from "node:crypto"
import { createAttachmentReceipt } from "@loginom-ai-agent/loginom-host/attachment-receipt"
import { fileError, hostException } from "@loginom-ai-agent/loginom-host/errors"
import { binaryReferenceMime } from "@opencode-ai/app/file-picker"
import { constants } from "node:fs"
import { open, stat } from "node:fs/promises"
import { basename } from "node:path"
import { nativeT } from "./native-translations"

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

export function createPickedFileAuthorizations(
  read: (path: string, maxBytes: number) => Promise<ArrayBuffer> = readAttachment,
  budget = MAX_ATTACHMENT_BYTES,
) {
  const selections = new Map<string, { sender: number; paths: Set<string>; remaining: number }>()

  return {
    add(sender: number, paths: string[]) {
      const token = randomUUID()
      selections.set(token, { sender, paths: new Set(paths), remaining: budget })
      return token
    },
    async read(sender: number, token: string, path: string) {
      const selection = selections.get(token)
      if (selection?.sender !== sender || !selection.paths.delete(path))
        throw new Error(nativeT("desktop.picker.error.notSelected"))
      const bytes = await read(path, selection.remaining)
      selection.remaining -= bytes.byteLength
      if (selection.paths.size === 0) selections.delete(token)
      return bytes
    },
    release(sender: number, token: string) {
      if (selections.get(token)?.sender === sender) selections.delete(token)
    },
  }
}

export async function referenceAttachment(path: string, expected?: { size: number; lastModified: number }) {
  const reference = await createAttachmentReceipt(path, expected)
  return { ...reference, mime: binaryReferenceMime(reference.filename) ?? reference.mime }
}

export async function describePickedFiles(paths: string[]) {
  return Promise.all(
    paths.map(async (path) => {
      const info = await stat(path)
      const name = basename(path)
      if (binaryReferenceMime(name) || (info.size > 16 * 1024 * 1024 && !name.toLowerCase().endsWith(".lgp")))
        return { path, name, ...(await referenceAttachment(path)) }
      return { path, name, size: info.size }
    }),
  )
}

export function assertAttachmentBudget(files: { size: number; kind?: string }[]) {
  const total = files.reduce((sum, file) => sum + (file.kind === "local_reference" ? 0 : file.size), 0)
  if (total <= MAX_ATTACHMENT_BYTES) return
  throw new Error(nativeT("desktop.picker.error.sizeLimit", { limit: MAX_ATTACHMENT_BYTES / 1024 / 1024 }))
}

export async function readAttachment(filePath: string, maxBytes = MAX_ATTACHMENT_BYTES, openFile = open) {
  try {
    const file = await openFile(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    try {
      const info = await file.stat()
      if (!info.isFile()) throw hostException("LOGINOM_FILE_NOT_REGULAR")
      if (info.size > maxBytes) throw hostException("LOGINOM_FILE_TOO_LARGE")
      const bytes = Buffer.alloc(info.size)
      let offset = 0
      while (offset < info.size) {
        const result = await file.read(bytes, offset, info.size - offset, offset)
        if (result.bytesRead === 0) break
        offset += result.bytesRead
      }
      const final = await file.stat()
      if (offset !== info.size || final.size !== info.size || final.mtimeMs !== info.mtimeMs)
        throw hostException("LOGINOM_FILE_CHANGED")
      return bytes.buffer
    } finally {
      await file.close()
    }
  } catch (error) {
    const failure = fileError(error)
    if (failure.message === "LOGINOM_FILE_TOO_LARGE")
      throw new Error(nativeT("desktop.picker.error.sizeLimit", { limit: MAX_ATTACHMENT_BYTES / 1024 / 1024 }))
    throw failure
  }
}
