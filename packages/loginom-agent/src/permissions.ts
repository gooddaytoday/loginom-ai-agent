// Product permissions (B2.6a; В-30, В-31, В-68, decision 12; ux-spec «Разрешения»): which permission requests belong to
// which of the six kinds of action the user sees, the product's defaults, and «Разрешать в этом разговоре».
//
// Layers, lowest precedence first:
// - the defaults are agent rules placed right after OpenCode's catch-all `* * allow` (`withDefaults`), so an agent's own
//   rules, the config's `permissions` (the settings mechanism in ux-spec) and the session's rules still override them,
//   and a configured deny still wins before any hook;
// - the `permission.evaluate` hook (`settle`) handles what rules cannot express: the conversation grant, a terminal
//   command of the agent and a dashboard's deletion, which always ask (В-31, В-102), a schedule's `run` check that never
//   runs, subagents, whose own rules may not loosen the product's defaults, and reading the product's own directories
//   outside the project;
// - a refused call does not end the turn (B2.6b, В-75): the user's «Отклонить» and a rule's deny reach the model as text
//   (`refusal`, applied in the plugin's `execute.after` and `execute.before`), and the call's metadata says which;
// - the kinds the settings deny are named to the model before it tries them (`deniedKinds`, B2.6b2);
// - the administrator's deny (B2.6c, В-69) is OpenCode's managed policy: `tool.use` statements of the product's system
//   config (`/etc/loginom-ai-agent`, `%ProgramData%\loginom-ai-agent`, MDM), which OpenCode's guarded policy plugin
//   applies in its `permission.evaluate` hook after every rule and before the product's. The product never lifts it
//   (`settle`), refuses the conversation grant for a kind it touches, and tells the model who denied (`refusal`).
import { posix } from "node:path"
import { setTimeout } from "node:timers/promises"
import {
  permissionEffect, permissionTable, serverPackageCopyPermission,
  settingRules, withPackageCopyRules, type Kind,
} from "@loginom-ai-agent/product/permissions"
import type { Plugin } from "@opencode/plugin"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import type { Permission } from "@opencode/schema/permission"
import { Wildcard } from "@opencode/util/wildcard"

export type { Kind } from "@loginom-ai-agent/product/permissions"

/** The kinds as the user sees them in «Настройки → Разрешения». */
export const kinds: Record<Kind, string> = {
  read: "Читать файлы проекта",
  write: "Создавать и менять файлы проекта",
  save: "Сохранять пакеты в Loginom",
  export: "Запускать сценарии с выгрузками",
  web: "Открывать сайты",
  terminal: "Терминал",
}

type Entry = (typeof permissionTable)[number]

/**
 * Every permission action of the server's tools and Dock operations that belongs to a kind, with its default (В-30).
 * An action that is not here — `question`, `skill`, `subagent`, `todowrite`, CodeMode `execute`, MCP tools, the other
 * Dock operations — belongs to no kind and keeps OpenCode's rules.
 */
export const table = permissionTable

/** The product's defaults as rules. */
export const rules: Permission.Ruleset = [
  ...table.map(({ action, resource, effect }) => ({ action, resource, effect })),
  // File delivery has its own ordinary permission outside the package-save grant. Owner decision 22.12.2026: it asks
  // nothing, since the question stopped every scenario; a configured rule can still ask or deny.
  { action: "loginom_dock_artifact_deliver", resource: "*", effect: "allow" },
]

/** An agent's rules with the defaults right after OpenCode's catch-all allow, or first when it has none. */
export function withDefaults(permissions: readonly Permission.Rule[]) {
  const configured = withPackageCopyRules(permissions)
  const at = configured.findIndex((rule) => rule.action === "*" && rule.resource === "*" && rule.effect === "allow")
  return [...configured.slice(0, at + 1), ...rules, ...configured.slice(at + 1)]
}

/** The table entry of a request: the same action, and every resource within the entry's resource. */
export function classify(action: string, resources: readonly string[]) {
  return table.find(
    (entry) => entry.action === action && resources.every((resource) => within(resource, entry.resource)),
  )
}

