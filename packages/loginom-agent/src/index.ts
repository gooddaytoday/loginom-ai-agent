/// <reference path="./guided-review.d.ts" />

import { conversationPackageAction, localPackageUploadPermission, packagePermissionAction, serverPackageCopyPermission } from "@loginom-ai-agent/product/permissions"
// Loginom AI Agent product plugin. Core runs it as a built-in server plugin: last in `post`, with a guarded and
// reserved ID (seam U1, `packages/core/src/plugin/product.ts`). The Host itself belongs to the server process
// (`./host`); this plugin leases it for its sessions (B2.3) and offers its Dock catalog (B2.5d).
import { basename, extname, join, resolve } from "node:path"
import { createHash } from "node:crypto"
import { LoginomHost } from "@loginom-ai-agent/loginom-host/adapter"
import { DiagnosticsRpc } from "@loginom-ai-agent/loginom-host/diagnostics-rpc"
import { PermissionConversation } from "@loginom-ai-agent/loginom-host/permission-rpc"
import { hostErrorText } from "@loginom-ai-agent/loginom-host/errors"
import { Definition as NetworkSettingsRpc } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { Package } from "@loginom-ai-agent/loginom-host/package-folder"
import { UploadRpc } from "@loginom-ai-agent/loginom-host/package-upload"
import { Runner } from "@loginom-ai-agent/loginom-host/runner-rpc"
import {
  ConnectionSettingsRpc,
  connectionRequiredTool,
  InstructionsDefinition,
  instructionsBytes,
  instructionsMaxBytes,
  TerminalPolicyRpc,
  type Status,
} from "@loginom-ai-agent/loginom-host/settings-rpc"
import { AcceptedFileConflict, ResumeWriteCheck, ResumeWriteResult, WriteAcceptances, WriteOutcomeAccept, WriteOutcomeInput, WriteOutcomeResult, StepCheckRequest, StepCheckResult } from "@loginom-ai-agent/loginom-host/step-state"
import { Plugin } from "@opencode/plugin"
import type { SessionActivePrompt, SessionContext } from "@opencode/plugin/promise/session"
import type { Permission } from "@opencode/schema/permission"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"
import { Global } from "@opencode/util/global"
import { Predicate, Schema } from "effect"
import { next, permits, type Profile } from "./access"
import { appVerifiedHandler } from "./app-verified"
import { AppVerifiedRpc } from "./app-verified-contract"
import { BrowserRecovery } from "./browser-recovery"
import { connectionSettings } from "./connection-settings"
import { ConversationSkillRpc, skillDraftMarker, skillDraftSchema, skillDraftTool } from "./conversation-skill"
import { Dashboard } from "./dashboard"
import { DashboardTarget } from "./dashboard-target"
import { Definition as Packages } from "./package-list-contract"
import { packageListHandlers } from "./package-list"
import { dashboardTools } from "./dashboard-tools"
import { diagnostics } from "./diagnostics"
import { dockTools } from "./dock"
import { documentationCopies } from "./documentation-copies"
import { copiedExports, copiedExportTurn, exportReceiptsRpc, exportSummary, profileExportReceipts } from "./export-receipts"
import { fileTools } from "./file-profile"
import { ServiceHost } from "./host"
import { windowsRpc } from "./windows-rpc"
import { localFiles } from "./local-file"
import { nodeOutputRpc, readNodeOutput, type ReadNodeOutputMessage } from "./node-output"
import { runPackageTrial } from "./package-trial"
import { applyCheckedPlanTool, hasBranch, runCheckedPlan } from "./package-plan"
import { DockReply } from "@loginom-ai-agent/loginom-host/loginom-result"
import guidedReview from "../../product/skills/package-linter/references/guided-review.md" with { type: "text" }
import { checkAfterCopyRefusal, checkedImprovementGuidance, checkKey, checkPrompt, clearPackageCheck, decodeCheck, improvementKey, packageCheck, prepareCheck } from "./package-check"
import { CheckedPlan, improveCheckMarker } from "@loginom-ai-agent/loginom-host/package-check-rpc"
import { packageDocs } from "./package-docs"
import { ClosePackageInput, PackageActionReply, packageStateRpc } from "./package-state-contract"
import { decodeLoginomMetadata } from "./loginom-metadata"
import { packageAccessRpc, visiblePackageAccess } from "./package-access"
import { registerPackageCopy } from "./package-copy"
import { registerPackageSchema } from "./package-schema"
import { packageVariablesHandler } from "./package-variables"
import { PackageVariablesSnapshot, packageVariablesRpc } from "./package-variables-contract"
import {
  classify,
  comparisonExportRequest,
  copyQuestion,
  conversationGrantable,
  deniedKinds,
  deniedKindsText,
  isDecline,
  kinds,
  ownRead,
  policyDenied,
  questionText,
  refusal,
  refusalMetadata,
  settle,
  table,
  terminalClosedText,
  withDefaults,
} from "./permissions"
import { repeatGuard } from "./repeat-guard"
import { apply, bundled, hub } from "./skills"
import { OwnSkillsRpc } from "./own-skills-contract"
import { ownSkillsProfile, type OwnSkillEditor } from "./own-skills"

export { ownSkillsProfile }
import { repeatedReadFailed, stepFacts } from "./step-attempts"
import { LoginomWorkRpc } from "./work-contract"

export { Dashboard }
export { checkNodeDraftDelivery } from "./node-draft-delivery"
export { removeExportReceipts } from "./export-receipts"
export { registerWindowRpc } from "./browser-window"
export { registerPackageReferencesRpc } from "./package-references"
export { modelServerHandlers } from "./model-server"
export { modelServerFetch } from "./model-server-network"
export { isModelServerID, modelServerIDFamily } from "@loginom-ai-agent/loginom-host/model-server-id"
export { ModelServerRpc } from "@loginom-ai-agent/loginom-host/model-server-rpc"

export const instructionsKey = "profile-instructions"

export function profileInstructions(text: unknown) {
  return typeof text === "string" && text.trim() && instructionsBytes(text) <= instructionsMaxBytes ? text : undefined
}

// The checks 0.4's product CLI made before the model (B2.7a4b): its `run` asks them of this server's Host before it
// prompts (`ServiceHost.preflight`). The answer is a product code, or none when the run may go on.
const preflight = {
  id: "loginom.preflight",
  methods: {
    check: {
      input: {
        type: "object",
        properties: { automation: { type: "boolean" } },
        required: ["automation"],
        additionalProperties: false,
      },
      output: { type: "object", properties: { code: { type: "string" } }, additionalProperties: false },
    },
  },
  events: {},
} as const

const invalidSessionErrors = { invalid_session: Schema.toStandardSchemaV1(Schema.Struct({})) }

const writeOutcome = {
  id: "loginom.write-outcome",
  methods: {
    check: {
      input: Schema.toStandardSchemaV1(WriteOutcomeInput),
      errors: invalidSessionErrors,
      output: Schema.toStandardSchemaV1(WriteOutcomeResult),
    },
    accept: {
      input: Schema.toStandardSchemaV1(WriteOutcomeAccept),
      errors: invalidSessionErrors,
      output: Schema.toStandardSchemaV1(WriteOutcomeResult),
    },
    acceptedCalls: {
      input: Schema.toStandardSchemaV1(ResumeWriteCheck),
      errors: invalidSessionErrors,
      output: Schema.toStandardSchemaV1(WriteAcceptances),
    },
    checkBeforeContinue: {
      input: Schema.toStandardSchemaV1(ResumeWriteCheck),
      errors: invalidSessionErrors,
      output: Schema.toStandardSchemaV1(ResumeWriteResult),
    },
  },
  events: {},
} as const

const loginomStep = {
  id: "loginom.step",
  methods: {
    checkState: {
      input: Schema.toStandardSchemaV1(StepCheckRequest),
      errors: invalidSessionErrors,
      output: Schema.toStandardSchemaV1(StepCheckResult),
    },
  },
  events: {},
} as const

// Prompt metadata key that carries the wizard's one-time token to admission and its receipt to delivery.
const token = "loginom.runner"
const wizardKey = (sessionID: string, messageID: string) => `wizard:${sessionID}:${messageID}`
// The documentation wizard's run beside that receipt (C4.3): the package copy's name and whether the user described
// the document, so the generator names the result as the wizard expects and skips the standard structure check.
const documentationKey = (sessionID: string, messageID: string) => `${wizardKey(sessionID, messageID)}:documentation`
const isDocumentationRun = Schema.is(Schema.Struct({ filename: Schema.String, custom: Schema.Boolean }))
// Permission request metadata key of the product's own check of the rules (B2.6b).
const marker = "loginom.permission.probe"

// The product's one `loginom.permission` registration: the terminal policy of a closed network and «Разрешать в этом
// разговоре» (B2.6a), whose contract the permission dock shares.
const permission = {
  ...TerminalPolicyRpc,
  methods: { ...TerminalPolicyRpc.methods, ...PermissionConversation.methods },
} as const

export const pluginID = "loginom.product"

export function requiresSessionRpcLocation(rpcID: string, method: string) {
  return rpcID === exportReceiptsRpc.id && method === "localFile"
}

export function usesSessionRpcLocation(rpcID: string, method: string) {
  return (
    (rpcID === packageStateRpc.id && method === "snapshot") ||
    (rpcID === packageAccessRpc.id && method === "recheck") ||
    (rpcID === loginomStep.id && method === "checkState") ||
    (rpcID === writeOutcome.id && (method === "check" || method === "accept" || method === "acceptedCalls" || method === "checkBeforeContinue")) ||
    (rpcID === DiagnosticsRpc.id && (method === "status" || method === "report")) ||
    (rpcID === LoginomWorkRpc.id && (method === "busy" || method === "recovery"))
  )
}

