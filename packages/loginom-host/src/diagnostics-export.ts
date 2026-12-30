import { createHash } from "node:crypto"
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs"
import { isIPv6 } from "node:net"
import { homedir } from "node:os"
import { join } from "node:path"
import { Product } from "@loginom-ai-agent/product"
import { Schema } from "effect"
import { caseVariantEdits, createCaseByteMatcher, createRedactor, trackedRedaction, type TextEdit, type TrackedRedaction } from "../../loginom-runtime/client/lib/redact.mjs"
import { connectionStore } from "./connection/connection-store"
import type { CredentialCodec } from "./connection/credentials"
import { writeOperationRef } from "./write-operation-ref"

// Shared by Desktop and the standalone CLI: no Electron, no network, read-only
// access to the profile. Callers supply paths, provenance and known secrets.
export const DIAGNOSTICS_LIMITS = Object.freeze({
  fileBytes: 2 * 1024 * 1024,
  archiveBytes: 20 * 1024 * 1024,
  files: 200,
  recentAttempts: 5,
  windowMs: 24 * 60 * 60 * 1000,
})
const RESERVE = 1024 * 1024

// Hosts that stay readable: Loginom itself, loopback and model providers.
export const PUBLIC_HOSTS = Object.freeze([
  "loginom.ai",
  "localhost",
  "openai.com",
  "chatgpt.com",
  "anthropic.com",
  "openrouter.ai",
  "googleapis.com",
  "deepseek.com",
  "mistral.ai",
  "x.ai",
  "groq.com",
  "together.xyz",
  "fireworks.ai",
  "cerebras.ai",
  "moonshot.ai",
  "moonshot.cn",
  "z.ai",
  "bigmodel.cn",
  "dashscope.aliyuncs.com",
  "minimax.io",
  "minimaxi.com",
  "githubcopilot.com",
  // Model endpoints only: other cloud hosts under these domains may be internal.
  "openai.azure.com",
  "services.ai.azure.com",
  "cognitiveservices.azure.com",
  "models.dev",
  "opencode.ai",
])

export type DiagnosticsEntry = { name: string; path: string; size: number; mtime: number; birth: number }

export type DiagnosticsInput = {
  /** `<root>/runtime` of the Loginom profile. */
  runtime?: string
  /** `<root>/write-outcomes` of the Loginom profile. */
  writeOutcomes?: string
  /** opencode session id; without it the latest attempts are exported as before. */
  sessionID?: string
  /** Session export `{ info, messages: [{ info, parts }] }`. */
  chat?: unknown
  /** Extra sources collected for the last 24 hours. Startup journals precede application logs. */
  logs?: {
    dir: string
    prefix: string
    startup?: true
    /** Keeps only matching archive names within the window. */
    match?: RegExp
    /** Only the newest run directories `<dir>/<stamp>/…`, whatever their age, instead of the 24-hour window. */
    runs?: number
  }[]
  /** Login names replaced by `[user]`. */
  users?: string[]
  publicHosts?: string[]
  /** Build provenance and environment; written to manifest.json after redaction. */
  manifest?: Record<string, unknown>
  limits?: Partial<typeof DIAGNOSTICS_LIMITS>
  /**
   * Attach crash dumps (`*.dmp`) found among the sources as they are. They hold
   * process memory and cannot be redacted, so only an explicit user choice sets this.
   */
  attachDumps?: boolean
} & (
  | { knownSecrets?: undefined; secretsRetiredAt?: undefined }
  | {
    /** Values that must never appear in the archive. */
    knownSecrets: string[]
    /**
     * `retiredAt` of `profileSecrets`: secrets erased then are missing from `knownSecrets`, so a source that may have been
     * written before it (a file created earlier or at an unknown time, the chat) is omitted rather than exported unmasked.
     */
    secretsRetiredAt: number | undefined
  }
)

const decodeUnknownWrite = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({
  id: Schema.String.check(Schema.isUUID(4)),
  chat: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  status: Schema.Literal("unknown"),
})))

type ExportedWrite = { chat: string; operation_ref: string; status: "unknown" }
type Source = { name: string; priority: number; entry?: DiagnosticsEntry; chat?: unknown; write?: ExportedWrite; expired?: number }
const MAX_DUMP_BYTES = 8 * 1024 * 1024

export function administratorReport(input: {
  network: "online" | "closed" | null
  policy: "absent" | "present" | "invalid"
  address: string
  model: string | null
  knownSecrets: readonly string[]
}) {
  const clean = (value: string) => {
    if (hasReportSecret(value, input.knownSecrets) || hasExportSecret(value)) return "[redacted]"
    return value
  }
  const url = URL.canParse(input.address) ? new URL(input.address) : undefined
  const address = url && (url.protocol === "http:" || url.protocol === "https:") ? url.origin : null
  return JSON.stringify({
    network: input.network,
    policy: input.policy,
    loginom: address && clean(address),
    model: input.model && clean(input.model),
  }, null, 2) + "\n"
}

