import { dashboardPrompt } from "@loginom-ai-agent/dashboard/contract/prompt"
import { getFilename } from "@opencode-ai/core/util/path"
import { LOGINOM_PACKAGE_MIME } from "@/constants/file-picker"
import { type AgentPartInput, type FilePartInput, type Part, type TextPartInput } from "@opencode-ai/sdk/v2/client"
import type { FileSelection } from "@/context/file"
import { encodeFilePath } from "@/context/file/path"
import type { AgentPart, ContextItem, FileAttachmentPart, ImageAttachmentPart, Prompt } from "@/context/prompt"
import { Identifier } from "@/utils/id"
import { createCommentMetadata, formatCommentNote } from "@/utils/comment-note"

type PromptRequestPart = (TextPartInput | FilePartInput | AgentPartInput) & { id: string }

type BuildRequestPartsInput = {
  prompt: Prompt
  context: (ContextItem & { key: string })[]
  images: (Omit<ImageAttachmentPart, "blob"> & { dataUrl: string })[]
  text: string
  messageID: string
  sessionID: string
  sessionDirectory: string
}

const absolute = (directory: string, path: string) => {
  if (path.startsWith("/")) return path
  if (/^[A-Za-z]:[\\/]/.test(path) || /^[A-Za-z]:$/.test(path)) return path
  if (path.startsWith("\\\\") || path.startsWith("//")) return path
  return `${directory.replace(/[\\/]+$/, "")}/${path}`
}

const fileQuery = (selection: FileSelection | undefined) =>
  selection ? `?start=${selection.startLine}&end=${selection.endLine}` : ""