/**
 * Whether a request can share a conversation grant. Local-package uploads need their own explicit scope.
 */
export function grantable(entry: Entry | undefined, effect = entry?.effect, scopedPackage = false) {
  return (
    entry !== undefined &&
    entry.kind !== "terminal" &&
    entry.action !== "dashboard_delete" &&
    (entry.action !== "loginom_dock_prepare" || scopedPackage) &&
    entry.action !== "external_directory" &&
    effect === "ask"
  )
}

export function conversationGrantable(entry: Entry | undefined, rules: readonly Permission.Rule[], scopedPackage = false) {
  return entry !== undefined && grantable(entry, permissionEffect(entry, rules, Wildcard.match) ?? entry.effect, scopedPackage)
}

type Request = {
  readonly action: string
  readonly resources: readonly string[]
  readonly source?: unknown
  readonly effect: Permission.Effect
  readonly metadata?: Readonly<Record<string, unknown>>
}

export function comparisonExportRequest(request: Pick<Request, "action" | "metadata">) {
  return request.action === "loginom_dock_node_apply" && Array.isArray(request.metadata?.loginomExports)
}

/**
 * The product's word on a request the rules did not deny (a configured deny never reaches a hook). `subagent` is true
 * for a subagent's request, `granted` holds the session's conversation grants, `own` marks a read in the product's own
 * directories (`ownRead`).
 */
export function settle(
  request: Request,
  subagent: boolean,
  granted: ReadonlySet<Kind>,
  own = false,
  eligible = grantable,
) {
  // A deny reaches this hook only from an earlier one: the administrator's policy (B2.6c). Nothing the product allows
  // lifts it, and its text stays.
  if (request.effect === "deny") return { effect: "deny" as const }
  if (own) return { effect: "allow" as const }
  // Data could have left Loginom already: nothing but this user's answer sends it again.
  if (request.metadata?.[repeats] === true) return { effect: "ask" as const }
  const entry = classify(request.action, request.resources)
  if (!entry) return { effect: request.effect }
  if (entry.kind === "terminal") {
    if (subagent) return { effect: "deny" as const, message: terminalDenied }
    // A schedule's check has no source. It never runs, the terminal on or off: nobody answers its question, and an
    // approval given once would run the command unattended at every tick (В-31).
    if (request.source === undefined) return { effect: "deny" as const, message: scheduleRunDenied }
    // A command of the agent asks every time, whatever saved, configured or session rule allows it.
    return { effect: request.effect === "allow" ? ("ask" as const) : request.effect }
  }
  // So does a dashboard's deletion, whatever allows «Сохранять пакеты в Loginom» (В-102, ux-spec).
  if (entry.action === "dashboard_delete")
    return { effect: request.effect === "allow" ? ("ask" as const) : request.effect }
  // В-26: a comparison needs a decision on its specific list of exports.
  if (entry.kind === "export" && comparisonExportRequest(request)) return { effect: "ask" as const }
  // A subagent's own rules (`explore` allows sites and reading outside the project) do not loosen the defaults.
  const effect = subagent && entry.effect === "ask" && request.effect === "allow" ? "ask" : request.effect
  if (effect === "ask" && eligible(entry) && granted.has(entry.kind)) return { effect: "allow" as const }
  return { effect }
}

// В-75: the question before an agent copy names the package and the folder the copy goes to. `permission.assert` takes
// no message, so the text travels in the request's metadata and `permission.evaluate` shows it when the request asks.
const question = "loginomQuestion"
const repeats = "loginomRepeat"