function readWhole(path: string, limit: number) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) throw Error("not-a-file")
    if (info.size > limit) throw Error("too-large")
    const data = Buffer.alloc(info.size)
    let length = 0
    while (length < data.length) {
      const read = readSync(fd, data, length, data.length - length, length)
      if (!read) break
      length += read
    }
    return data.subarray(0, length)
  } finally {
    closeSync(fd)
  }
}

export function collectDiagnosticFiles(dir: string, prefix: string, pattern?: RegExp, windowMs = DIAGNOSTICS_LIMITS.windowMs) {
  const cutoff = Date.now() - windowMs
  const result: DiagnosticsEntry[] = []
  const walk = (current: string) => {
    // Do not follow links into credentials, browser profiles or other users' data.
    if (!lstatSync(current, { throwIfNoEntry: false })?.isDirectory()) return
    for (const entry of readdirSync(current)) {
      const file = join(current, entry)
      const info = lstatSync(file, { throwIfNoEntry: false })
      if (!info || info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        walk(file)
        continue
      }
      if (!info.isFile()) continue
      const relative = file.slice(dir.length + 1).replace(/\\/g, "/")
      if (pattern ? !pattern.test(relative) : info.mtimeMs < cutoff) continue
      result.push({ name: `${prefix}/${relative}`, path: file, size: info.size, mtime: info.mtimeMs, birth: info.birthtimeMs })
    }
  }
  try {
    walk(dir)
  } catch {
    /* Logs may rotate during collection. Other sources remain exportable. */
  }
  return result.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name))
}

// Run directories are named by a sortable stamp (Desktop `logging.ts` `stamp()`): the greatest names are the latest runs.
function latestRuns(dir: string, count: number) {
  let names: string[] = []
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse()
      .slice(0, count)
  } catch {
    /* A missing log directory exports nothing. */
  }
  if (!names.length) return /(?!)/
  return new RegExp(`^(?:${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})/`)
}

const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex")

function runtimeSources(runtime: string, chat: string | undefined, recent: number): DiagnosticsEntry[][] {
  const startup = collectDiagnosticFiles(
    runtime,
    "runtime",
    chat
      ? /^(?:(?:startup-\d+\/)?startup-(?:phases|failures)(?:\.old)?\.jsonl|runtime-close-[^/]+\.json)$/
      : /^(?:startup-\d+\/)?startup-(?:phases|failures)(?:\.old)?\.jsonl$/,
  ).slice(0, recent)
  if (!chat) {
    return [
      collectDiagnosticFiles(runtime, "runtime", /^generations\/[^/]+\/chats\/[^/]+\/attempts\/[^/]+\/execution-events\.jsonl$/).slice(0, recent),
      [],
      collectDiagnosticFiles(runtime, "runtime", /^diagnostics\/[^/]+\/events\.jsonl$/).slice(0, recent),
      startup,
      [],
    ]
  }
  const attempts = collectDiagnosticFiles(
    runtime,
    "runtime",
    new RegExp(`^generations/[^/]+/chats/${chat}/attempts/[^/]+/(?:execution-events\\.jsonl|session\\.json|journal-expired\\.json)$`),
  )
  // Session diagnostics are keyed by the dock session id from session.json.
  const dockSessions = new Set<string>()
  for (const entry of attempts.filter((item) => item.name.endsWith("/session.json"))) {
    try {
      const id = JSON.parse(readBounded(entry.path).text)?.sessionId
      if (typeof id === "string" && /^[A-Za-z0-9-]{1,100}$/.test(id)) dockSessions.add(id)
    } catch {
      /* An unreadable attempt keeps its journal; its diagnostics are not located. */
    }
  }
  const dock = new Set([...dockSessions].map((id) => sha256("dock:" + id)))
  const journals = attempts.filter((item) => item.name.endsWith("/execution-events.jsonl"))
  const present = new Set(journals.map((item) => item.name))
  return [
    journals,
    attempts.filter((item) => item.name.endsWith("/session.json")),
    collectDiagnosticFiles(runtime, "runtime", /^diagnostics\/[a-f0-9]{64}\/events\.jsonl$/).filter((item) =>
      dock.has(item.name.split("/")[2]),
    ),
    startup,
    // Retention (`./run-retention`) leaves this note before it removes a journal.
    attempts
      .filter((item) => item.name.endsWith("/journal-expired.json"))
      .map((item) => ({ ...item, name: item.name.replace(/journal-expired\.json$/, "execution-events.jsonl") }))
      .filter((item) => !present.has(item.name)),
  ]
}