type PackageConversation = {
  id: string
  title?: string
  location: { directory: string; workspaceID?: string }
}

export default (
  readSession: (sessionID: string) => Promise<PackageConversation | undefined>,
  options: {
    terminalDisabled: boolean
    readMessage: ReadNodeOutputMessage
    bindOwnSkills: ReturnType<typeof ownSkillsProfile>
    registerSkills: (apply: (editor: OwnSkillEditor) => void) => Promise<void>
    skillPolicy: (id: string, managedOnly: boolean) => "allow" | "deny" | undefined
  },
  storedAssistants: (sessionID: Session.ID, before?: SessionMessage.ID) => AsyncIterable<readonly SessionMessage.MediaInfo[]>,
) => Plugin.define({
  id: pluginID,
  setup: async (ctx) => {
    const packageConversation = async (sessionID: string, workspaceID: string | undefined = ctx.location.workspaceID) => {
      if (ctx.location.workspaceID !== undefined && workspaceID !== ctx.location.workspaceID) return
      const session = await readSession(sessionID)
      return session?.location.directory === ctx.location.directory
        && session.location.workspaceID === workspaceID ? session : undefined
    }
    const ownsSession = async (sessionID: string) => (await packageConversation(sessionID)) !== undefined
    const readInstructions = async () => {
      const text = await ctx.storage.get(instructionsKey)
      return { text: typeof text === "string" ? text : "" }
    }
    type ReviewGrant = { sessionID: string; profile: "package-check"; admit: () => Promise<boolean> }
    const pending = new Map<string, typeof Runner.methods.start.input.Type | ReviewGrant>()
    const checking = new Set<string>()
    // A dashboard's work folder confines every session of its Location to `loginom-dashboard` for good (B2.9b, 0.4
    // `baseProfile`): no skill, attachment or wizard grant changes it, and a subsession or a fork lives here too.
    const dashboard = Dashboard.latch(ctx.location.directory)
    const skillDraftAvailable = () => !dashboard()
    // A dashboard chat runs only on its own draft (B2.9d): an old chat of a folder that was deleted or prepared again,
    // or one moved in from elsewhere, is refused before its prompt is admitted, before the model and before any tool.
    const binding = Dashboard.binding(ctx, dashboard)
    const bound = async (sessionID: string) => {
      const refused = await binding.refusal(sessionID)
      if (refused) throw new Error(refused)
    }
    // The chats whose running execution deleted their dashboard (B2.9g): it ends with one answer of the model.
    const deleted = new Set<string>()

    // Skill sources (G6): the bundled catalog owns the product's skill IDs and names, so only it grants access.
    const resources = process.env.LOGINOM_AI_AGENT_RESOURCES
    const { catalog, packageDocsReferences } = await bundled(resources)
    const ownSkills = await options.bindOwnSkills(ctx, (id) => {
      if (options.skillPolicy(id, false) === "deny") return false
      if (!id.startsWith("file.")) return true
      return !options.terminalDisabled || options.skillPolicy(id, true) === "allow"
    })
    await options.registerSkills((editor) => {
      ownSkills.apply(editor)
      apply(editor, catalog, hub, packageDocsReferences)
    })
    // The delivered task, its profile and whether a user steer waits, read once per task. A read scans every answer since
    // the prompt, so reading on each step or tool call grows with the square of a long task's calls. The prompt and its
    // completed calls change only at a step boundary, and after a step that called a tool only a steer is delivered there.
    // So `experimental.tools.prepare` reads again at the first step, after a step without tool calls (where a queued
    // prompt is delivered), after a skill call and while a steer waits. A steer revokes the grant once admitted: its
    // prompt and each inbox change drop the read, so the next check sees it.
    type DeliveredTurn = {
      task: SessionMessage.ID | ""
      profile: Profile
      steering: boolean
      inherited: boolean
      skillDraft: boolean
    }
    const turns = new Map<string, Promise<DeliveredTurn>>()
    const turn = (sessionID: string) => {
      const cached = turns.get(sessionID)
      if (cached) return cached
      const read = ctx.session.experimental.activePrompt({ sessionID }).then(async (active): Promise<DeliveredTurn> => ({
        task: active.user?.id ?? "",
        profile: await deliveredProfile(sessionID, active),
        steering: active.steering,
        skillDraft: !active.inherited && active.user?.metadata?.[skillDraftMarker] === true,
        inherited: active.inherited,
      }))
      turns.set(sessionID, read)
      // A failed read is not kept, so the next check reads again.
      read.catch(() => turns.get(sessionID) === read && turns.delete(sessionID))
      return read
    }
    const task = async (sessionID: string) => (await turn(sessionID)).task
    const structuralPlan = async (sessionID: string) => {
      const current = await turn(sessionID)
      if (!current.task || current.inherited || current.steering || current.profile === "loginom-dashboard") return

      const plan = await ctx.storage.get(improvementKey(sessionID, current.task))
      if (!Schema.is(CheckedPlan)(plan) || !hasBranch(plan)) return

      const active = await ctx.session.experimental.activePrompt({ sessionID })
      if (active.user?.id !== current.task || active.steering || active.inherited ||
          active.user.metadata?.[improveCheckMarker] !== true) return

      return { plan, prompt: current.task }
    }
    const applyingPlans = new Set<string>()
    // What each session's current step has called since its boundary: a tool continues the turn, a skill call also changes
    // the task's profile.
    const steps = new Map<string, "tool" | "skill">()
    const checkReadFailures = new Set<string>()
    // The task each session's Dock and repeat guard last prepared a step for.
    const tasks = new Map<string, string>()
    const attached = (current: Profile, id: unknown) =>
      catalog.some((entry) => entry.id === id) ? next(current, id) : current
    const deliveredProfile = async (sessionID: string, active: SessionActivePrompt): Promise<Profile> => {
      const user = active.user
      if (!user || active.inherited) return "default"
      const wizard = user.metadata?.[token] === true ? await ctx.storage.get(wizardKey(sessionID, user.id)) : undefined
      if (wizard === "package-check") return wizard
      let current = next("default", wizard)
      for (const skill of user.skills ?? []) current = attached(current, skill.id)
      for (const call of active.tools) if (call.name === "skill") current = attached(current, call.input.id)
      return current
    }
    const deliveredDocumentation = async (sessionID: string) => {
      const active = await ctx.session.experimental.activePrompt({ sessionID })
      const user = active.user
      if (!user || active.inherited || user.metadata?.[token] !== true) return
      const run = await ctx.storage.get(documentationKey(sessionID, user.id))
      return isDocumentationRun(run) ? run : undefined
    }
    const profile = async (sessionID: string): Promise<Profile> => {
      if (dashboard()) return "loginom-dashboard"
      const current = await turn(sessionID)
      return current.steering && current.profile !== "package-check" ? "default" : current.profile
    }
    // A dashboard session sees none of its Location's MCP servers: no tools, resources or prompts (0.4 `allowsMcp`).
    await ctx.mcp.transform((editor) => {
      if (dashboard()) editor.list().forEach(([name]) => editor.remove(name))
    })
    // The dashboard's tools exist only in its Location (B2.9e…g), outside the CodeMode catalog like every tool no
    // other profile permits. Its draft server stops when the plugin unloads.
    const drafts = dashboardTools(ctx.location.directory, resources, {
      permission: ctx.permission,
      bound,
      retire: async (sessionID) => {
        await binding.retire(sessionID)
        deleted.add(sessionID)
      },
    })
    await ctx.tool.transform((editor) => {
      if (dashboard()) [drafts.draft, drafts.publish, drafts.remove].forEach((tool) => editor.add(tool))
    })

    // A tool that needs a grant never enters the CodeMode catalog, which the model sees without a grant (spike S1).
    // Only tools registered without `codemode: false` are touched: a Promise-API update re-wraps the tool's executor.
    await ctx.tool.transform((editor) => {
      editor
        .list()
        .filter((tool) => tool.options?.codemode !== false && !permits("default", tool.id))
        .forEach((tool) =>
          editor.update(tool.id, (item) => {
            item.options = { namespace: item.options?.namespace, permission: item.options?.permission, codemode: false }
          }),
        )
    })

    // Host lease (B2.3, G3): one Host run per session execution, as 0.4 `turnLifecycle.acquireRun` held one per run. It
    // is taken when the execution starts (at its first step boundary at the latest), or by the first tool that needs it
    // if that comes first, and released when the execution succeeds, fails or is interrupted; a steer prompt joins the
    // running execution and its lease. A plugin that is disposed releases what it still holds. Without a ready Host the
    // lease is `undefined`. A failed record write only loses that lease: the event loop below must keep running to
    // release the others.
    const runs = new Map<string, { owner: string; lease: Promise<ServiceHost.Lease | undefined>; endTurn: () => Promise<void> }>()
    const diagnosticPrefix = "diagnostic:"
    const workspaceConversation = (owner: string) =>
      owner.startsWith(diagnosticPrefix) ? owner.slice(diagnosticPrefix.length) : owner
    const hostStarting = new Set<string>()
    // Why the Host refused a session's lease; the model is told (B2.5d).
    const refused = new Map<string, string>()
    // A dashboard session never leases the Host (0.4 `turnLifecycle.acquireRun`): without a lease it has no Dock
    // catalog and no Loginom hints either.
    const hold = (sessionID: string, owner = sessionID) => {
      const current = runs.get(sessionID)
      if (current?.owner === owner) return current.lease

      const endTurn = current?.endTurn ?? ServiceHost.connectionSettings.holdTurn(sessionID)
      const released = current?.lease.then((previous) => previous && ServiceHost.release(previous).catch(() => undefined))
      const lease = dashboard()
        ? Promise.resolve(undefined)
        : Promise.resolve(released).then(() => ServiceHost.acquire(owner)).then(
            (lease) => {
              refused.delete(sessionID)
              return lease
            },
            (error) => {
              refused.set(sessionID, "acquire: " + hostErrorText(error))
              return undefined
            },
          )
      runs.set(sessionID, { owner, lease, endTurn })
      return lease
    }
    const drop = async (sessionID: string) => {
      const current = runs.get(sessionID)
      runs.delete(sessionID)
      turns.delete(sessionID)
      steps.delete(sessionID)
      checkReadFailures.delete(sessionID)
      tasks.delete(sessionID)
      refused.delete(sessionID)
      offered.delete(sessionID)
      deleted.delete(sessionID)
      hostStarting.delete(sessionID)
      dock.forget(sessionID)
      const lease = await current?.lease
      if (lease) await ServiceHost.release(lease).catch(() => undefined)
      await current?.endTurn()
    }

    const receipts = profileExportReceipts()
    const ancestorReceipt = async (parent: string, file: Parameters<typeof receipts.original>[1]) => {
      let ancestor: string | undefined = parent
      while (ancestor && await ownsSession(ancestor).catch(() => false)) {
        const original = receipts.original(ancestor, file)
        if (original) return original
        ancestor = (await ctx.session.get({ sessionID: ancestor }).catch(() => undefined))?.fork?.sessionID
      }
    }

    // Browser recovery (G4), 0.4 `turnLifecycle.endTurn`: when the session would go idle while an attempt still holds the
    // Loginom page, one reminder per attempt keeps the same execution working. A synthetic message is not a prompt, so the
    // task and its grant stay. The second end stops the attempt instead of repeating the instruction.
    await ctx.session.hook("experimental.idle", async (event) => {
      const recovery = BrowserRecovery.active(await ctx.session.context({ sessionID: event.sessionID }))
      if (!recovery) return
      if (!recovery.reminded) {
        await ctx.session.synthetic({
          sessionID: event.sessionID,
          text: BrowserRecovery.reminder(recovery.operationID),
          metadata: { browser_recovery_reminder: recovery.attempt },
        })
        return
      }
      const lease = await runs.get(event.sessionID)?.lease
      await lease
        ?.call(
          "dock_browser_recovery",
          {
            action: "stop",
            operation_id: recovery.operationID,
            reason: "The agent ended its turn again without finishing browser recovery.",
          },
          await task(event.sessionID),
        )
        .catch(() => undefined)
    })

    // Product permissions (B2.6a, `./permissions`): the defaults go into every agent's rules, the hook settles what rules
    // cannot express. It is registered before `localFiles`, whose rules-only check then still turns a remaining `ask`
    // into `allow`. Core copies session.permissions into forks and children. The plugin store keeps each grant
    // bound to the session that received it, even after a restart.
    const subagents = new Set<string>()
    const conversationPrefix = (sessionID: string) => `permission/conversation/${sessionID}/`
    const conversationKey = (sessionID: string, scope: string) => conversationPrefix(sessionID) + scope
    const packageGrants = new Map<string, Set<string>>()
    const packageQuestions = new Map<string, string>()
    // The product's own directories outside the project, which the agent reads without the «outside the project»
    // question (B2.6a2): the full text of a large tool result (`<data>/tool-output`, where OpenCode and `dock.ts` keep
    // it), the bundled skills' files and the `plan` agent's plans (the directory of `core/src/plugin/plan.ts`).
    const own = [
      join(Global.Path.data, "tool-output"),
      ...(resources ? [join(resources, "skills")] : []),
      join(Global.Path.home, ".loginom-ai-agent", "plan"),
    ]
    // The tool behind a running call (`<message> <call>`), so the hook can tell a read from a write.
    const calls = new Map<string, string>()
    // The tools each session's latest request offered the model (B2.6b).
    const offered = new Map<string, Set<string>>()
    // The product's defaults and settings: the rules of the default agent `build`, which has none of its own (B2.6b2).
    const settings: Permission.Rule[] = []
    const eligible = (entry: ReturnType<typeof classify>, scopedPackage = false) =>
      conversationGrantable(entry, settings, scopedPackage)
    await ctx.agent.transform((editor) => {
      subagents.clear()
      editor.list().forEach((agent) => {
        if (agent.mode === "subagent") subagents.add(agent.id)
        editor.update(agent.id, (item) => {
          item.permissions.splice(
            0,
            item.permissions.length,
            ...withDefaults(item.permissions).map((rule) => ({ ...rule })),
          )
          if (item.id === "build") settings.splice(0, settings.length, ...item.permissions.map((rule) => ({ ...rule })))
        })
      })
    })
    // A check of the rules and the administrator's policy (B2.6b, B2.6c): the hook answers its marker without a question,
    // so only a rule's deny or the policy's fails it. Once the Location shuts down, `Permission.assert` dies with a
    // decline instead.
    const probe = crypto.randomUUID()
    const rules = (
      call: { sessionID: string; agent?: string; messageID?: string; id?: string },
      action: string,
      resources = ["*"],
    ) =>
      ctx.permission
        .assert({
          sessionID: call.sessionID,
          agent: call.agent,
          action,
          resources,
          ...(call.messageID && call.id ? { source: { type: "tool", messageID: call.messageID, id: call.id } } : {}),
          metadata: { [marker]: probe },
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        )
    await ctx.permission.hook("evaluate", async (event) => {
      const tool = event.source ? calls.get(`${event.source.messageID} ${event.source.id}`) : undefined
      if (event.action === "skill" && event.effect !== "deny" && event.source?.type === "tool" &&
        event.resources.some((id) => !ownSkills.canInvoke(id))) {
        // Only a reference read may use a draft from this turn's explicit user attachment.
        const active = tool === "read" ? await ctx.session.experimental.activePrompt({ sessionID: event.sessionID }) : undefined
        const attachments = active && !active.inherited && !active.steering ? active.user?.skills : undefined
        if (event.resources.some((id) => !ownSkills.canInvoke(id, attachments?.some((skill) => skill.id === id)))) {
          event.effect = "deny"
          return
        }
      }
      if (options.terminalDisabled && event.action === "shell" && event.effect !== "deny") {
        event.effect = "deny"
        event.message = terminalClosedText
        return
      }
      if (event.metadata?.[marker] === probe) {
        // The policy's deny arrives from OpenCode's hook, which runs before this one (B2.6c).
        if (event.effect !== "deny") event.effect = "allow"
        return
      }
      // A dashboard session reaches nothing outside its work folder and writes only in `src`, without a question
      // (B2.9c). It is settled before `settle`, whose own directories (`ownRead`) are outside. A deny that arrives here
      // is the administrator's policy (B2.6c), and it stays. The draft is checked again here, the last step before
      // OpenCode reads or writes the file (B2.9d).
      const live = dashboard() && event.effect !== "deny"
      const refused = live ? await binding.refusal(event.sessionID) : undefined
      const word = refused
        ? { effect: "deny" as const, message: refused }
        : live
          ? Dashboard.settle(ctx.location.directory, event)
          : undefined
      if (word) {
        event.effect = word.effect
        if ("message" in word) event.message = word.message
        return
      }
      const entry = classify(event.action, event.resources)
      const packageAction = conversationPackageAction(event)
      const grantScope = packageAction ?? (packagePermissionAction(event) ? undefined : entry?.kind)
      const canGrant = !comparisonExportRequest(event) && eligible(entry, packageAction !== undefined)
      const granted =
        event.effect !== "deny" &&
        canGrant &&
        grantScope &&
        (await ctx.storage.get(conversationKey(event.sessionID, grantScope))) === true
      const settled = settle(
        event,
        event.agent !== undefined && subagents.has(event.agent),
        granted && entry ? new Set([entry.kind]) : new Set(),
        ownRead(tool, event, own),
        () => canGrant,
      )
      const packageAllowed =
        settled.effect === "ask" && canGrant && packageAction && packageGrants.get(packageAction)?.has(event.sessionID)
      event.effect = packageAllowed ? "allow" : settled.effect
      if (event.effect === "ask" && packageAction === serverPackageCopyPermission.action && event.metadata) {
        const input = event.metadata.input
        if (input && typeof input === "object" && "Пакет" in input && typeof input.Пакет === "string") {
          const connection = await ServiceHost.packageCopyConnection(AbortSignal.timeout(1_000)).catch(() => undefined)
          if (connection) Object.assign(event.metadata, copyQuestion(input.Пакет, connection.folder))
        }
      }
      // A deny keeps its own reason; only a question gets the request's text (В-75).
      const message = settled.message ?? (event.effect === "ask" ? questionText(event.metadata) : undefined)
      if (message) event.message = message
    })

    // Local data files for Loginom (B2.5a). `loginom_file_admit` takes the execution's Host lease and answers
    // LOGINOM_HOST_NOT_READY only without one. The file profile tools (B2.5b1) need no Host. Like every `loginom_*` tool,
    // they need the `loginom-automation` grant. `package_docs_run` (B2.5c) needs neither Host nor browser, only the
    // `package-docs` grant.
    const profiles = join(Global.Path.data, "file-profiles")
    const files = await localFiles(ctx, profiles)
    const connection = connectionSettings(undefined, { publicStandDisabled: options.terminalDisabled })
    const { settledStatus, ...loginomSettings } = connection
    const connectionNeeded = (value: Status) =>
      value.state === "unconfigured" || value.browserFailed || value.recoveryPending ||
      (value.state !== "ready" && value.failed)
    const repeats = repeatGuard({
      ask: ctx.tool.ask,
      interrupt: (sessionID) => ctx.session.interrupt({ sessionID }),
    })
    await ctx.tool.transform((editor) => {
      editor.add({
        name: skillDraftTool,
        description:
          "Present a skill draft in the conversation for the user to review and edit. Call once only when the user asks to turn work from this conversation into a skill. It does not save or activate a skill. After the call, tell the user they can review the draft in the editor.",
        input: skillDraftSchema,
        options: { codemode: false },
        execute: async (draft) => ({
          content: "Skill draft prepared for review in the editor.",
          metadata: { [skillDraftMarker]: draft },
        }),
      })
      editor.add({
        name: connectionRequiredTool,
        description:
          "Only when the user's task requires opening or changing a Loginom server package, check connection readiness and show the connection card if setup is required. Do not use for questions or local package documentation.",
        input: { type: "object", properties: {}, additionalProperties: false },
        options: { codemode: false },
        execute: async (_, call) => {
          const signal = call.signal
          const status = await settledStatus(signal)
          signal.throwIfAborted()
          if (!status.ok)
            return { content: "Loginom is unavailable. Explain that the Loginom operation could not start and stop." }
          if (!connectionNeeded(status.value))
            return { content: "No Loginom setup is required. Continue the task using the Loginom tools now available." }
          return {
            content: status.value.recoveryPending
              ? "Loginom has an incomplete operation to recover. Let the user verify the scenario in Loginom and confirm recovery in the card. End this turn without retrying, opening packages, or suggesting new connection settings."
              : "Loginom is not connected. The connection card is visible to the user. End this turn without retrying or opening packages. The application will signal when the user connects.",
            metadata: { connectionRequired: true },
          }
        },
      })
      editor.add(
        repeats.wrap(
          files.admitTool(async (sessionID) => {
            const host = await hold(sessionID)
            return host && { host, userMessage: await task(sessionID) }
          }),
        ),
      )
      fileTools(files, profiles).forEach((tool) => editor.add(tool))
      editor.add(packageDocs(files, ctx.location.directory, resources, deliveredDocumentation))
      editor.add(packageCheck(ctx, async (sessionID) => {
        const active = await ctx.session.experimental.activePrompt({ sessionID })
        if (await deliveredProfile(sessionID, active) === "package-check") return active
      }, async (source, node, call) => {
        const user = await task(call.sessionID)
        const active = async () => {
          const prompt = await ctx.session.experimental.activePrompt({ sessionID: call.sessionID })
          return !!user && prompt.user?.id === user && !prompt.steering && !prompt.inherited &&
            await deliveredProfile(call.sessionID, prompt) === "package-check"
        }
        if (!await active()) throw Error("PACKAGE_CHECK_SCOPE_DENIED")
        for (const action of [serverPackageCopyPermission.action, "loginom_dock_node_read"]) {
          const denied = await rules(call, action)
          if (denied) throw denied
        }
        // A diagnostic calculation can leave unsaved native state. The approved plan
        // uses the conversation's ordinary workspace and starts from the checked bytes.
        const lease = await hold(call.sessionID, diagnosticPrefix + call.sessionID)
        if (!lease) throw Error("LOGINOM_HOST_NOT_READY")
        await dock.bind(lease, user, "loginom-automation")
        return runPackageTrial(lease, user, source, node, call, active)
      }))
      editor.add({
        name: applyCheckedPlanTool,
        description: "Apply the exact approved review plan on its working copy. The tool returns verified, unresolved and pending items and the copy's save status.",
        input: Schema.Struct({}),
        options: { codemode: false },
        execute: async (_, call) => {
          const approved = await structuralPlan(call.sessionID)
          if (!approved) throw Error("PACKAGE_CHECK_SCOPE_DENIED")

          const plan = approved.plan
          const id = createHash("sha256").update(JSON.stringify(plan)).digest("hex")
          const key = improvementKey(call.sessionID, "execution:" + approved.prompt)
          if (applyingPlans.has(key)) throw Error("PACKAGE_CHECK_PLAN_BUSY")

          applyingPlans.add(key)
          try {
            const previous = await ctx.storage.get(key)
            if (previous) return { content: JSON.stringify(previous) }

            const requirements = [
              { action: serverPackageCopyPermission.action, resources: ["*"] },
              { action: "loginom_dock_node_apply", resources: [...new Set(plan.edits.flatMap((edit) =>
                edit.mode === "branch" ? edit.steps.map((step) => step.nodeType) : [edit.nodeType]))] },
              { action: "loginom_dock_node_read", resources: ["*"] },
              { action: "loginom_dock_action_describe", resources: ["*"] },
              { action: "loginom_dock_workspace_observe", resources: ["*"] },
              { action: "loginom_dock_node_wait", resources: ["*"] },
              { action: "loginom_dock_action_run", resources: ["*"] },
            ]
            for (const requirement of requirements) {
              const denied = await rules(call, requirement.action, requirement.resources)
              if (denied) throw denied
            }

            const lease = await hold(call.sessionID)
            if (!lease) throw Error("LOGINOM_HOST_NOT_READY")
            await dock.bind(lease, approved.prompt, "loginom-automation")
            await lease.tools()
            call.signal.throwIfAborted()
            await ctx.storage.set(key, { status: "incomplete", reason: "PACKAGE_CHECK_PLAN_INTERRUPTED" })
            const prefix = "review-" + createHash("sha256").update(JSON.stringify([call.sessionID, approved.prompt, id])).digest("hex").slice(0, 24)
            const result = await runCheckedPlan(plan, async (name, args, trialNode) => {
              call.signal.throwIfAborted()
              const active = await ctx.session.experimental.activePrompt({ sessionID: call.sessionID })
              if (active.user?.id !== approved.prompt || active.steering || active.inherited ||
                  active.user.metadata?.[improveCheckMarker] !== true)
                throw Error("PACKAGE_CHECK_SCOPE_DENIED")

              const granted = await ctx.storage.get(improvementKey(call.sessionID, approved.prompt))
              if (!Schema.is(CheckedPlan)(granted) || createHash("sha256").update(JSON.stringify(granted)).digest("hex") !== id)
                throw Error("PACKAGE_CHECK_SCOPE_DENIED")

              const connection = await ServiceHost.packageCopyConnection(call.signal)
              if (lease.generation !== plan.generation || connection.generation !== plan.generation || connection.identity !== plan.connection)
                throw Error("PACKAGE_CHECK_SOURCE_CHANGED")

              const checked = ["dock_node_wait", "dock_workspace_observe", "dock_action_describe"].includes(name) ? undefined
                : { path: plan.path, sha256: plan.sha256, plan: true as const, ...(trialNode && { trialNode }) }
              const response = Schema.decodeUnknownSync(DockReply)(await lease.call(name, args, approved.prompt, call.signal,
                undefined, undefined, undefined, undefined, { turn: call.messageID, call: call.id }, checked))
              if (name === "dock_prepare") await lease.tools()

              const text = response.content.find((item) => item.type === "text")?.text
              const body = typeof text === "string"
                ? Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(text) : undefined
              const value = body?._tag === "Some" ? body.value : response.structuredContent
              if (response.isError) {
                const failure = Schema.decodeUnknownOption(Schema.Struct({ error: Schema.Struct({ code: Schema.String }) }))(value)
                const code = failure._tag === "Some" && failure.value.error.code
                if (code === "checked_source_changed") throw Error("PACKAGE_CHECK_SOURCE_CHANGED")
                if (code === "checked_plan_copy_changed") throw Error("PACKAGE_CHECK_PLAN_COPY_CHANGED")
                throw Error("PACKAGE_CHECK_PLAN_OPERATION_UNCONFIRMED")
              }

              return value
            }, prefix)
            await ctx.storage.set(key, result)
            return { content: JSON.stringify(result) }
          } finally {
            applyingPlans.delete(key)
          }
        },
      })
    })

    // Bind the Host run and refresh its Dock catalog before the request takes its tool snapshot.
    const dock = await dockTools({
      plugin: ctx,
      files,
      profiles,
      lease: hold,
      // Before the Host's handshake every lease, even one already asked for, would wait for it.
      ready: () => ServiceHost.connected(),
      failure: (sessionID) => refused.get(sessionID),
      task,
      recordExport: receipts.record,
      wrap: repeats.wrap,
    })

    // The lease events start once the catalog that `drop` clears exists.
    const stop = new AbortController()
    // Upload and copy questions keep separate «always» grants for the conversation (В-75).
    void (async () => {
      const types = ["permission.asked", "permission.replied"] as const
      for await (const event of ctx.event.subscribe({ types: [...types], signal: stop.signal })) {
        if (event.type === "permission.asked") {
          const action = conversationPackageAction(event.data)
          if (action && event.data.save?.length === 0) packageQuestions.set(event.data.id, action)
          continue
        }
        const action = packageQuestions.get(event.data.requestID)
        packageQuestions.delete(event.data.requestID)
        if (!action || event.data.reply !== "always") continue
        const sessions = packageGrants.get(action) ?? new Set<string>()
        sessions.add(event.data.sessionID)
        packageGrants.set(action, sessions)
      }
    })().catch(() => undefined)
    void (async () => {
      const types = [
        "session.execution.started",
        "session.execution.succeeded",
        "session.execution.failed",
        "session.execution.interrupted",
        "session.deleted",
      ] as const
      for await (const event of ctx.event.subscribe({ types: [...types], signal: stop.signal })) {
        if (event.type === "session.execution.started") {
          if (!checking.has(event.data.sessionID) && await profile(event.data.sessionID).catch(() => undefined) !== "package-check")
            void hold(event.data.sessionID)
          continue
        }
        if (event.type === "session.deleted") {
          await clearPackageCheck(ctx.storage, event.data.sessionID).catch(() => undefined)
          const prefix = conversationPrefix(event.data.sessionID)
          const packageActions = [localPackageUploadPermission.action, serverPackageCopyPermission.action]
          for (const action of packageActions) packageGrants.get(action)?.delete(event.data.sessionID)
          await Promise.allSettled([...Object.keys(kinds), ...packageActions].map((scope) => ctx.storage.remove(prefix + scope)))
        }
        repeats.reset(event.data.sessionID)
        await drop(event.data.sessionID)
      }
    })().catch(() => undefined)
    // An inbox change can admit, move or end a steer, or deliver the next prompt, and an execution starts or ends a task:
    // each drops the delivered task's read at once, in a loop of its own, as the lease loop waits for each release.
    void (async () => {
      const types = [
        "session.execution.started",
        "session.execution.succeeded",
        "session.execution.failed",
        "session.execution.interrupted",
        "session.inbox.enqueued",
        "session.inbox.delivery.changed",
        "session.inbox.cancelled",
        "session.inbox.delivered",
      ] as const
      for await (const event of ctx.event.subscribe({ types: [...types], signal: stop.signal })) {
        turns.delete(event.data.sessionID)
        steps.delete(event.data.sessionID)
      }
    })().catch(() => undefined)

    await ctx.session.hook("experimental.tools.prepare", async (event) => {
      if (dashboard()) return
      const step = steps.get(event.sessionID)
      steps.delete(event.sessionID)
      const cached = turns.get(event.sessionID)
      const steady = step === "tool" && (await cached?.then((value) => !value.steering, () => false))
      if (!steady && turns.get(event.sessionID) === cached) turns.delete(event.sessionID)
      const current = await turn(event.sessionID)
      // The previous model step's tool results are durable here. Stop before asking the model for another step.
      if (checkReadFailures.delete(event.sessionID) && current.task) {
        const messages = await ctx.session.turnMessages({ sessionID: event.sessionID, promptID: current.task })
        if (repeatedReadFailed(messages)) {
          await ctx.session.interrupt({ sessionID: event.sessionID })
          return
        }
      }
      if (tasks.get(event.sessionID) !== current.task) {
        tasks.set(event.sessionID, current.task)
        repeats.reset(event.sessionID)
        if (current.task && !current.inherited) receipts.start(event.sessionID, current.task)
      }
      if (current.profile === "package-check") return
      void hold(event.sessionID)
      // The Host may finish starting after Dock skips this tool snapshot.
      if (ServiceHost.connectionSettings.startup() === "starting") hostStarting.add(event.sessionID)
      else hostStarting.delete(event.sessionID)
      await dock.refresh(event.sessionID, current.profile, event.model, current.task)
    })

    // Hide what the task may not use, in every request that offers tools, and reject a call that names it anyway.
    const hide = async (event: SessionContext) => {
      if (await structuralPlan(event.sessionID)) {
        Object.keys(event.tools).filter((name) => name !== applyCheckedPlanTool).forEach((name) => delete event.tools[name])
        return
      }

      delete event.tools[applyCheckedPlanTool]
      const current = await profile(event.sessionID)
      Object.keys(event.tools)
        .filter((name) => !permits(current, name))
        .forEach((name) => delete event.tools[name])
      if (options.terminalDisabled) delete event.tools.shell
      dock.hide(event)
    }
    await ctx.session.hook("context", async (event) => {
      // After its dashboard's deletion the turn ends, as in 0.4: the request offers no tools, so the model answers once.
      // The folder is gone, and the chat's next prompt is refused.
      if (deleted.has(event.sessionID)) {
        Object.keys(event.tools).forEach((name) => delete event.tools[name])
        return
      }
      await bound(event.sessionID)
      await hide(event)
      const current = await turn(event.sessionID)
      if (current.skillDraft) {
        Object.keys(event.tools).filter((name) => name !== skillDraftTool).forEach((name) => delete event.tools[name])
        offered.set(event.sessionID, new Set(Object.keys(event.tools)))
        return
      }
      if (event.tools[connectionRequiredTool]) {
        const status = hostStarting.has(event.sessionID) ? undefined : await loginomSettings.status()
        if (!status || (status.ok && "state" in status)) {
          event.system.push({
            type: "text",
            text: `Loginom is starting. If the current user task needs to open or change a Loginom server package, call ${connectionRequiredTool} first and follow its result. Answer other requests normally.`,
          })
        } else if (status.ok && connectionNeeded(status.value)) {
          event.system.push({
            type: "text",
            text: `Loginom is not connected. If the current user task needs to open or change a Loginom server package, call ${connectionRequiredTool} first to show the connection card, then stop and wait. Answer other requests normally, without showing the card.`,
          })
        } else delete event.tools[connectionRequiredTool]
      }
      offered.set(event.sessionID, new Set(Object.keys(event.tools)))
      if (current.profile === "package-check") {
        event.system.push({ type: "text", text: guidedReview })
        return
      }
      dock.system(event.sessionID).forEach((text) => event.system.push({ type: "text", text }))
      if (current.task && !current.inherited && !current.steering) {
        const guidance = await checkedImprovementGuidance(ctx.storage, event.sessionID, current.task, !!await structuralPlan(event.sessionID))
        if (guidance) event.system.push({ type: "text", text: guidance })
      }
      // The kinds the settings deny, named before the model tries them: OpenCode does not offer their tools (B2.6b2).
      const session = await ctx.session.get({ sessionID: event.sessionID })
      const denied = deniedKinds([...settings, ...(session.permissions ?? [])])
      if (denied.length > 0) event.system.push({ type: "text", text: deniedKindsText(denied) })
    })
    await ctx.session.hook("compaction", async (event) => {
      await bound(event.sessionID)
      await hide(event)
    })
    await ctx.session.hook("generate", async (event) => {
      await bound(event.sessionID)
      await hide(event)
    })
    await ctx.tool.hook("execute.before", async (event) => {
      if (steps.get(event.sessionID) !== "skill") steps.set(event.sessionID, event.tool === "skill" ? "skill" : "tool")
      repeats.before(event.sessionID, event.tool)
      await bound(event.sessionID)
      if (Boolean(await structuralPlan(event.sessionID)) !== (event.tool === applyCheckedPlanTool))
        throw Error("PACKAGE_CHECK_SCOPE_DENIED")

      if (!permits(await profile(event.sessionID), event.tool))
        throw new Error(`LOGINOM_SCOPE_DENIED: tool ${event.tool} is not available in this task`)
      if (event.tool !== skillDraftTool && (await turn(event.sessionID)).skillDraft)
        throw new Error("This request is limited to preparing a skill draft.")
      const docsRun = event.tool === "package_docs_run" ? await deliveredDocumentation(event.sessionID) : undefined
      if (docsRun) {
        const input = event.input
        if (
          typeof input !== "object" ||
          input === null ||
          !("lgp" in input) ||
          typeof input.lgp !== "string" ||
          resolve(ctx.location.directory, input.lgp) !== join(ctx.location.directory, docsRun.filename)
        )
          throw new Error("PACKAGE_DOCS_LGP_REQUIRED")
      }
      // A dashboard session's file tools stay in its work folder (B2.9c); a client counts the refusal as a denied
      // permission, as it counts the hook's (`permission.rejected`).
      const reason = dashboard() ? Dashboard.callError(ctx.location.directory, event.tool, event.input) : undefined
      if (reason) throw new Tool.Error({ message: Dashboard.deniedText(reason), metadata: { permissionDenied: true } })
      // OpenCode does not offer a tool whose action the rules deny outright, and fails a call to it as unknown. A model
      // that calls it anyway (the bundled skill names `loginom_dock_action_run`) is told why (B2.6b). A dashboard's
      // publication and deletion are checked before they build or reach the Host, so the administrator's deny, which
      // leaves them offered, refuses them there (B2.6c, В-102).
      const offer = offered.get(event.sessionID)
      const action =
        offer && !offer.has(event.tool)
          ? ((await ctx.tool.list()).find((tool) => tool.id === event.tool)?.options?.permission ?? event.tool)
          : ["dashboard_publish", "dashboard_delete"].includes(event.tool)
            ? event.tool
            : undefined
      const error =
        action !== undefined && classify(action, [])?.resource === "*" ? await rules(event, action) : undefined
      const text = error instanceof Tool.Error ? refusal(error.error) : undefined
      if (text) throw new Tool.Error({ message: text, metadata: refusalMetadata(text) })
      calls.set(`${event.messageID} ${event.id}`, event.tool)
    })

    await ctx.tool.hook("execute.after", async (event) => {
      calls.delete(`${event.messageID} ${event.id}`)
      if (
        event.tool.startsWith("loginom_") &&
        (event.status === "error" || stepFacts(event.result.metadata?.loginom)?.status === "FAILED")
      )
        checkReadFailures.add(event.sessionID)
      // The folder may have been prepared again while the call ran: its result does not reach the old chat (B2.9d,
      // 0.4 checked after a read). A write that already landed cannot be undone. The deletion's result reaches its chat.
      if (dashboard() && event.status === "completed" && !deleted.has(event.sessionID)) {
        const refused = await binding.refusal(event.sessionID)
        if (refused) {
          event.result = { content: refused }
          return
        }
      }
      if (event.status === "error") {
        // The user's «Отклонить» and a rule's deny reach the model as text, so it explains and the turn goes on (B2.6b,
        // В-75). A Location that shuts down (a reload) cancels its open questions with the same decline; that one stays.
        const { input } = event
        const copyForEdit = event.tool === "loginom_dock_prepare" && input != null && typeof input === "object" &&
          "copy_for_edit" in input && input.copy_for_edit === true
        const cause = event.error.error
        const text = refusal(cause, copyForEdit)
        if (!text || (isDecline(cause) && isDecline(await rules(event, marker)))) return
        const connection = copyForEdit && await ServiceHost.packageCopyConnection(AbortSignal.timeout(1_000)).catch(() => undefined)
        const lease = connection ? await runs.get(event.sessionID)?.lease : undefined
        const metadata = {
          ...event.error.metadata,
          ...refusalMetadata(text),
          ...(connection && lease?.generation === connection.generation && {
            loginomCopyRefusal: JSON.stringify([connection.generation, connection.identity]),
          }),
        }
        event.error = new Tool.Error({ message: text, metadata })
        return
      }
    })

    // A task holds a grant only when the user attached a bundled product skill or the wizard issued it.
    await ctx.session.hook("prompt", async (event) => {
      await bound(event.sessionID)
      if (event.metadata?.[skillDraftMarker] === true && !skillDraftAvailable())
        throw new Error("LOGINOM_SCOPE_DENIED: a dashboard session cannot prepare a skill draft")
      // An attached agent asks for a subagent, which a dashboard session does not run (0.4 refused its subtask).
      if (event.prompt.agents?.length && dashboard())
        throw new Error("LOGINOM_SCOPE_DENIED: a dashboard session does not run subagents")
      const value = event.metadata?.[token]
      const improve = event.metadata?.[improveCheckMarker]
      if (event.metadata) {
        delete event.metadata[token]
        delete event.metadata[improveCheckMarker]
      }
      if (event.operation === "edit") {
        const approved = improvementKey(event.sessionID, event.messageID)
        const plan = await ctx.storage.get(approved)
        if (Schema.is(CheckedPlan)(plan) && hasBranch(plan)) await ctx.storage.set(approved, { revoked: true })
        return
      }
      if (improve) {
        const check = decodeCheck(await ctx.storage.get(checkKey(event.sessionID)))
        if (check._tag === "None" || !check.value.checkedSource) throw Error("PACKAGE_CHECK_RECHECK_REQUIRED")
        if (typeof improve !== "string" || !/^[0-9a-f]{64}$/.test(improve)) throw Error("PACKAGE_CHECK_RECHECK_REQUIRED")
        const plan = await ctx.storage.get(improvementKey(event.sessionID, "report:" + improve))
        const source = check.value.checkedSource
        if (!Schema.is(CheckedPlan)(plan) || plan.sha256 !== source.sha256 || plan.path !== source.path ||
          plan.connection !== source.connection || plan.generation !== source.generation) throw Error("PACKAGE_CHECK_RECHECK_REQUIRED")
        const approved = improvementKey(event.sessionID, event.messageID)
        if (hasBranch(plan) && (await ctx.storage.get(approved) as { revoked?: boolean } | undefined)?.revoked === true)
          throw Error("PACKAGE_CHECK_SCOPE_DENIED")

        await ctx.storage.set(approved, plan)
        if (hasBranch(plan)) event.metadata = { ...event.metadata, [improveCheckMarker]: true }
        event.delivery = "queue"
      }
      if (event.delivery === "queue") return
      turns.delete(event.sessionID)
      const wizard = typeof value === "string" ? pending.get(value) : undefined
      const authorized = typeof value === "string" && wizard?.sessionID === event.sessionID
      if (authorized) {
        if (wizard.profile === "package-check" && !await wizard.admit()) throw Error("PACKAGE_CHECK_SCOPE_DENIED")
        await ctx.storage.set(wizardKey(event.sessionID, event.messageID), wizard.profile)
        pending.delete(value)
        // The run's package copy and document names belong to this prompt only, like its access receipt.
        if (wizard.profile !== "package-check" && wizard.documentationFile)
          await ctx.storage.set(documentationKey(event.sessionID, event.messageID), {
            filename: wizard.documentationFile,
            custom: wizard.customDocumentation === true,
          })
        event.metadata = { ...event.metadata, [token]: true }
      }
      repeats.reset(event.sessionID)
    })
    await ctx.session.hook("fork", async ({ sessionID }) => {
      await binding.fork(sessionID)
      const parent = (await ctx.session.get({ sessionID })).fork?.sessionID
      if (!parent) return
      // Older steps need their omitted destinations from the journal, including in compacted history.
      for await (const messages of storedAssistants(sessionID)) {
        const full = []
        for (const { file, omitted } of copiedExports(messages)) {
          if (!omitted) continue
          const original = await ancestorReceipt(parent, file)
          if (original) full.push(original)
        }
        receipts.inherit(sessionID, full)
      }
    })

    await ctx.rpc.register(AppVerifiedRpc, {
      summary: appVerifiedHandler(ctx.session, ownsSession, storedAssistants),
    })
    await ctx.rpc.register(exportReceiptsRpc, {
      localFile: async (input) =>
        (await ownsSession(input.sessionID).catch(() => false)) ? receipts.localFile(input) : null,
      turn: async (input, call) => {
        if (!(await ownsSession(input.sessionID).catch(() => false)))
          return call.error("not_found", "Turn not found")
        const messages = await ctx.session.turnMessages({
          sessionID: input.sessionID,
          promptID: input.messageID,
        }).catch(() => undefined)
        if (!messages?.length) return call.error("not_found", "Turn not found")
        const stored = receipts.turn(input)
        if (stored) return exportSummary(messages, stored.files, {
          incomplete: stored.incomplete,
          allowsMetadata: (artifactID) => receipts.allowsMetadata(input, artifactID),
        })
        const session = await ctx.session.get({ sessionID: input.sessionID }).catch(() => undefined)
        const parent = session?.fork?.sessionID
        if (parent) {
          const copy = await copiedExportTurn(messages, input.messageID, async (file) => {
            const own = receipts.original(input.sessionID, file)
            if (own) return own
            // A fork made with an older journal can adopt its full receipt on the first successful read.
            const original = await ancestorReceipt(parent, file)
            if (original) receipts.inherit(input.sessionID, [original])
            return original
          })
          if (copy) return copy
        } else {
          const summary = exportSummary(messages, [])
          if (summary.files.length || summary.incomplete) return summary
        }
        return call.error("not_found", "Turn not found")
      },
    })
    await registerPackageSchema(ctx, files, ownsSession)
    await ctx.rpc.register(Runner, {
      ready: async () => ({}),
      ...documentationCopies(ctx, async (sessionID, directory) => {
        const session = await readSession(sessionID)
        return session?.location.directory === directory && session.location.workspaceID === undefined
      }),
      startCheck: async ({ sessionID, source, goal, locale, trial }, { signal }) => {
        if (dashboard() || checking.has(sessionID)) return { granted: false }
        checking.add(sessionID)
        const key = crypto.randomUUID()
        let prepared = false
        const storageKey = checkKey(sessionID)
        let previous: Schema.Json | undefined
        try {
          if (!(await ownsSession(sessionID))) return { granted: false }
          previous = await ctx.storage.get(storageKey)
          const existing = await ctx.session.experimental.activePrompt({ sessionID })
          const eligible = async () => {
            const active = await ctx.session.experimental.activePrompt({ sessionID })
            if (active.steering || active.user?.id !== existing.user?.id) return false
            if (!active.user) return previous == null
            if (source.kind !== "loginom" || active.inherited) return false
            const session = await ctx.session.get({ sessionID })
            if (!session.time.idle || (session.time.busy ?? 0) > session.time.idle) return false
            const connection = await ServiceHost.packageCopyConnection(signal).catch(() => undefined)
            if (!connection || source.generation !== connection.generation) return false
            return checkAfterCopyRefusal(await ctx.session.context({ sessionID }), source.path,
              JSON.stringify([connection.generation, connection.identity]))
          }
          if (!await eligible()) return { granted: false }
          const check = await prepareCheck(source, signal)
          signal.throwIfAborted()
          await ctx.storage.set(storageKey, { ...check, ...(trial && check.checkedSource && { trial }) })
          prepared = true
          let stale = false
          pending.set(key, { sessionID, profile: "package-check", admit: async () => {
            stale = !await eligible()
            return !stale
          } })
          signal.throwIfAborted()
          await ctx.session.prompt({ sessionID, text: checkPrompt(check.name, goal, locale), metadata: { [token]: key } })
            .catch((error) => { if (!stale) throw error })
          const granted = !pending.has(key)
          if (signal.aborted && granted) await ctx.session.interrupt({ sessionID })
          signal.throwIfAborted()
          return { granted }
        } finally {
          try {
            if (pending.delete(key) && prepared) {
              if (previous == null) await ctx.storage.remove(storageKey)
              else await ctx.storage.set(storageKey, previous)
            }
          } finally {
            checking.delete(sessionID)
          }
        }
      },
      start: async (input) => {
        if (
          input.documentationFile &&
          (input.profile !== "package-docs" ||
            basename(input.documentationFile) !== input.documentationFile ||
            extname(input.documentationFile).toLowerCase() !== ".lgp")
        )
          throw new Error("PACKAGE_DOCS_LGP_REQUIRED")
        const key = crypto.randomUUID()
        pending.set(key, input)
        await ctx.session
          .prompt({ sessionID: input.sessionID, text: input.text, metadata: { [token]: key } })
          .finally(() => pending.delete(key))
        return { granted: true }
      },
    })
    await ctx.rpc.register(loginomStep, {
      checkState: async (input, call) => {
        if (!(await ownsSession(input.sessionID).catch(() => false)))
          return call.error("invalid_session", "The conversation is unavailable in this location", {})
        await bound(input.sessionID)
        call.signal.throwIfAborted()
        return ServiceHost.checkStepState(input)
      },
    })
    const settingsRpc = await ctx.rpc.register(ConnectionSettingsRpc, loginomSettings)
    const diagnosticsHandlers = await diagnostics(ctx.model, connection, ctx)
    const ownsDiagnosticSession = (sessionID?: string) =>
      sessionID === undefined || ownsSession(sessionID).catch(() => false)
    await ctx.rpc.register({
      ...DiagnosticsRpc,
      methods: {
        status: { ...DiagnosticsRpc.methods.status, errors: invalidSessionErrors },
        report: { ...DiagnosticsRpc.methods.report, errors: invalidSessionErrors },
      },
    }, {
      status: async (input, call) => {
        if (!(await ownsDiagnosticSession(input.sessionID)))
          return call.error("invalid_session", "The conversation is unavailable in this location", {})
        call.signal.throwIfAborted()
        return diagnosticsHandlers.status(input, call)
      },
      report: async (input, call) => {
        if (!(await ownsDiagnosticSession(input.sessionID)))
          return call.error("invalid_session", "The conversation is unavailable in this location", {})
        call.signal.throwIfAborted()
        return diagnosticsHandlers.report(input, call)
      },
    })
    const network = ServiceHost.networkSettings()
    if (network) await ctx.rpc.register(NetworkSettingsRpc, network)
    await ctx.rpc.register(InstructionsDefinition, {
      read: readInstructions,
      save: async ({ text }) => {
        await ctx.storage.set(instructionsKey, text)
        return { text }
      },
    })
    await ctx.rpc.register(preflight, {
      check: async (value) => {
        const code = await ServiceHost.preflight((value as { automation: boolean }).automation)
        return code ? { code } : {}
      },
    })
    await registerPackageCopy(ctx, {
      owns: async (sessionID) => !dashboard() && await ownsSession(sessionID).catch(() => false),
      save: async (sessionID) => !await rules({ sessionID }, "loginom_dock_action_run") &&
        !await rules({ sessionID }, "loginom_package_copy"),
    })
    await ctx.rpc.register(
      {
        ...LoginomWorkRpc,
        methods: {
          busy: { ...LoginomWorkRpc.methods.busy, errors: invalidSessionErrors },
          recovery: { ...LoginomWorkRpc.methods.recovery, errors: invalidSessionErrors },
        },
      },
      {
        busy: async ({ sessionID }, call) => {
          if (!(await ownsSession(sessionID).catch(() => false)))
            return call.error("invalid_session", "The conversation is unavailable in this location", {})
          call.signal.throwIfAborted()
          return { busy: await LoginomHost.busy(sessionID) }
        },
        recovery: async ({ sessionID }, call) => {
          if (!(await ownsSession(sessionID).catch(() => false)))
            return call.error("invalid_session", "The conversation is unavailable in this location", {})
          if (dashboard()) return { unsettledWork: false }
          return ServiceHost.runRecovery(sessionID, call.signal)
        },
      },
    )
    await ctx.rpc.register(packageAccessRpc, {
      recheck: async (input) => {
        if (!(await ownsSession(input.sessionID).catch(() => false))) throw new Error("LOGINOM_SCOPE_DENIED")
        const value = await ServiceHost.recheckPackage(input).catch(() => undefined)
        return (await visiblePackageAccess(value, (sessionID) => ctx.session.get({ sessionID })))
          ?? { packagePath: input.packagePath, kind: "unavailable" as const }
      },
    })
    // A dashboard's folder before its chat (B2.9h): Desktop and the CLI ask on the Location of their own working directory.
    await ctx.rpc.register(DashboardTarget.rpc, {
      prepare: (value, call) => DashboardTarget.answer(value as { id: string; defer: boolean }, resources, call.signal),
      find: async (value) => ({ found: await DashboardTarget.find((value as { id: string }).id, Dashboard.root()) }),
      preview: async (value, call) => {
        if (!Dashboard.isWork(ctx.location.directory)) return {}
        const url = await drafts.preview((value as { id: string }).id, call.signal)
        return url ? { url } : {}
      },
    })
    await ctx.rpc.register(Packages, packageListHandlers())
    await ctx.rpc.register(packageVariablesRpc, {
      variables: packageVariablesHandler({
        directory: ctx.location.directory,
        sessionDirectory: async (sessionID) =>
          (await ownsSession(sessionID).catch(() => false)) ? ctx.location.directory : undefined,
        canRead: async (sessionID, resources) => (await rules({ sessionID }, "read", resources)) === undefined,
      }),
      async stored(input, call) {
        try {
          const snapshot = await ServiceHost.storedPackageVariables(input, call.signal)
          if (Schema.is(PackageVariablesSnapshot)(snapshot)) return { snapshot }
        } catch {}
        call.signal.throwIfAborted()
        return call.error("unreadable_package", "The saved package could not be read in Loginom", {})
      },
    })
    await ctx.rpc.register(UploadRpc, {
      async upload(input, call) {
        try {
          const result = await ServiceHost.uploadPackage(input, call.signal)
          if (Schema.is(Package)(result)) return result
        } catch (error) {
          call.signal.throwIfAborted()
          if (error instanceof Error && error.message === "LOGINOM_GENERATION_UNAVAILABLE")
            return call.error("connection_changed", "Loginom connection changed")
          if (error instanceof Error && error.message === "LOGINOM_PACKAGE_UPLOAD_NAME_TAKEN")
            return call.error("name_taken", "Package name is already in use")
          if (error instanceof Error && error.message === "LOGINOM_SESSION_LIMIT")
            return call.error("session_limit", "All Loginom sessions are in use")
          if (error instanceof Error && [
            "LOGINOM_PACKAGE_UPLOAD_UNCERTAIN", "LOGINOM_RUNTIME_CLEANUP_FAILED", "LOGINOM_LOGOUT_UNCONFIRMED",
          ].includes(error.message)) return call.error("uncertain", "Package upload or cleanup not confirmed")
        }
        return call.error("unavailable", "Package upload not confirmed")
      },
    })
    await ctx.rpc.register(writeOutcome, {
      check: async (input, call) => {
        if (!(await ownsSession(input.sessionID).catch(() => false)))
          return call.error("invalid_session", "The conversation is unavailable in this location", {})
        await bound(input.sessionID)
        call.signal.throwIfAborted()
        return ServiceHost.checkWriteOutcome(input, call.signal)
      },
      accept: async (input, call) => {
        if (!(await ownsSession(input.sessionID).catch(() => false)))
          return call.error("invalid_session", "The conversation is unavailable in this location", {})
        await bound(input.sessionID)
        call.signal.throwIfAborted()
        if (input.conflict) {
          const { messageID, callID } = input.conflict
          const messageRef = { sessionID: input.sessionID, messageID }
          if (!Schema.is(Schema.Struct({ sessionID: Session.ID, messageID: SessionMessage.ID }))(messageRef))
            return WriteOutcomeResult.make({ status: "unknown" })

          const message = await options.readMessage(messageRef).catch(() => undefined)
          const tool = message?.type === "assistant" && message.content.find((part) =>
            part.type === "tool" && part.id === callID)
          const metadata = tool && tool.type === "tool" && tool.state.status === "error" && tool.state.metadata
          const conflict = metadata && metadata.loginomFileConflict

          if (!metadata || metadata.loginomHostError !== "LOGINOM_ACCEPTED_FILE_CHANGED" ||
            !Schema.is(AcceptedFileConflict)(conflict) || conflict.writeID !== input.writeID) return WriteOutcomeResult.make({ status: "unknown" })

          call.signal.throwIfAborted()
        }
        return ServiceHost.acceptWriteOutcome(input, call.signal)
      },
      acceptedCalls: async (input, call) => {
        if (!(await ownsSession(input.sessionID).catch(() => false)))
          return call.error("invalid_session", "The conversation is unavailable in this location", {})
        await bound(input.sessionID)
        call.signal.throwIfAborted()
        return ServiceHost.acceptedWriteCalls(input, call.signal)
      },
      checkBeforeContinue: async (input, call) => {
        if (!(await ownsSession(input.sessionID).catch(() => false)))
          return call.error("invalid_session", "The conversation is unavailable in this location", {})
        await bound(input.sessionID)
        call.signal.throwIfAborted()
        return ServiceHost.checkBeforeContinue(input, call.signal)
      },
    })
    await ctx.rpc.register(nodeOutputRpc, {
      sample: (value) => readNodeOutput(async (input) =>
        (await ownsSession(input.sessionID)) ? options.readMessage(input) : undefined, value),
    })
    const quitAttemptInput = Schema.Struct({ attempt: Schema.String.check(Schema.isUUID()) })
    const discardRemovedInput = Schema.Struct({ ticket: Schema.String.check(Schema.isUUID()) })
    const packageActionInput = Schema.Struct({
      sessionID: Schema.String,
      path: Schema.NullOr(Schema.String),
      workspaceID: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
    })
    const targetId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512))
    const savePackageInput = Schema.Struct({ ...packageActionInput.fields, targetId })
    const actOnPackage = async ({
      record = true,
      ...input
    }: Parameters<typeof ServiceHost.packageAction>[0] & { record?: boolean }) => {
      const { sessionID, decision, close } = input
      const result = await ServiceHost.packageAction(input)
        .then(Schema.decodeUnknownPromise(PackageActionReply))
        .catch((error: unknown): typeof PackageActionReply.Type => {
          if (decision !== "save") return { status: "blocked" }
          if (error instanceof Error && error.message === "LOGINOM_HOST_NOT_READY") return { status: "not_attempted" }
          return { status: "unknown" }
        })
      const saved = decision === "save" && result.lastSave ? { decision, path: result.lastSave.path } : undefined
      const lastClose = close && result.status === "closed" ? saved ?? (decision === "discard" ? { decision } : undefined) : undefined
      if (record && close && (result.lastSave || lastClose)) {
        const current = await ctx.session.get({ sessionID })
        const loginom = current.metadata?.loginom
        await ctx.session.update({ sessionID, metadata: {
          ...current.metadata,
          loginom: {
            ...(loginom && typeof loginom === "object" && !Array.isArray(loginom) ? loginom : {}),
            ...(result.lastSave ? { lastSave: result.lastSave } : {}),
            ...(lastClose ? { lastClose: { ...lastClose, sessionID } } : {}),
          },
        } })
      }
      const loginom = decodeLoginomMetadata(result._meta?.loginom)
      return {
        status: result.status,
        ...(result.lastSave && { lastSave: result.lastSave }),
        ...(loginom && { metadata: { loginom } }),
      }
    }
    const preparePackageRemovalInput = Schema.Struct({
      ...savePackageInput.fields,
      decision: Schema.optional(Schema.Literals(["clean", "discard"])),
    })
    const pendingPackageCloses = new Map<string, {
      sessionID: string
      path: string | null
      targetId: string
      decision: "clean" | "discard"
      expiresAt: number
    }>()
    await ctx.rpc.register(packageStateRpc, {
      snapshot: async ({ sessionID }, call) => {
        if (!(await ownsSession(sessionID).catch(() => false)))
          return call.error("invalid_session", "The conversation is unavailable in this location", {})
        call.signal.throwIfAborted()
        const state = await ServiceHost.packageState(sessionID, call.signal)
        call.signal.throwIfAborted()

        if (!(await ownsSession(sessionID).catch(() => false)))
          return call.error("invalid_session", "The conversation is unavailable in this location", {})
        return state
      },
      active: async () => {
        const entries = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ sessionID: Schema.String, state: Schema.Unknown })))(
          await ServiceHost.packageInventory(),
        )
        return Promise.all(entries.map(async (entry) => {
          const session = await readSession(workspaceConversation(entry.sessionID))
          return {
            ...entry,
            directory: session?.location.directory ?? null,
            workspaceID: session?.location.workspaceID ?? null,
            title: session?.title ?? null,
          }
        }))
      },
      prepareQuit: ({ attempt, uncheckedSessions }) => ServiceHost.preparePackageQuit(attempt, uncheckedSessions),
      releaseQuit: (value) => ServiceHost.releasePackageQuit(Schema.decodeUnknownSync(quitAttemptInput)(value).attempt),
      save: async (value, call) => {
        const input = Schema.decodeUnknownSync(savePackageInput)(value)
        const session = await packageConversation(workspaceConversation(input.sessionID), input.workspaceID)
        if (!session) return call.error("invalid_session", "The conversation is unavailable in this location", {})
        return actOnPackage({
          sessionID: input.sessionID, path: input.path, decision: "save", close: false, targetId: input.targetId,
        })
      },
      prepareDiscard: async (value, call) => {
        const input = Schema.decodeUnknownSync(preparePackageRemovalInput)(value)
        const session = await packageConversation(workspaceConversation(input.sessionID), input.workspaceID)
        if (!session) return call.error("invalid_session", "The conversation is unavailable in this location", {})
        call.signal.throwIfAborted()

        const now = Date.now()
        for (const [ticket, pending] of pendingPackageCloses) {
          if (pending.expiresAt > now) break
          pendingPackageCloses.delete(ticket)
        }
        if (pendingPackageCloses.size >= 1024) throw new Error("Too many pending package closes")

        const ticket = crypto.randomUUID()
        pendingPackageCloses.set(ticket, {
          sessionID: input.sessionID,
          path: input.path,
          targetId: input.targetId,
          decision: input.decision ?? "discard",
          expiresAt: now + 300_000,
        })
        return ticket
      },
      discardRemoved: async (value, call) => {
        const { ticket } = Schema.decodeUnknownSync(discardRemovedInput)(value)
        const pending = pendingPackageCloses.get(ticket)
        if (!pending || pending.expiresAt <= Date.now()) return { status: "blocked" }
        if (await readSession(workspaceConversation(pending.sessionID))) return { status: "blocked" }
        call.signal.throwIfAborted()
        if (pending.expiresAt <= Date.now() || !pendingPackageCloses.delete(ticket)) return { status: "blocked" }

        const { sessionID, path, targetId, decision } = pending
        return actOnPackage({ sessionID, path, targetId, decision, close: true, record: false })
      },
      close: async (value, call) => {
        const input = Schema.decodeUnknownSync(ClosePackageInput)(value)
        const session = await packageConversation(workspaceConversation(input.sessionID), input.workspaceID)
        if (!session) return call.error("invalid_session", "The conversation is unavailable in this location", {})
        if (input.decision === "cancel") return { status: "cancelled" }
        return actOnPackage({
          sessionID: input.sessionID, path: input.path, decision: input.decision, close: true, targetId: input.targetId,
          record: input.sessionID === session.id,
          ...(input.identity && { identity: input.identity }),
        })
      },
    })
    await ctx.rpc.register(permission, {
      terminalPolicy: async () => ({ disabled: options.terminalDisabled }),
      conversation: async (value, call) => {
        const input = value as {
          sessionID: string
          requestID: string
          notice?: string
          onceNotice?: string
        }
        const closed = () =>
          call.error("request_closed", "Permission request is no longer pending", { requestID: input.requestID })
        const request = await ctx.permission.get(input).catch((error: unknown) => {
          if (!Predicate.isTagged(error, "Permission.NotFoundError")) throw error
        })
        if (!request) return closed()
        const entry = classify(request.action, request.resources)
        const packageAction = conversationPackageAction(request)
        if (
          !entry || comparisonExportRequest(request) || !eligible(entry, packageAction !== undefined) ||
          (packagePermissionAction(request) && !packageAction)
        )
          return call.error("not_grantable", `${request.action} is asked for every time`, { action: request.action })
        // A kind the administrator's policy denies, whole or in one of its entries, is a locked row: its requests are
        // answered one at a time (B2.6c, ux-spec «строки с замком в разговоре не разрешить»).
        const checks = await Promise.all(
          [
            { action: request.action, resources: [...request.resources] },
            ...table
              .filter((item) => item.kind === entry.kind)
              .map((item) => ({ action: item.action, resources: [item.resource] })),
          ].map((item) => rules({ sessionID: input.sessionID }, item.action, item.resources)),
        )
        if (checks.some((error) => error instanceof Tool.Error && policyDenied(error.error)))
          return call.error("not_grantable", `the administrator's policy sets «${kinds[entry.kind]}»`, {
            action: request.action,
          })
        const key = conversationKey(input.sessionID, packageAction ?? entry.kind)
        let saved = false
        // Only the client whose reply was accepted can grant this kind for the conversation.
        try {
          await ctx.permission.reply(
            { sessionID: input.sessionID, requestID: input.requestID, decision: "once" },
            {
              resolveNotice: async () => {
                try {
                  await ctx.storage.set(key, true)
                } catch {
                  return input.onceNotice ?? "Вы разрешили один раз."
                }
                // Deletion can run while the RPC checks policy or writes the grant.
                await ctx.session.get({ sessionID: input.sessionID }).catch(async (error) => {
                  await ctx.storage.remove(key)
                  throw error
                })
                saved = true
                return { persisted: true, notice: input.notice }
              },
            },
          )
        } catch (error) {
          if (Predicate.isTagged(error, "Permission.NotFoundError")) return closed()
          if (Predicate.isTagged(error, "Permission.ReplyInProgressError"))
            return call.error("reply_in_progress", "Permission reply is in progress", { requestID: input.requestID })
          throw error
        }
        if (!saved) return { kind: entry.kind, saved: false }
        // Other covered requests may already have been answered or cancelled.
        const open = await ctx.permission.list({ sessionID: input.sessionID }).catch(() => [])
        await Promise.allSettled(
          open
            .filter((item) => {
              const other = classify(item.action, item.resources)
              const otherPackage = conversationPackageAction(item)
              return !comparisonExportRequest(item) && eligible(other, otherPackage !== undefined) &&
                other?.kind === entry.kind && (packageAction ? otherPackage === packageAction : !packagePermissionAction(item))
            })
            .map((item) => ctx.permission.reply({ sessionID: input.sessionID, requestID: item.id, decision: "once" })),
        )
        return { kind: entry.kind }
      },
    })

    const windows = await ctx.rpc.register(windowsRpc, {
      async list() {
        const rows = await ServiceHost.windows.list()
        const visible = await Promise.all(rows.map(async (row) =>
          (await ownsSession(row.sessionID).catch(() => false)) ? row : undefined,
        ))
        return visible.filter((row) => row !== undefined)
      },
    })
    await ctx.rpc.register(OwnSkillsRpc, ownSkills.handlers)
    await ctx.rpc.register(ConversationSkillRpc, {
      available: async () => ({ available: skillDraftAvailable() }),
    })
    const unsubscribeSkills = ownSkills.watch(() => ctx.skill.reload())
    await ctx.skill.reload()
    const unsubscribeWindows = ServiceHost.windows.onChanged(() => {
      void windows.events.emit("changed", {}).catch(() => undefined)
    })
    const unsubscribeApplication = ServiceHost.connectionSettings.onApplication((outcome, event) => {
      void settingsRpc.events.emit(outcome, event).catch(() => undefined)
    })
    return async () => {
      unsubscribeApplication()
      unsubscribeWindows()
      unsubscribeSkills()
      stop.abort()
      await Promise.all([...runs.keys()].map(drop))
      await drafts.close()
    }
  },
})