// Owner decision copy-next-to-original: an own package is copied beside its original; a shared /common one goes to
// «Копии агента» in the personal folder.
const copySuffix = / — правка агента(?: (\d+))?$/u
export const copyQuestion = (packagePath: string, personalFolder?: string) => {
  const name = posix.basename(packagePath).slice(0, -4)
  const earlier = copySuffix.exec(name)
  const shared = packagePath.startsWith("/common/")
  const own = personalFolder && packagePath.startsWith("/user/")
    ? personalFolder + packagePath.slice("/user".length)
    : packagePath
  return {
    [question]: shared
      ? `Сделать копию «${posix.basename(packagePath)}» в «Копии агента»?`
      : `Сделать копию «${posix.basename(packagePath)}» рядом с оригиналом?`,
    input: {
      Пакет: packagePath,
      Папка: !shared
        ? posix.dirname(own)
        : personalFolder ? posix.join(personalFolder, "Копии агента") : "Копии агента",
      Копия: `${name.replace(copySuffix, "")} — правка агента${earlier ? ` ${Number(earlier[1] ?? 1) + 1}` : ""}.lgp`,
    },
  }
}

// A node of the kind `exports.hidden` is not an export: Loginom did not show what it would run. The list stays a list of
// strings, because an earlier application shows no other kind.
export const exportsQuestion = (nodes: readonly { label: string; type?: string }[]) => {
  const unseen = nodes.filter(({ type }) => type === "exports.hidden")
  const mixed = unseen.length < nodes.length
  return {
    [question]: mixed
      ? "Запускать сценарии с выгрузками?"
      : "Запустить сценарий? Не удалось увидеть, что выполнится внутри этих узлов: там может быть выгрузка.",
    loginomExports: nodes.map((node) => {
      const label = node.label || "Узел без названия"
      return mixed && unseen.includes(node) ? `${label} — не удалось увидеть, что внутри; там может быть выгрузка` : label
    }),
    requireUserDecision: true,
  }
}

// A step that sends data outside lost its reply, and the model runs such a step again.
export const repeatQuestion = {
  [question]: "Прошлый запуск мог уже отправить данные из Loginom. Отправить ещё раз?",
  [repeats]: true,
  requireUserDecision: true,
}

export function questionText(metadata: Readonly<Record<string, unknown>> | undefined) {
  const text = metadata?.[question]
  return typeof text === "string" ? text : undefined
}

/**
 * What the model reads instead of a refused call's error (B2.6b, В-75), so that it explains and the turn goes on: the
 * user's «Отклонить» (`Permission.DeclinedError`, which would end the step) and a rule that denies a kind
 * (`Permission.BlockedError` without a reason), by the cause inside the call's `Tool.Error`; the administrator's policy
 * that denies a kind (B2.6c) is told as such. Any other deny with its own reason (a hook's: a subagent's terminal, a
 * schedule check, nobody present) and a rejection with the user's words (`Permission.CorrectedError`) keep their text.
 */
export function refusal(cause: unknown, copyForEdit = false) {
  if (isDecline(cause)) return copyForEdit ? declinedCopyText : declinedText
  const blocked = blockedError(cause)
  if (!blocked) return
  const entry = classify(blocked.permission, blocked.resources)
  if (!entry) return
  if (blocked.reason === undefined) return deniedText(entry)
  if (policy(blocked.reason)) return policyDeniedText(entry)
  if (blocked.reason === terminalClosedText) return blocked.reason
}

/** Whether a check failed on the administrator's policy (B2.6c): a `Permission.BlockedError` with its reason. */
export function policyDenied(cause: unknown) {
  const reason = blockedError(cause)?.reason
  return reason !== undefined && policy(reason)
}