function unknownWriteSources(directory: string, chat: string | undefined, count: number): Source[] {
  const sources: Source[] = []
  for (const entry of collectDiagnosticFiles(directory, "write-outcomes", /^[a-f0-9-]{36}\.json$/)) {
    if (sources.length >= count) break
    try {
      const raw = readWhole(entry.path, DIAGNOSTICS_LIMITS.fileBytes)
      const { id, chat: hash, status } = decodeUnknownWrite(raw.toString("utf8"))
      if (entry.name !== `write-outcomes/${id}.json`) continue
      if (chat && chat !== hash) continue
      sources.push({
        name: `write-outcomes/unknown-${sources.length + 1}.json`,
        priority: 1,
        // The Host issues the write ID. The tool supplies the operation ID and can put private data in it.
        write: { chat: hash, operation_ref: writeOperationRef(id), status },
      })
    } catch {
      // Receipts may be absent, unreadable, or ineligible for export.
    }
  }
  return sources
}

// This scan is deliberately independent of redact.mjs. Unknown JWTs and any
// credential assignment that survives masking make the whole file ineligible.
export function hasExportSecret(text: string) {
  if (
    /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{12,}|eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/.test(text) ||
    /AIza[A-Za-z0-9_-]{35}/.test(text) ||
    /\b(?:bearer|basic)\s+(?!\[redacted\])[A-Za-z0-9+/_=.-]+/i.test(text)
  )
    return true
  const isUnmasked = (value: string) => {
    const unquoted = value.replace(/^\\*["']|\\*["']$/g, "")
    return unquoted !== "" && unquoted !== "[redacted]" && !/^%5bredacted%5d$/i.test(unquoted)
  }
  const hasAssignment = (source: string) => {
    // An unquoted "cookies:" label can introduce a count. Require an array or object after it.
    const fields =
      /\b(?!cookies\s*:\s*\d+(?=\s|$|[,;.)"\\]))(?:api[_-]?key|authorization|password|passwd|(?:set-)?cookies?|access[_-]?token|refresh[_-]?token)\b(?:\\*["'])?\s*[:=]\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}&#]+)/gi
    for (const [, value] of source.matchAll(fields)) if (isUnmasked(value)) return true
    // Session metadata in a journal identifies Dock. Only URL parameters carry browser credentials here.
    for (const [, key, value] of source.matchAll(/[?&#]([^?&#=\s"'\\]+)=([^?&#\s"'\\]+)/g)) {
      const name = new URLSearchParams(key + "=").keys().next().value
      if (name && /^(?:session(?:[_-]?id)?|sid)$/i.test(name) && isUnmasked(value)) return true
    }
    return false
  }
  if (hasAssignment(text)) return true
  // Percent-encoded separators can hide a whole query or a JSON cookie object from the checks above.
  return /%(?:22|26|3[adf])/i.test(text) &&
    hasAssignment(text.replace(/%([\da-f]{2})/gi, (_match, byte: string) => String.fromCharCode(parseInt(byte, 16))))
}

const posixHome = /(?:\/Users\/|\/home\/)[^/\s"'\\]+/g
// Match URL paths first so route segments cannot be mistaken for filesystem paths.
const urlPath = /(?<![A-Za-z\d+.-])(https?):\/\/[^\s"'\\?#<>`;,]*/
const urlOrPosixHome = new RegExp(urlPath.source + "|" + posixHome.source, "g")

export function exportHome(input: string | TrackedRedaction, home = homedir()) {
  const text = typeof input === "string" ? trackedRedaction(input) : input
  // Tool output can embed a Windows path inside a second JSON string.
  for (const value of new Set([home, home.replace(/\\/g, "/")])) {
    if (!value) continue
    const json = JSON.stringify(value).slice(1, -1)
    const forms = [value, json, JSON.stringify(json).slice(1, -1), encodeURI(value), encodeURIComponent(value)]
    for (const variant of new Set(forms)) text.replace(new RegExp(escapeRegExp(variant), "giu"), () => "~")
  }
  text.replace(/[A-Za-z]:(?:\\+|\/)Users(?:\\+|\/)[^\\/"'\r\n]+/gi, () => "~")
  text.replace(urlOrPosixHome, (match: string, scheme: string | undefined) => {
    if (!scheme) return "~"
    // A web route such as /users/42 stays readable; a home directory inside the path is still masked.
    return match.replace(/(?:\/Users\/|\/home\/)[^/\s"'\\]+(?=\/)/g, "~")
  })
  return text.value
}

function urlVariants(value: string) {
  return [encodeURIComponent(value.toWellFormed()), new URLSearchParams({ v: value }).toString().slice(2)]
}

function textVariants(value: string) {
  const json = JSON.stringify(value).slice(1, -1)
  return [
    value,
    ...urlVariants(value),
    json,
    JSON.stringify(json).slice(1, -1),
  ]
}

function variants(value: string) {
  const base64 = Buffer.from(value).toString("base64")
  return new Set([...textVariants(value), base64, base64.replace(/=+$/, ""), Buffer.from(value).toString("base64url")])
}

function hasReportSecret(text: string, values: readonly string[]) {
  const normalized = text.replace(/%[\da-f]{2}/gi, (escape) => escape.toUpperCase())
  for (const value of values) {
    if (!value) continue
    for (const variant of variants(value)) if (text.includes(variant)) return true
    for (const variant of urlVariants(value)) {
      if (variant.includes("%") && normalized.includes(variant)) return true
    }
  }
  return false
}

function archiveSecretMask(values: string[], users: string[], allowed: readonly string[]) {
  const secrets = [...new Set(values)].sort((a, b) => b.length - a.length)
  const exact = secrets.flatMap((secret) => [...variants(secret)])
  const textual = secrets.flatMap(textVariants)
  const matchBytes = createCaseByteMatcher(secrets)

  function* edits(raw: string): Iterable<TextEdit> {
    yield* caseVariantEdits(raw, textual)
    if (!secrets.length) return
    // At each Base64 alignment, match the decoded secret. Re-encoding
    // validates the exact alphabet and trailing bits of the source slice.
    for (const match of raw.matchAll(/[A-Za-z0-9+/_-]{6,}={0,2}/g)) {
      for (let phase = 0; phase < 4 && phase < match[0].length; phase++) {
        const bytes = Buffer.from(match[0].slice(phase), "base64")
        for (const span of matchBytes(bytes)) {
          if (span.start % 3) continue
          const value = bytes.subarray(span.start, span.end)
          const standard = value.toString("base64")
          const start = match.index + phase + span.start / 3 * 4
          const spelling = [standard, standard.replace(/=+$/, ""), value.toString("base64url")]
            .find((candidate) => raw.startsWith(candidate, start))
          if (spelling) yield { start, end: start + spelling.length, replacement: "[redacted]" }
        }
      }
    }
  }

  return {
    edits,
    apply(text: TrackedRedaction, insideJSON: boolean) {
      for (const variant of exact) text.replace(variant, () => "[redacted]")
      maskLogins(text, users)
      exportHome(text)
      maskHosts(text, allowed, insideJSON)
    },
  }
}

// Product defaults and role words are not personal and must keep chat roles intact.
const GENERIC_LOGINS = new Set(["user", "users", "admin", "administrator", "guest", "test", "demo", "root"])
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// A login is masked only as a whole token, so `ivan` does not damage `ivanov`.
export function maskLogins(input: string | TrackedRedaction, logins: string[]) {
  const text = typeof input === "string" ? trackedRedaction(input) : input
  const names = [...new Set(logins)].filter((item) => item.length >= 3 && !GENERIC_LOGINS.has(item.toLowerCase()))
  for (const name of names.sort((a, b) => b.length - a.length))
    for (const variant of variants(name))
      if (text.value.toLowerCase().includes(variant.toLowerCase())) text.replace(new RegExp(`(?<![\\p{L}\\p{N}_.@%-])${escapeRegExp(variant)}(?![\\p{L}\\p{N}_@%-]|\\.[\\p{L}\\p{N}])`, "giu"), () => "[user]")
  return text.value
}

// Every IPv4 address identifies a network except loopback and the unspecified one.
function identifyingIPv4(host: string) {
  const parts = host.split(".").map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false
  return parts[0] !== 127 && host !== "0.0.0.0"
}

// Names that look like `file.ts:42` in stack traces are not hosts.
const FILE_EXTENSIONS = new Set(
  "js mjs cjs ts mts cts tsx jsx json jsonl map log txt md csv xml yml yaml html htm css py go rs java cs cpp c h sh ps1 bat exe dll so node wasm lgp zip dmp".split(
    " ",
  ),
)

function publicHost(host: string, allowed: readonly string[]) {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "")
  if (name === "::1" || /^127(?:\.\d{1,3}){3}$/.test(name)) return true
  // Copilot sign-in and Bedrock model endpoints, not every GitHub or AWS host.
  if (["github.com", "api.github.com"].includes(name) || /^bedrock(?:-runtime)?(?:-fips)?\.[a-z0-9-]+\.amazonaws\.com$/.test(name))
    return true
  return allowed.some((item) => name === item || name.endsWith("." + item))
}

const hostLabel = (host: string) => "host-" + sha256(host.toLowerCase()).slice(0, 8)

// Internal server addresses: URL hosts and bare `name:port` outside the public
// list, IPv4/IPv6 literals except loopback and intranet-only names. URL user
// info is always removed. Scheme and port remain readable.
export function maskHosts(input: string | TrackedRedaction, allowed: readonly string[] = PUBLIC_HOSTS, insideJSON = false) {
  const text = typeof input === "string" ? trackedRedaction(input) : input
  text.replace(
    /\b([a-z][a-z0-9+.-]*:\/\/)(?:([^\s/?#@"'<>\\`[\]]*)@)?(\[[0-9a-f:.%\w]+\]|[^\s/?#:"'<>\\`@[\]]+)/gi,
    (_match, scheme: string, userinfo: string | undefined, host: string) =>
      scheme + (userinfo === undefined ? "" : "[redacted]@") + (publicHost(host, allowed) ? host : hostLabel(host)),
    true,
  )
  // Journals hold megabytes of long tokens: one linear pass over whole tokens
  // with anchored checks instead of scanning every offset per pattern.
  if (
    !/\d\.\d{1,3}\.\d{1,3}\.\d|\.(?:local|lan|corp|internal|intranet|arpa)(?![\w-])|[a-z0-9-]\.[a-z][a-z0-9-]*:\d|::|(?:[0-9a-f]{1,4}:){7}/i.test(
      text.value,
    )
  )
    return text.value
  text.replace(/[\w.:%-]+/g, (token: string, offset: number, source: string) => {
    const body = token.replace(/[.:]+$/, "")
    const tail = token.slice(body.length)
    // IPv6 literals are validated, so times and MAC addresses stay intact.
    if (body.includes(":") && isIPv6(body.split("%")[0])) return body === "::1" ? token : hostLabel(body) + tail
    const [host, port, extra] = body.split(":")
    if (extra !== undefined || (port !== undefined && !/^\d{1,5}$/.test(port))) return token
    const suffix = (port === undefined ? "" : ":" + port) + tail
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return identifyingIPv4(host) ? hostLabel(host) + suffix : token
    if (/^(?:[a-z0-9-]+\.)+(?:local|lan|corp|internal|intranet|home\.arpa)$/i.test(host) && !host.startsWith("-"))
      return hostLabel(host) + suffix
    // Bare `name.with.dots:port`, as Desktop logs a proxy authority; not paths or user info.
    // A JSON string had a preceding quote in the original archive scan.
    const preceding = source[offset - 1] ?? (insideJSON ? '"' : "")
    if (port === undefined || Number(port) > 65535 || "@/\\".includes(preceding)) return token
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(host) || host.startsWith("host-")) return token
    const tld = host.slice(host.lastIndexOf(".") + 1).toLowerCase()
    if (!/^[a-z][a-z0-9-]*$/.test(tld) || FILE_EXTENSIONS.has(tld) || publicHost(host, allowed)) return token
    return hostLabel(host) + suffix
  }, true)
  return text.value
}

// The OpenCode 2 CLI logs each command line (`cli starting … args=[…]`, cli/src/index.ts): the prompt of `run` and the
// values of flags such as `auth login --answer key=…`. The log of the 0.4 CLI had no command line, so neither does the
// archive. A log line is `key=value`, with the value JSON-quoted when it has spaces or quotes.
function withoutCommandLines(text: string) {
  return text.replace(/(^|\s)args=(?:"(?:\\.|[^"\\])*"|\S*)/g, "$1args=[redacted]")
}

function readBounded(path: string, limit = DIAGNOSTICS_LIMITS.fileBytes) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) throw Error("not-a-file")
    const start = Math.max(0, info.size - limit)
    const data = Buffer.alloc(Math.min(info.size, limit))
    let length = 0
    while (length < data.length) {
      const read = readSync(fd, data, length, data.length - length, start + length)
      if (!read) break
      length += read
    }
    let bytes = data.subarray(0, length)
    if (start) {
      const newline = bytes.indexOf(10)
      if (newline < 0) throw Error("no-complete-lines")
      bytes = bytes.subarray(newline + 1)
    }
    if (/\.(?:dmp|heapsnapshot)$/i.test(path) || bytes.includes(0)) throw Error("binary-not-redactable")
    return {
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      truncated: start > 0,
      originalSize: info.size,
    }
  } finally {
    closeSync(fd)
  }
}

// Keep the newest complete messages of a session export within the file limit.
function boundedChat(chat: unknown, limit: number) {
  const text = JSON.stringify(chat)
  if (Buffer.byteLength(text) <= limit) return { json: chat, text, truncated: false, originalSize: Buffer.byteLength(text) }
  const value = chat as { info?: unknown; messages?: unknown[] }
  if (!value || typeof value !== "object" || !Array.isArray(value.messages)) throw Error("chat-too-large")
  const messages = [...value.messages]
  let json: unknown = { ...value, messages }
  while (messages.length && Buffer.byteLength(JSON.stringify(json)) > limit) {
    messages.shift()
    json = { ...value, messages }
  }
  const result = JSON.stringify(json)
  if (Buffer.byteLength(result) > limit) throw Error("chat-too-large")
  return { json, text: result, truncated: true, originalSize: Buffer.byteLength(text) }
}

export async function buildDiagnosticsArchive(input: DiagnosticsInput) {
  const limits = { ...DIAGNOSTICS_LIMITS, ...input.limits }
  const allowed = [...PUBLIC_HOSTS, ...(input.publicHosts ?? [])]
  const secrets = (input.knownSecrets ?? []).filter((value) => typeof value === "string" && value.length >= 4)
  const users = (input.users ?? []).filter((value) => typeof value === "string" && value.length >= 3)
  const redactor = createRedactor(secrets, { logQueries: true, maskKnownNumbers: true, extraMask: archiveSecretMask(secrets, users, allowed) })

  // Runtime keys attempts by sha256(sessionID) (loginom-host/src/host-port.ts).
  const chat = input.sessionID ? sha256(input.sessionID) : undefined
  // Priority order decides what is dropped first when the archive budget is short.
  const [attempts, attemptMeta, diagnostics, startup, expired] = input.runtime
    ? runtimeSources(input.runtime, chat, limits.recentAttempts)
    : [[], [], [], [], []]
  const sources: Source[] = [
    ...attempts.map((entry) => ({ name: entry.name, priority: 1, entry })),
    ...(input.writeOutcomes ? unknownWriteSources(input.writeOutcomes, chat, chat ? limits.files : limits.recentAttempts) : []),
    ...(input.chat === undefined ? [] : [{ name: "chat/session.json", priority: 2, chat: input.chat }]),
    ...attemptMeta.map((entry) => ({ name: entry.name, priority: 3, entry })),
    ...diagnostics.map((entry) => ({ name: entry.name, priority: 3, entry })),
    ...startup.map((entry) => ({ name: entry.name, priority: entry.name.startsWith("runtime/runtime-close-") ? 5 : 3, entry })),
    ...(input.logs ?? []).flatMap((source, index) =>
      collectDiagnosticFiles(source.dir, source.prefix, source.runs === undefined ? undefined : latestRuns(source.dir, source.runs), limits.windowMs)
        .filter((entry) => !source.match || source.match.test(entry.name))
        .map((entry) => ({
          name: entry.name,
          priority: source.startup ? 3 : index === 0 ? 4 : 5 + index,
          entry,
        })),
    ),
    ...expired.map((entry) => ({ name: entry.name, priority: 99, expired: entry.mtime })),
  ].sort((a, b) => a.priority - b.priority)

  const { BlobReader, BlobWriter, ZipWriter } = await import("@zip.js/zip.js")
  // macOS Archive Utility requires the signature on ZIP data descriptors.
  const writer = new ZipWriter(new BlobWriter("application/zip"), { dataDescriptorSignature: true })
  const files: Array<Record<string, unknown>> = []
  const prepared: Array<{
    source: Source
    record: Record<string, unknown>
    text: string
    rows?: unknown[]
    json?: unknown
    binary?: Uint8Array
  }> = []
  let selectedBytes = 0
  for (const source of sources.slice(0, limits.files)) {
    const name = redactor.text(source.name)
    const record: Record<string, unknown> = {
      name: hasExportSecret(name) ? `omitted-${files.length + 1}` : name,
      status: "omitted",
    }
    if (source.entry) {
      record.originalSize = source.entry.size
      record.mtime = new Date(source.entry.mtime).toISOString()
    }
    files.push(record)
    if (hasExportSecret(name)) {
      record.reason = "secret-in-path"
      continue
    }
    if (source.expired !== undefined) {
      Object.assign(record, { reason: "retention-expired", removedAt: new Date(source.expired).toISOString() })
      continue
    }
    // Older files may hold erased secrets. The write projection consists only of Host IDs and a fixed status.
    if (!source.write && input.secretsRetiredAt !== undefined && !((source.entry?.birth ?? 0) > input.secretsRetiredAt)) {
      record.reason = "retired-secret"
      continue
    }
    const dump = input.attachDumps === true && !!source.entry && /\.dmp$/i.test(source.entry.path)
    const write = source.write && JSON.stringify(source.write)
    const expected = write ? Buffer.byteLength(write) : dump ? source.entry!.size : Math.min(source.entry?.size ?? 0, limits.fileBytes)
    if (write && expected > limits.fileBytes) {
      record.reason = "too-large"
      continue
    }
    if (dump && expected > MAX_DUMP_BYTES) {
      record.reason = "dump-too-large"
      continue
    }
    if (selectedBytes + expected > limits.archiveBytes - RESERVE) {
      record.reason = "archive-budget"
      continue
    }
    try {
      if (source.write && write) {
        const json = source.write
        record.originalSize = expected
        redactor.prime(json)
        prepared.push({ source, record, text: write, json })
        selectedBytes += expected
        continue
      }
      if (source.chat !== undefined) {
        const { json, text, truncated, originalSize } = boundedChat(source.chat, limits.fileBytes)
        Object.assign(record, { originalSize, truncated })
        redactor.prime(json)
        prepared.push({ source, record, text, json })
        selectedBytes += Buffer.byteLength(text)
        continue
      }
      const entry = source.entry!
      if (dump) {
        const binary = readWhole(entry.path, MAX_DUMP_BYTES)
        Object.assign(record, { originalSize: binary.length, kind: "crash-dump", redacted: false })
        prepared.push({ source, record, text: "", binary })
        selectedBytes += binary.length
        continue
      }
      const { text, truncated, originalSize } = readBounded(entry.path, limits.fileBytes)
      record.originalSize = originalSize
      record.truncated = truncated
      if (entry.path.endsWith(".jsonl")) {
        const rows = text
          .split(/\r?\n/)
          .filter((line) => line.trim())
          .map((line) => JSON.parse(line))
        for (const row of rows) redactor.prime(row)
        prepared.push({ source, record, text, rows })
      } else if (/\.(?:json|netlog)$/i.test(entry.path)) {
        const parsed: unknown = JSON.parse(text)
        const json = entry.name.startsWith("runtime/runtime-close-") && parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== "session_id" && key !== "attempt_id"))
          : parsed
        redactor.prime(json)
        prepared.push({ source, record, text, json })
      } else {
        prepared.push({ source, record, text })
      }
      selectedBytes += Buffer.byteLength(text)
    } catch {
      // Never expose filesystem errors: they may embed raw paths or log content.
      record.reason = "unreadable-or-not-redactable"
    }
  }
  files.push(...sources.slice(limits.files).map(() => ({ name: "omitted", status: "omitted", reason: "file-count" })))

  let total = 0
  // Learn credentials across all selected sources before exporting earlier echoes.
  for (const { source, record, text, rows, json, binary } of prepared) {
    try {
      if (binary) {
        if (total + binary.length > limits.archiveBytes - RESERVE) {
          record.reason = "archive-budget"
          continue
        }
        const name = redactor.text(source.name)
        record.name = name
        await writer.add(name, new BlobReader(new Blob([new Uint8Array(binary)])))
        total += binary.length
        Object.assign(record, { status: "included", size: binary.length, sha256: sha256(binary) })
        continue
      }
      const cleaned = rows
        ? rows.map((row) => JSON.stringify(redactor.redact(row))).join("\n") + "\n"
        : json !== undefined
          ? JSON.stringify(redactor.redact(json))
          : redactor.text(withoutCommandLines(text))
      if (hasExportSecret(cleaned)) {
        record.reason = "secret-after-redaction"
        continue
      }
      if (cleaned.includes('"type":"redaction_failure"')) {
        record.reason = "redaction-failed"
        continue
      }
      const data = Buffer.from(cleaned)
      if (total + data.length > limits.archiveBytes - RESERVE) {
        record.reason = "archive-budget"
        continue
      }
      const name = redactor.text(source.name)
      record.name = name
      await writer.add(name, new BlobReader(new Blob([new Uint8Array(data)])))
      total += data.length
      Object.assign(record, { status: "included", size: data.length, sha256: sha256(data) })
    } catch {
      record.reason = "unreadable-or-not-redactable"
    }
  }
  const manifest = {
    ...input.manifest,
    selection: chat ? "session" : "recent",
    attachDumps: input.attachDumps === true,
    ...(chat ? { session: chat.slice(0, 16) } : {}),
    limits: { archiveBytes: limits.archiveBytes, fileBytes: limits.fileBytes, recentAttempts: limits.recentAttempts },
    files,
  }
  const summary = JSON.stringify(redactor.redact(manifest), null, 2)
  if (hasExportSecret(summary)) throw Error("LOG_EXPORT_MANIFEST_REDACTION_FAILED")
  await writer.add("manifest.json", new BlobReader(new Blob([summary])))
  const zip = new Uint8Array(await (await writer.close()).arrayBuffer())
  if (zip.length > limits.archiveBytes) throw Error("LOG_EXPORT_BUDGET_EXCEEDED")
  return { zip, manifest: JSON.parse(summary) as typeof manifest }
}

// Secrets of the profile, read in memory only to prime redaction. Missing
// stores are normal; an unreadable one is reported without its contents.
export async function profileSecrets(input: {
  /** `<root>` of the Loginom profile (contains `connection/`). */
  loginom?: string
  /** opencode data directory (contains the database, and `auth.json` and `mcp-auth.json` of 0.4). */
  data?: string
  codec?: CredentialCodec
  /** Dock home `${LOGINOM_DOCK_HOME:-~/.loginom-dock}` with `config.json` (client/bin/dispatch.mjs). */
  dockHome?: string
  extra?: string[]
}) {
  const secrets: string[] = [...(input.extra ?? [])]
  const users: string[] = []
  let status: "ok" | "unavailable" = "ok"
  // When generations of the profile lost secrets that `secrets` therefore lacks: `secretsRetiredAt` of the archive.
  let retiredAt: number | undefined
  if (input.loginom) {
    const directory = join(input.loginom, "connection")
    const generations = join(directory, "generations")
    let history: string[] = []
    try {
      if (lstatSync(generations, { throwIfNoEntry: false })?.isDirectory()) history = readdirSync(generations)
    } catch {
      status = "unavailable"
    }
    // Never create profile directories: read only an existing store. Any entry
    // counts: the store refuses a linked record, which is then reported unavailable.
    if (
      lstatSync(join(directory, "connection.json"), { throwIfNoEntry: false }) ||
      lstatSync(join(directory, "pending.json"), { throwIfNoEntry: false }) ||
      history.length
    ) {
      const store = input.codec && connectionStore(directory, input.codec)
      // Every generation, not only the active one: an older chat may echo the
      // login and password of an account the profile used before.
      const reads = store
        ? [
            () => store.read(),
            () => store.pending(),
            ...history
              .filter((name) => /^\d+\.json$/.test(name))
              .map((name) => () => store.staged(Number(name.slice(0, -5)))),
          ]
        : []
      if (!store) status = "unavailable"
      for (const read of reads) {
        try {
          const connection = await read()
          if (connection) {
            secrets.push(connection.apiKey, connection.password)
            users.push(connection.username)
          }
        } catch {
          status = "unavailable"
        }
      }
      const retired = await store?.retired().catch(() => {
        status = "unavailable"
        return undefined
      })
      retiredAt = retired?.at
      users.push(...(retired?.users ?? []))
    }
  }
  if (input.data) {
    for (const file of ["auth.json", "mcp-auth.json"]) {
      const path = join(input.data, file)
      if (!lstatSync(path, { throwIfNoEntry: false })) continue
      try {
        collectStrings(JSON.parse(readStore(path)), secrets)
      } catch {
        status = "unavailable"
      }
    }
    // OpenCode 2 keeps provider and MCP credentials and account tokens in the profile database instead.
    const database = join(input.data, Product.database)
    if (lstatSync(database, { throwIfNoEntry: false })) {
      try {
        secrets.push(...(await databaseSecrets(database)))
      } catch {
        status = "unavailable"
      }
    }
  }
  if (input.dockHome) {
    // Dock client key `api_key` (loginom-runtime/client/lib/config.mjs).
    for (const file of ["config.json", join("profiles", "hermes-user.json")]) {
      const path = join(input.dockHome, file)
      if (!lstatSync(path, { throwIfNoEntry: false })) continue
      try {
        const key = JSON.parse(readStore(path))?.api_key
        if (typeof key === "string") secrets.push(key)
      } catch {
        status = "unavailable"
      }
    }
  }
  return {
    secrets: [...new Set(secrets.filter((value) => typeof value === "string" && value.length > 0))],
    users,
    status,
    retiredAt,
  }
}

// Credential fields of opencode `auth.json` (auth/index.ts) and `mcp-auth.json` (mcp/auth.ts), and of an OpenCode 2
// credential value with the OAuth client of an MCP server in its metadata (core/src/mcp/oauth.ts).
const credentialFields = new Set(["key", "access", "refresh", "token", "accessToken", "refreshToken", "clientSecret", "client_secret", "codeVerifier", "oauthState"])
function collectStrings(value: unknown, out: string[], depth = 0) {
  if (depth > 10 || !value || typeof value !== "object") return
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") {
      if (credentialFields.has(key)) out.push(item)
    } else collectStrings(item, out, depth + 1)
  }
}

// Read credential values and account tokens with query_only enabled. Node opens the database read-only.
// Bun opens it read-write because macOS system SQLite needs that mode to read a WAL database without -wal and -shm files.
async function databaseSecrets(file: string) {
  const db = await openCredentialDatabase(file)
  try {
    db.exec("PRAGMA query_only = ON")
    db.exec("PRAGMA busy_timeout = 5000")
    const secrets: string[] = []
    for (const row of db.rows("SELECT value FROM credential"))
      if (row && typeof row.value === "string") collectStrings(JSON.parse(row.value), secrets)
    for (const table of ["account", "control_account"])
      for (const row of db.rows(`SELECT access_token, refresh_token FROM ${table}`)) {
        if (row && typeof row.access_token === "string") secrets.push(row.access_token)
        if (row && typeof row.refresh_token === "string") secrets.push(row.refresh_token)
      }
    return secrets
  } finally {
    db.close()
  }
}

async function openCredentialDatabase(file: string) {
  if (!process.versions.bun) {
    const { DatabaseSync } = await import("node:sqlite")
    const db = new DatabaseSync(file, { readOnly: true })
    return { exec: (sql: string) => db.exec(sql), rows: (sql: string) => db.prepare(sql).all(), close: () => db.close() }
  }
  // A dynamic specifier keeps the Bun-only module out of Electron's bundle.
  const sqlite = "bun:sqlite"
  const { Database }: {
    Database: new (file: string, options: { readwrite: true; create: false }) => {
      exec(sql: string): unknown
      query(sql: string): { all(): Record<string, unknown>[] }
      close(): void
    }
  } = await import(sqlite)
  const db = new Database(file, { readwrite: true, create: false })
  return { exec: (sql: string) => db.exec(sql), rows: (sql: string) => db.query(sql).all(), close: () => db.close() }
}

// Credential stores are read only to learn values for masking and are never
// archived, so a store linked from elsewhere (shared OAuth) is followed.
function readStore(path: string) {
  const info = statSync(path)
  if (!info.isFile() || info.size > 1024 * 1024) throw Error("store-unreadable")
  return readFileSync(path, "utf8")
}
