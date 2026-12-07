import type { SessionV1 } from "@opencode-ai/core/v1/session"
import type { Schema } from "effect"
import { HostTaskScope } from "@loginom-ai-agent/loginom-host/task-scope"
import { MessageID, type PartID, type SessionID } from "./schema"
import type { Skill } from "../skill"

export type Profile = HostTaskScope.Profile
export type Info = { sessionID: SessionID; taskMessageID: MessageID; profile: Profile }
export type Activation = { name: Exclude<Profile, "default">; profile: Exclude<Profile, "default">; digest: string }
type History = Schema.Schema.Type<typeof SessionV1.WithParts>
const reservedMetadata = [
  "activation",
  "activation_pending",
  "skill_activation",
  "skill_activation_pending",
  "compaction_replay_of",
]

export type Input = {
  sessionID: SessionID
  messages: readonly History[]
  base?: Profile
  revert?: { messageID: MessageID; partID?: PartID }
}

export function visible(input: Input) {
  const messages = input.messages
    .filter((message) => message.info.sessionID === input.sessionID)
    .toSorted(
      (left, right) => left.info.time.created - right.info.time.created || left.info.id.localeCompare(right.info.id),
    )
  const end = input.revert ? messages.findIndex((message) => message.info.id === input.revert?.messageID) : -1
  return messages.slice(0, end < 0 ? messages.length : end + (input.revert?.partID ? 1 : 0)).map((message) => {
    const parts = message.parts.filter(
      (part) => part.sessionID === input.sessionID && part.messageID === message.info.id,
    )
    if (message.info.id !== input.revert?.messageID || !input.revert.partID) return { ...message, parts }
    const part = parts.findIndex((part) => part.id === input.revert?.partID)
    return { ...message, parts: part < 0 ? parts : parts.slice(0, part) }
  })
}

export function derive(input: Input): Info | undefined {
  return walk(input).scope
}

/** An earlier task's applied loginom-automation grant, carried to a current task that has no activation yet. */
export function inherited(input: Input): Activation | undefined {
  const { scope, automation } = walk(input)
  if (scope?.profile === "default" && automation && automation.taskMessageID !== scope.taskMessageID)
    return automation.grant
}

// Reuse the same parent/replay and revert rules for tool grants and recovery reminders.
export function currentTask(input: Input) {
  const task = walk(input)
  return { scope: task.scope, messages: task.messages }
}

function walk(input: Input) {
  const messages: History[] = []
  const tasks = new Map<MessageID, MessageID | undefined>()
  let scope: Info | undefined
  let automation: { taskMessageID: MessageID; grant: Activation } | undefined
  for (const message of visible(input)) {
    if (message.info.role === "user") {
      const replay = replayOf(message)
      if (
        !replay &&
        message.parts.some((part) => part.type !== "compaction" && (part.type !== "text" || part.synthetic !== true))
      ) {
        scope = { sessionID: input.sessionID, taskMessageID: message.info.id, profile: input.base ?? "default" }
        messages.length = 0
      }
      tasks.set(message.info.id, replay ? tasks.get(replay) : scope?.taskMessageID)
    }
    if (
      !scope ||
      (message.info.role === "user"
        ? tasks.get(message.info.id) !== scope.taskMessageID
        : message.info.summary || tasks.get(message.info.parentID) !== scope.taskMessageID)
    )
      continue
    messages.push(message)
    for (const part of message.parts) {
      const next = activation(
        message.info.role === "user" && part.type === "text"
          ? part.metadata?.skill_activation
          : message.info.role === "assistant" &&
              part.type === "tool" &&
              part.tool === "skill" &&
              part.state.status === "completed"
            ? part.state.metadata.activation
            : undefined,
      )
      if (!next || !HostTaskScope.permits(scope.profile, next.profile)) continue
      scope = { ...scope, profile: next.profile }
      if (next.profile === "loginom-automation") automation = { taskMessageID: scope.taskMessageID, grant: next }
    }
  }
  return { scope, automation, messages }
}

export function replayOf(message: History): MessageID | undefined {
  if (message.info.role !== "user") return
  for (const part of message.parts) {
    if (part.sessionID !== message.info.sessionID || part.messageID !== message.info.id) continue
    const value: unknown = "metadata" in part ? part.metadata?.compaction_replay_of : undefined
    if (typeof value === "string" && value.startsWith("msg")) return MessageID.make(value)
  }
}

/** Public inputs and plugin hooks cannot issue backend task grants. */
export function sanitize(part: SessionV1.Part, original?: SessionV1.Part): SessionV1.Part {
  const previous = original?.type === part.type && "metadata" in original ? original.metadata : undefined
  const next = {
    ...part,
    ...("metadata" in part || previous
      ? { metadata: publicMetadata("metadata" in part ? part.metadata : undefined, previous) }
      : {}),
  }
  if (next.type !== "tool" || next.state.status === "pending") return next
  return {
    ...next,
    state: {
      ...next.state,
      metadata: publicMetadata(
        next.state.metadata,
        original?.type === "tool" && original.state.status !== "pending" ? original.state.metadata : undefined,
      ),
    },
  }
}

// Only the persisted backend part may supply reserved values during a public edit.
function publicMetadata(value: unknown, original: unknown) {
  const clean = cleanMetadata(value)
  delete clean.browserRecovery
  delete clean.browser_recovery_reminder
  if (!original || typeof original !== "object" || Array.isArray(original)) return clean
  return {
    ...clean,
    ...Object.fromEntries(
      Object.entries(original).filter(
        ([key]) => reservedMetadata.includes(key) || key === "browserRecovery" || key === "browser_recovery_reminder",
      ),
    ),
  }
}

export function cleanMetadata(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([key]) => !reservedMetadata.includes(key)))
}

export function bundledActivation(skill: Skill.Info): Activation | undefined {
  if (skill.source !== "bundled" || !skill.digest) return
  return activation({ name: skill.name, profile: skill.name, digest: skill.digest })
}

export function activation(value: unknown): Activation | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !("name" in value) ||
    !("profile" in value) ||
    !("digest" in value) ||
    typeof value.digest !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.digest) ||
    Object.keys(value).sort().join(",") !== "digest,name,profile" ||
    value.name !== value.profile
  )
    return
  if (value.profile === "package-docs" || value.profile === "loginom-automation")
    return { name: value.profile, profile: value.profile, digest: value.digest }
}

export * as TaskScope from "./task-scope"