// The reasons of OpenCode's managed policy (`core/src/managed-policy.ts`, `statements`): a config document's, or an
// organization's that came with an integration. Statements of user and project config documents carry the first text
// too, and only ever add denies; the managed ones are loaded first and win.
const policy = (reason: string) => /^Blocked by (configuration policy|.+'s policy)$/s.test(reason)

/** OpenCode's plain decline: the user's «Отклонить», or an open question of a Location that shuts down. */
export const isDecline = (value: unknown) =>
  value instanceof Object && "_tag" in value && value._tag === "Permission.DeclinedError"

export const declinedText =
  "LOGINOM_PERMISSION_DECLINED: пользователь отклонил это действие, оно не выполнено. Не повторяйте его и не обходите " +
  "другим инструментом. Скажите пользователю, что не сделали, и продолжайте задачу без этого действия или спросите, " +
  "как поступить."

const declinedCopyText =
  "LOGINOM_PERMISSION_DECLINED: пользователь отклонил создание копии, копия не создана. Не повторяйте создание копии " +
  "и не обходите отказ другим инструментом. Скажите пользователю, почему копия не создана." +
  copyCheckSuggestion(serverPackageCopyPermission)

function copyCheckSuggestion(entry: Pick<Entry, "action">) {
  return entry.action === serverPackageCopyPermission.action
    ? " Предложите только проверку исходного пакета без правок."
    : ""
}

export const terminalClosedText = "Терминал недоступен в закрытом контуре."

export const deniedText = (entry: Pick<Entry, "action" | "kind">) =>
  `LOGINOM_PERMISSION_DENIED: «${kinds[entry.kind]}» (${entry.action}) запрещено правилами разрешений, действие не ` +
  "выполнено. Не повторяйте его и не обходите другим инструментом. Скажите пользователю, что не сделали и почему; " +
  "разрешить это пользователь может в «Настройки → Разрешения»." + copyCheckSuggestion(entry)

export const policyDeniedText = (entry: Pick<Entry, "action" | "kind">) =>
  `LOGINOM_POLICY_DENIED: «${kinds[entry.kind]}» (${entry.action}) запрещено политикой администратора, действие не ` +
  "выполнено. Не повторяйте его и не обходите другим инструментом. Скажите пользователю, что не сделали и почему; " +
  "изменить это может только администратор." + copyCheckSuggestion(entry)

/**
 * The kinds whose every table entry the rules deny, as the settings' «Запрещено» writes them (B2.6b2). OpenCode then
 * offers none of their tools whose action is denied outright. The terminal, off by default, is not named. `rules` are
 * the product's defaults and settings (the rules of the default agent `build`, which has no denies of its own) and the
 * session's; a later rule wins, as in OpenCode's `Permission.evaluate`. A later rule that allows or asks some of an
 * entry's resources keeps its kind unnamed.
 */
export function deniedKinds(rules: readonly Permission.Rule[]) {
  return (Object.keys(kinds) as Kind[]).filter(
    (kind) =>
      kind !== "terminal" &&
      settingRules(kind).every((entry) => {
        const decided = rules.findLastIndex(
          (rule) => Wildcard.match(entry.action, rule.action) && Wildcard.match(entry.resource, rule.resource),
        )
        const opened = rules.findLastIndex(
          (rule) =>
            rule.effect !== "deny" &&
            Wildcard.match(entry.action, rule.action) &&
            within(rule.resource, entry.resource),
        )
        return rules[decided]?.effect === "deny" && opened < decided
      }),
  )
}

/** The system text that names the denied kinds to the model. */
export const deniedKindsText = (denied: readonly Kind[]) =>
  `LOGINOM_PERMISSIONS_DENIED: в «Разрешениях» запрещено: ${denied.map((kind) => `«${kinds[kind]}»`).join(", ")}. ` +
  "Не пытайтесь делать эти действия и не обходите их другими инструментами. Если задача их требует, скажите " +
  "пользователю, что это запрещено в «Разрешениях» и разрешить может только он сам, и продолжайте без них."

/**
 * The call metadata of a refusal, for clients (0.4 `permissionDenied`): `declined` by the user, `denied` by a rule,
 * `policy` by the administrator (B2.6c).
 */
export const refusalMetadata = (text: string) => ({
  permissionDenied: true,
  permissionRefusal:
    text.startsWith("LOGINOM_PERMISSION_DECLINED:")
      ? ("declined" as const)
      : text.startsWith("LOGINOM_POLICY_DENIED:")
        ? ("policy" as const)
        : ("denied" as const),
})

export const terminalDenied = "LOGINOM_TERMINAL_DENIED: subagents do not run terminal commands in Loginom AI Agent"
export const scheduleRunDenied =
  "LOGINOM_SCHEDULE_RUN_DENIED: schedule checks do not run terminal commands in Loginom AI Agent; use a code check"

// The tools whose `external_directory` question is a read (`FileAccess.authorizeRead`, `glob`, `grep`, local data files).
const readers = new Set([
  "read",
  "glob",
  "grep",
  "loginom_file_admit",
  "loginom_file_profile",
  "loginom_file_scan",
  "loginom_file_sample",
])

/**
 * Whether a read by `tool` outside the project needs no question: the `external_directory` question of a reader, whose
 * every resource (`<directory>/*`, as `FileAccess` names it) lies in the product's own `directories` or in a folder that
 * is not hidden (owner decision 22.12.2026). Hidden folders such as `~/.ssh` hold keys and still ask, and so does every
 * write. `**` in a directory stands for any folders in between.
 */
export function ownRead(
  tool: string | undefined,
  request: Pick<Request, "action" | "resources">,
  directories: readonly string[],
) {
  if (request.action !== "external_directory" || tool === undefined || !readers.has(tool)) return false
  if (request.resources.length === 0) return false
  const roots = directories.map((root) => slash(root).split("/**/"))
  return request.resources.every((resource) => {
    const directory = slash(resource).replace(/\/\*$/, "")
    const segments = directory.split("/")
    if (segments.includes("..")) return false
    if (!segments.some((segment) => segment.startsWith(".") && segment !== ".")) return true
    return roots.some(([root, nested]) =>
      nested === undefined
        ? directory === root || directory.startsWith(root + "/")
        : directory.startsWith(root + "/") && (directory + "/").includes("/" + nested + "/", root.length),
    )
  })
}

const slash = (value: string) => value.replaceAll("\\", "/").replace(/\/+$/, "")

// Entry resources are `*`, a literal or a `prefix*`.
const within = (resource: string, pattern: string) =>
  pattern === "*" || resource === pattern || (pattern.endsWith("*") && resource.startsWith(pattern.slice(0, -1)))

// The fields of a `Permission.BlockedError` that a refusal names; Core's error classes stay out of the plugin.
function blockedError(value: unknown) {
  if (!(value instanceof Object) || !("_tag" in value) || value._tag !== "Permission.BlockedError") return
  return {
    permission: "permission" in value ? String(value.permission) : "",
    resources: "resources" in value && Array.isArray(value.resources) ? value.resources.map(String) : [],
    reason: "reason" in value && typeof value.reason === "string" ? value.reason : undefined,
  }
}

/**
 * `permission.assert` for a tool call that a stop withdraws (B2.9f, B2.9g; the dashboard's and the local file's questions).
 * 0.4 raced the question with the call's abort; the plugin's `assert` outlives a stopped call, so a stop withdraws the
 * call's own open question instead. The core's `reject` declines all the session's open questions (parallel
 * sub-agents', other tools'), so the withdrawn question is answered `once`: the call is aborted, and the caller must
 * check its signal after the answer, before the tool does anything.
 */
export async function askWithdrawn(
  permission: Pick<Plugin.Context["permission"], "assert" | "list" | "reply">,
  call: ToolContext,
  request: { action: string; resources: string[]; save?: string[]; metadata?: Record<string, unknown> },
) {
  const settled = { done: false }
  call.signal.throwIfAborted()
  const asking = permission
    .assert({
      sessionID: call.sessionID,
      agent: call.agent,
      source: { type: "tool", messageID: call.messageID, id: call.id },
      ...request,
    })
    .finally(() => {
      settled.done = true
    })
  const withdraw = async () => {
    // The question may not be open yet: its rules and hooks are still being evaluated.
    while (!settled.done) {
      const open = await permission.list({ sessionID: call.sessionID }).catch(() => [])
      await Promise.all(
        open
          .filter((item) => item.source?.messageID === call.messageID && item.source.id === call.id)
          .map((item) =>
            permission
              .reply({ sessionID: call.sessionID, requestID: item.id, decision: "once" })
              .catch(() => undefined),
          ),
      )
      await setTimeout(50)
    }
  }
  call.signal.addEventListener("abort", () => void withdraw(), { once: true })
  await asking
}