const mention = /(^|[\s([{"'])@(\S+)/g

const parseCommentMentions = (comment: string) => {
  return Array.from(comment.matchAll(mention)).flatMap((match) => {
    const path = (match[2] ?? "").replace(/[.,!?;:)}\]"']+$/, "")
    if (!path) return []
    return [path]
  })
}

const isFileAttachment = (part: Prompt[number]): part is FileAttachmentPart => part.type === "file"
const isAgentAttachment = (part: Prompt[number]): part is AgentPart => part.type === "agent"

const toOptimisticPart = (part: PromptRequestPart, sessionID: string, messageID: string): Part => {
  if (part.type === "text") {
    return {
      id: part.id,
      type: "text",
      text: part.text,
      synthetic: part.synthetic,
      ignored: part.ignored,
      time: part.time,
      metadata: part.metadata,
      sessionID,
      messageID,
    }
  }
  if (part.type === "file") {
    return {
      id: part.id,
      type: "file",
      mime: part.mime,
      filename: part.filename,
      url: part.url,
      source: part.source,
      sessionID,
      messageID,
    }
  }
  return {
    id: part.id,
    type: "agent",
    name: part.name,
    source: part.source,
    sessionID,
    messageID,
  }
}

export function buildFileMentionParts(
  prompt: Prompt,
  sessionDirectory: string,
  options?: { includeSource?: boolean },
) {
  const includeSource = options?.includeSource !== false
  return prompt.filter(isFileAttachment).map((attachment) => {
    const path = absolute(sessionDirectory, attachment.path)
    const source = includeSource
      ? attachment.source
        ? {
            ...attachment.source,
            text: {
              value: attachment.content,
              start: attachment.start,
              end: attachment.end,
            },
          }
        : {
            type: "file" as const,
            text: {
              value: attachment.content,
              start: attachment.start,
              end: attachment.end,
            },
            path,
          }
      : attachment.source
        ? {
            ...attachment.source,
            text: {
              value: attachment.content,
              start: 0,
              end: 0,
            },
          }
        : undefined
    return {
      id: Identifier.ascending("part"),
      type: "file" as const,
      mime: attachment.mime ?? "text/plain",
      url: attachment.url ?? `file://${encodeFilePath(path)}${fileQuery(attachment.selection)}`,
      filename: attachment.filename ?? getFilename(attachment.path),
      ...(source ? { source } : {}),
    }
  })
}

export function buildRequestParts(input: BuildRequestPartsInput) {
  const requestParts: PromptRequestPart[] = input.text.trim()
    ? [
        {
          id: Identifier.ascending("part"),
          type: "text",
          text: input.text,
        },
      ]
    : []

  const files = buildFileMentionParts(input.prompt, input.sessionDirectory)

  const agents = input.prompt.filter(isAgentAttachment).map((attachment) => {
    return {
      id: Identifier.ascending("part"),
      type: "agent",
      name: attachment.name,
      source: {
        value: attachment.content,
        start: attachment.start,
        end: attachment.end,
      },
    } satisfies PromptRequestPart
  })

  const used = new Set(files.map((part) => part.url))
  const context = input.context.flatMap((item): PromptRequestPart[] => {
    if (item.type === "dashboard") return [buildDashboardPart(item)]
    const path = absolute(input.sessionDirectory, item.path)
    const url = `file://${encodeFilePath(path)}${fileQuery(item.selection)}`
    const comment = item.comment?.trim()
    if (!comment && used.has(url)) return []
    used.add(url)

    const filePart = {
      id: Identifier.ascending("part"),
      type: "file",
      mime: "text/plain",
      url,
      filename: getFilename(item.path),
    } satisfies PromptRequestPart

    if (!comment) return [filePart]

    const mentions = parseCommentMentions(comment).flatMap((path) => {
      const url = `file://${encodeFilePath(absolute(input.sessionDirectory, path))}`
      if (used.has(url)) return []
      used.add(url)
      return [
        {
          id: Identifier.ascending("part"),
          type: "file",
          mime: "text/plain",
          url,
          filename: getFilename(path),
        } satisfies PromptRequestPart,
      ]
    })

    return [
      {
        id: Identifier.ascending("part"),
        type: "text",
        text: formatCommentNote({ path: item.path, selection: item.selection, comment }),
        synthetic: true,
        metadata: createCommentMetadata({
          path: item.path,
          selection: item.selection,
          comment,
          preview: item.preview,
          origin: item.commentOrigin,
        }),
      } satisfies PromptRequestPart,
      filePart,
      ...mentions,
    ]
  })

  requestParts.push(...files, ...context, ...agents, ...buildAttachmentParts(input.images))

  return {
    requestParts,
    optimisticParts: requestParts.map((part) => toOptimisticPart(part, input.sessionID, input.messageID)),
  }
}

export function buildDashboardPart(item: Extract<ContextItem, { type: "dashboard" }>) {
  return {
    id: Identifier.ascending("part"),
    type: "text" as const,
    synthetic: true,
    text: dashboardPrompt(item.action),
  }
}

export function buildAttachmentParts(images: BuildRequestPartsInput["images"]) {
  const packages = images.flatMap((attachment): PromptRequestPart[] => {
    if (attachment.mime !== LOGINOM_PACKAGE_MIME) return []
    if (!attachment.sourcePath) {
      return [
        {
          id: Identifier.ascending("part"),
          type: "text",
          synthetic: true,
          text: `Attached Loginom package ${attachment.filename} has no disk path. Ask the user for an absolute path to the .lgp file.`,
        },
      ]
    }
    return [
      {
        id: Identifier.ascending("part"),
        type: "file",
        mime: LOGINOM_PACKAGE_MIME,
        url: `file://${encodeFilePath(attachment.sourcePath)}`,
        filename: getFilename(attachment.sourcePath),
      },
    ]
  })

  const files = images.flatMap((attachment) => {
    if (attachment.mime === LOGINOM_PACKAGE_MIME) return []
    if (attachment.reference)
      return [
        {
          id: Identifier.ascending("part"),
          type: "file" as const,
          mime: attachment.mime,
          url: `file://${encodeFilePath(attachment.reference.sourcePath)}`,
          filename: attachment.filename,
          source: {
            type: "file" as const,
            path: attachment.reference.sourcePath,
            text: { value: "loginom-attachment:" + attachment.reference.receipt, start: 0, end: 0 },
          },
        },
      ]
    return [
      {
        id: Identifier.ascending("part"),
        type: "file" as const,
        mime: attachment.mime,
        url: attachment.dataUrl,
        filename: attachment.sourcePath ?? attachment.filename,
      },
    ]
  })

  return [...packages, ...files]
}
