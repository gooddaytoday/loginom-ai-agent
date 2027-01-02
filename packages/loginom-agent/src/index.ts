import { conversationPackageAction, localPackageUploadPermission, packagePermissionAction, serverPackageCopyPermission } from "@loginom-ai-agent/product/permissions"
// Loginom AI Agent product plugin. Core runs it as a built-in server plugin: last in `post`, with a guarded and
// reserved ID (seam U1, `packages/core/src/plugin/product.ts`). The Host itself belongs to the server process
// (`./host`); this plugin leases it for its sessions (B2.3) and offers its Dock catalog (B2.5d).
import { randomUUID } from "node:crypto"
import { copyFile, mkdir, rm } from "node:fs/promises"
import { basename, join } from "node:path"
import { LoginomHost } from "@loginom-ai-agent/loginom-host/adapter"
import { DiagnosticsRpc } from "@loginom-ai-agent/loginom-host/diagnostics-rpc"
import { PermissionConversation } from "@loginom-ai-agent/loginom-host/permission-rpc"
import { hostError } from "@loginom-ai-agent/loginom-host/errors"
import { Definition as NetworkSettingsRpc } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { PackagePath } from "@loginom-ai-agent/loginom-host/package-access"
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
import { AcceptedFileConflict, ResumeWriteCheck, ResumeWriteResult, WriteAcceptances, WriteOutcomeAccept, WriteOutcomeClear, WriteOutcomeInput, WriteOutcomeResult, StepCheckRequest, StepCheckResult } from "@loginom-ai-agent/loginom-host/step-state"
import { Plugin } from "@opencode/plugin"
import type { SessionActivePrompt, SessionContext } from "@opencode/plugin/promise/session"
import type { Permission } from "@opencode/schema/permission"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"
import { Global } from "@opencode/util/global"
import { isRecord } from "@opencode/util/record"
import { Predicate, Schema } from "effect"
import { activatedSkill, next, permits, type Profile } from "./access"
import { appVerifiedHandler } from "./app-verified"
import { AppVerifiedRpc } from "./app-verified-contract"
import { BrowserRecovery } from "./browser-recovery"
import { connectionSettings } from "./connection-settings"
import { ConversationSkillRpc, skillDraftMarker, skillDraftSchema, skillDraftTool } from "./conversation-skill"
import { Dashboard } from "./dashboard"
import { DashboardTarget } from "./dashboard-target"
import { Definition as Packages } from "./package-list-contract"
import { findPackages, packageListHandlers } from "./package-list"
import { dashboardPage } from "./dashboard-page-tool"
import { dashboardPageTool } from "./dashboard-page-contract"
import { dashboardSources } from "./dashboard-sources"
import { dashboardTools } from "./dashboard-tools"
import { dataCommandMetadata, dataCommandText, readsDataFile } from "./data-commands"
import { dataFacts } from "./data-facts"
import { changedTotals, type DecisionsRecord, DecisionsReport, decisionsMarker, decisionsReportTool, validateDecisions } from "./decisions-contract"
import { diagnostics } from "./diagnostics"
import { dockHostFailure, dockTools } from "./dock"
import { agentSaves } from "./draft-autosave"
import { copiedExports, copiedExportTurn, exportReceiptsRpc, exportSummary, profileExportReceipts, userDownloadsFolder } from "./export-receipts"
import { fileTools } from "./file-profile"
import { blockChains, blockRefusal } from "./block-steps"
import { finalNodes } from "./final-nodes"
import { summarizeFile } from "./file-summary"
import { fileSummaryRpc } from "./file-summary-contract"
import { projectDocuments } from "./project-documents"
import { projectDocumentsRpc } from "./project-documents-contract"
import { ServiceHost } from "./host"
import { setPanelLocale, windowPanels } from "./window-panel"
import { windowsRpc } from "./windows-rpc"
import { localFiles } from "./local-file"
import { nodeOutputRpc, readNodeOutput, type ReadNodeOutputMessage } from "./node-output"
import { ClosePackageInput, PackageActionReply, packageStateRpc } from "./package-state-contract"
import { decodeLoginomMetadata } from "./loginom-metadata"
import { packageAccessRpc, visiblePackageAccess } from "./package-access"
import { registerPackageCopy } from "./package-copy"
import {
  changedFindings,
  fixNumbersSource,
  type PackageFixRecord,
  PackageFixReport,
  type PackageReviewPlan,
  PackageReviewReport,
  packageFixMarker,
  packageFixReportTool,
  packageFindTool,
  packageInspectTool,
  packageReviewMarker,
  packageReviewPlanMarker,
  packageReviewReportTool,
  readPackageReviewPlan,
  reviewedNodes,
  validateFixReport,
  inspectedDefaults,
  validateReviewFindings,
  withoutWrongDetails,
  wrongFindings,
} from "./package-review-contract"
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
import {
  planDone,
  planKey,
  plannedReview,
  planner,
  planningCall,
  planningRefusal,
  planningRefusalMetadata,
  planningReminders,
  planReturned,
  planToKeep,
} from "./planning"
import { repeatGuard } from "./repeat-guard"
import { apply, bundled, hub } from "./skills"
import { OwnSkillsRpc } from "./own-skills-contract"
import { ownSkillsProfile, type OwnSkillEditor } from "./own-skills"

export { ownSkillsProfile }
import { attemptsIn, stepFacts, stepShown } from "./step-attempts"
import {
  blocksLeftSource, blocksOwed, blocksReminder, blocksSource,
  calledOffReminder, calledOffSource, calledOffSteps, decisionsBefore, decisionsFactsMarker, decisionsNote, decisionsNoteOwed, decisionsStand, detailsSettled, stepsBeforeDecisions,
  decisionsOwed, decisionsReminder, decisionsSource, fixReportOwed, fixReportReminder, fixReportSource, repeatedReadReminder,
  fixNotBegun, fixNote, fixNumbersOld, fixNumbersReminder, fixStartReminder, fixStartSource, numbersDenied, numbersRead, numbersRecord, numbersUntold, openReport, resultsRead, reviewReportOwed, reviewReportReminder, reviewReportSource,
  unfinishedReminder, unfinishedSource, unfinishedSteps,
} from "./unfinished"
import { LoginomWorkRpc } from "./work-contract"

export { Dashboard }
export { checkNodeDraftDelivery } from "./node-draft-delivery"
export { removeExportReceipts } from "./export-receipts"
export { registerWindowRpc } from "./browser-window"
export { registerPackageReferencesRpc } from "./package-references"
export { modelServerHandlers } from "./model-server"
export { modelServerFetch } from "./model-server-network"
export { isModelServerID, modelServerIDFamily } from "@loginom-ai-agent/loginom-host/model-server-id"
export { Definition as NetworkConnectionsRpc } from "@loginom-ai-agent/loginom-host/network-connections-rpc"
export { networkConnections } from "./network-connections"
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
    // The user's manual clear of an unknown write. No agent tool reaches it.
    clear: {
      input: Schema.toStandardSchemaV1(WriteOutcomeClear),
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
// Permission request metadata key of the product's own check of the rules (B2.6b).
const marker = "loginom.permission.probe"
// The same for a save nobody asked for: what would ask the person is not done.
const unasked = "loginom.permission.unasked"

// The product's one `loginom.permission` registration: the terminal policy of a closed network and «Разрешать в этом
// разговоре» (B2.6a), whose contract the permission dock shares.
const permission = {
  ...TerminalPolicyRpc,
  methods: { ...TerminalPolicyRpc.methods, ...PermissionConversation.methods },
} as const

export const pluginID = "loginom.product"

export function requiresSessionRpcLocation(rpcID: string, method: string) {
  return rpcID === exportReceiptsRpc.id && (method === "localFile" || method === "download")
}

export function usesSessionRpcLocation(rpcID: string, method: string) {
  return (
    (rpcID === packageStateRpc.id && method === "snapshot") ||
    (rpcID === packageAccessRpc.id && method === "recheck") ||
    (rpcID === loginomStep.id && method === "checkState") ||
    (rpcID === writeOutcome.id && (method === "check" || method === "accept" || method === "clear" || method === "acceptedCalls" ||
      method === "checkBeforeContinue")) ||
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
    /** «Закрытый контур» (В-66): no terminal and no public stand. It can close while the server runs. */
    networkClosed: () => boolean
    readMessage: ReadNodeOutputMessage
    bindOwnSkills: ReturnType<typeof ownSkillsProfile>
    registerSkills: (apply: (editor: OwnSkillEditor) => void) => Promise<void>
    /** What the policy denies this skill with: its own rule or the general `skill.use *`. */
    skillPolicy: (id: string) => "name" | "all" | undefined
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
    const pending = new Map<string, typeof Runner.methods.start.input.Type>()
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
    const catalog = await bundled(resources)
    // «Свои навыки: выключены» (В-76) is the general rule: the bundled skills stay. A rule by name counts for any skill.
    const skillAllowed = (id: string) => {
      const denied = options.skillPolicy(id)
      return denied === undefined || (denied === "all" && catalog.some((entry) => entry.id === id))
    }
    const ownSkills = await options.bindOwnSkills(ctx, skillAllowed)
    await options.registerSkills((editor) => {
      ownSkills.apply(editor)
      apply(editor, catalog.filter((entry) => skillAllowed(entry.id)), hub)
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
      // What the review card sent to fix, in the turn it started.
      fixPlan: PackageReviewPlan | undefined
      // What the model is told of that fix from its first request on.
      fixNote: string | undefined
      scheduled: boolean
      // The dashboard skill is attached or loaded: it grants no Loginom access of its own.
      dashboardSkill: boolean
    }
    const turns = new Map<string, Promise<DeliveredTurn>>()
    /** Every answer of the conversation, past any compaction. */
    const storedMessages = async (sessionID: string) =>
      (await Array.fromAsync(storedAssistants(Session.ID.make(sessionID)))).flat()
    const turn = (sessionID: string) => {
      const cached = turns.get(sessionID)
      if (cached) return cached
      const read = ctx.session.experimental.activePrompt({ sessionID }).then(async (active): Promise<DeliveredTurn> => {
        const fixPlan = active.inherited || active.user?.skills?.length
          ? undefined
          : readPackageReviewPlan(active.user?.metadata?.[packageReviewPlanMarker])
        return {
          task: active.user?.id ?? "",
          profile: await deliveredProfile(sessionID, active),
          steering: active.steering,
          skillDraft: !active.inherited && active.user?.metadata?.[skillDraftMarker] === true,
          fixPlan,
          fixNote: fixPlan && fixNote(fixPlan, await storedMessages(sessionID)),
          inherited: active.inherited,
          scheduled: active.user?.metadata?.schedule !== undefined,
          dashboardSkill:
            active.user?.skills?.some((skill) => skill.id === "loginom-dashboard") === true ||
            active.tools.some((call) => call.name === "skill" && call.input.id === "loginom-dashboard"),
        }
      })
      turns.set(sessionID, read)
      // A failed read is not kept, so the next check reads again.
      read.catch(() => turns.get(sessionID) === read && turns.delete(sessionID))
      return read
    }
    const task = async (sessionID: string) => (await turn(sessionID)).task
    // Whether the session plans (`./planning`): its agent does, or the one of a session that started it. The parent is
    // fixed, its agent is not: a person may switch it while its subagent runs.
    const parents = new Map<string, string | undefined>()
    const planning = async (sessionID: string, agent?: string): Promise<boolean> => {
      if (agent === planner) return true
      if (!parents.has(sessionID)) parents.set(sessionID, (await ctx.session.get({ sessionID })).parentID)
      const parentID = parents.get(sessionID)
      if (!parentID) return false
      return planning(parentID, (await ctx.session.get({ sessionID: parentID })).agent ?? "")
    }
    // What each session's current step has called since its boundary: a tool continues the turn, a skill call also changes
    // the task's profile.
    const steps = new Map<string, "tool" | "skill">()
    // The terminal commands that came back to the model once (`./data-commands`), for the whole conversation: the person
    // may ask for one of them in the next message.
    const turnedBack = new Map<string, Set<string>>()
    const checkReadFailures = new Set<string>()
    // What the model is told about a read that failed twice in this turn, until that read succeeds.
    const failedReads = new Map<string, string>()
    // The task each session's Dock and repeat guard last prepared a step for.
    const tasks = new Map<string, string>()
    const attached = (current: Profile, id: unknown) => {
      const skill = catalog.find((entry) => entry.id === id)
      if (!skill) return current
      if (skillAllowed(skill.id)) return next(current, skill.id)
      // A policy change must not turn an already delivered review into a task with ordinary write tools.
      if (skill.id === "package-review") throw new Error("LOGINOM_SCOPE_DENIED: package-review is disabled by skill policy")
      return current
    }
    const deliveredProfile = async (sessionID: string, active: SessionActivePrompt): Promise<Profile> => {
      const user = active.user
      if (!user || active.inherited) return "default"
      const wizard = user.metadata?.[token] === true ? await ctx.storage.get(wizardKey(sessionID, user.id)) : undefined
      // A queued or interrupted wizard can survive an upgrade. Its original scope must never fall back to a chat.
      if (
        wizard === "package-docs" || wizard === "package-check" ||
        (await ctx.storage.get(`package-improve:${sessionID}:${user.id}`)) !== undefined
      ) throw new Error("LOGINOM_WIZARD_RETIRED: Start a new Loginom request.")
      let current = next("default", wizard === "loginom-automation" ? wizard : undefined)
      // An explicitly attached review keeps the entire task read-only, regardless of attachment order. One that the agent
      // loads itself gives way to the next skill, as it does from one prompt to the next, until it has read a package:
      // what stands in a package must not lead to the tools that change it.
      if (user.skills?.some((skill) => skill.id === "package-review")) current = attached(current, "package-review")
      else {
        for (const skill of user.skills ?? []) current = attached(current, skill.id)
        let inspected = false
        for (const call of active.tools) {
          if (call.name === packageInspectTool && current === "package-review") inspected = true
          if (call.name === "skill" && !inspected) current = attached(current, call.input.id)
        }
      }
      // Owner decision skill-grant-persist-new-client, as 0.4 skill-activation-persist: a chat keeps its last skill grant
      // for its next prompts, a review its read-only tools. A scheduled wake never inherits it, and a review plan from
      // «Исправить» starts outside the review so that workflow-refactor can grant its edits.
      const kept = `loginom-grant:${sessionID}`
      // A review made for a plan lasts while the chat plans: the planned work is not a review.
      const plans = (await ctx.session.get({ sessionID })).agent === planner
      if (current === "package-review" && plans) await ctx.storage.set(kept, plannedReview)
      else if (current === "loginom-automation" || current === "workflow-refactor" || current === "package-review")
        await ctx.storage.set(kept, current)
      else if (current === "default" && user.metadata?.schedule === undefined) {
        const grant = await ctx.storage.get(kept)
        const plan = readPackageReviewPlan(user.metadata?.[packageReviewPlanMarker]) !== undefined
        if (plans && (grant === "package-review" || grant === plannedReview)) {
          current = attached(current, "package-review")
          await ctx.storage.set(kept, plannedReview)
        } else if (grant === "loginom-automation" || grant === "workflow-refactor" || (grant === "package-review" && !plan))
          current = attached(current, grant)
      }
      return current
    }
    const profile = async (sessionID: string): Promise<Profile> => {
      if (dashboard()) return "loginom-dashboard"
      const current = await turn(sessionID)
      return current.steering && current.profile !== "package-review" ? "default" : current.profile
    }
    // The plan a task has to report on: the card sent findings with this turn, and the task may work in Loginom.
    const fixToReport = async (sessionID: string) => {
      const plan = (await turn(sessionID)).fixPlan
      return plan?.selected.length && permits(await profile(sessionID), packageFixReportTool) ? plan : undefined
    }
    const startReminder = async (sessionID: string) => {
      const plan = (await turn(sessionID)).fixPlan
      return plan?.selected.length
        ? { text: fixStartReminder(plan.selected.map((item) => item.title)), metadata: { source: fixStartSource } }
        : undefined
    }
    // Whether this turn says what it settled for the person: it may change a calculation, and the person reads its answer.
    // A fix from the card has a report of its own.
    const reportsDecisions = async (sessionID: string) => {
      if (!permits(await profile(sessionID), decisionsReportTool) || (await turn(sessionID)).fixPlan) return false
      const session = await ctx.session.get({ sessionID })
      return session.parentID === undefined && session.agent !== planner
    }
    // What the report of this turn starts from. It is read from the whole conversation, past any compaction, so that the
    // note, the reminder and the check name the same.
    const decisionsState = async (sessionID: string, turn: Parameters<typeof decisionsBefore>[1]) => {
      const stored = await storedMessages(sessionID)
      const found = dataFacts(stored)
      return { found, ...decisionsBefore(stored, turn, found) }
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
    const runs = new Map<string, { lease: Promise<ServiceHost.Lease | undefined>; endTurn: () => Promise<void> }>()
    const hostStarting = new Set<string>()
    // Why the Host refused a session's lease; the model is told (B2.5d).
    const refused = new Map<string, string>()
    // A dashboard session never leases the Host (0.4 `turnLifecycle.acquireRun`): without a lease it has no Dock
    // catalog and no Loginom hints either.
    const hold = async (sessionID: string): Promise<ServiceHost.Lease | undefined> => {
      const current = runs.get(sessionID)
      if (current) {
        const lease = await current.lease
        // Another action had its turn, for example the one the person has just stopped: the next call asks again.
        const again = !lease && refused.get(sessionID) === "LOGINOM_CALL_BUSY"
        if (!again && (!lease || !ServiceHost.lost(lease))) return lease
        // Its Host ended and another one took over: the turn goes on with a run of the new one. Of two calls that see
        // it at once, the first replaces the run and the second takes that one.
        if (runs.get(sessionID) === current) {
          runs.delete(sessionID)
          if (lease) void ServiceHost.release(lease).catch(() => undefined)
          void current.endTurn()
        }
        return hold(sessionID)
      }
      const endTurn = ServiceHost.connectionSettings.holdTurn(sessionID)
      const lease = dashboard()
        ? Promise.resolve(undefined)
        : ServiceHost.acquire(sessionID).then(
            (lease) => {
              refused.delete(sessionID)
              return lease
            },
            (error) => {
              // No connection was given, so an unknown refusal cannot mean that something was executed.
              const code = hostError(error)
              refused.set(sessionID, code === "LOGINOM_HOST_REQUEST_FAILED" ? "LOGINOM_HOST_NOT_READY" : code)
              return undefined
            },
          )
      runs.set(sessionID, { lease, endTurn })
      return lease
    }
    // The prompt the `plan` agent is answering. By the end of the turn the session may already have another agent and
    // another prompt: the person starts the work as soon as the plan is there.
    const planned = new Map<string, string>()
    const keepPlan = async (sessionID: string) => {
      const promptID = planned.get(sessionID)
      if (!promptID) return
      const turn = await ctx.session.turnMessages({
        sessionID: Session.ID.make(sessionID),
        promptID: SessionMessage.ID.make(promptID),
      })
      const plan = planToKeep(await ctx.storage.get(planKey(sessionID)), turn)
      if (plan) await ctx.storage.set(planKey(sessionID), plan)
    }
    // A fork may begin before the plan of its parent, and a revert may take the plan back: read what is left.
    const replan = async (sessionID: Session.ID) => {
      let plan: string | undefined
      for await (const messages of storedAssistants(sessionID)) plan = planToKeep(plan, messages)
      if (plan) await ctx.storage.set(planKey(sessionID), plan)
      else await ctx.storage.remove(planKey(sessionID))
    }
    const drop = async (sessionID: string) => {
      const current = runs.get(sessionID)
      runs.delete(sessionID)
      turns.delete(sessionID)
      steps.delete(sessionID)
      checkReadFailures.delete(sessionID)
      failedReads.delete(sessionID)
      tasks.delete(sessionID)
      refused.delete(sessionID)
      offered.delete(sessionID)
      planned.delete(sessionID)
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
      const recovery = BrowserRecovery.active(
        await ctx.session.context({ sessionID: event.sessionID }),
        await task(event.sessionID),
      )
      if (!recovery) {
        const promptID = dashboard() ? undefined : await task(event.sessionID)
        if (!promptID) return
        const messages = await ctx.session.turnMessages({ sessionID: event.sessionID, promptID })
        const steps = unfinishedSteps(messages)
        const calledOff = steps ? undefined : calledOffSteps(messages)
        const fix = await fixToReport(event.sessionID)
        // On the card the person chose which blocks to gather.
        const loose = steps || calledOff || fix ? undefined : blocksOwed(messages)
        const reminder = steps
          ? { text: unfinishedReminder(steps), metadata: { source: unfinishedSource } }
          : calledOff
          ? { text: calledOffReminder(calledOff), metadata: { source: calledOffSource } }
          : loose
          ? { text: blocksReminder(loose), metadata: { source: loose.gathered ? blocksLeftSource : blocksSource } }
          : decisionsOwed(messages) && (await reportsDecisions(event.sessionID))
            ? {
                text: decisionsReminder(messages, await decisionsState(event.sessionID, messages)),
                metadata: { source: decisionsSource },
              }
          : reviewReportOwed(messages)
            ? { text: reviewReportReminder, metadata: { source: reviewReportSource } }
          : fixReportOwed(messages) && fix
            ? { text: fixReportReminder, metadata: { source: fixReportSource } }
          : fix && fixNumbersOld(await storedMessages(event.sessionID), messages, fix.packagePath)
            ? { text: fixNumbersReminder, metadata: { source: fixNumbersSource } }
            : fixNotBegun(messages)
              ? await startReminder(event.sessionID)
              : undefined
        if (reminder) await ctx.session.synthetic({ sessionID: event.sessionID, ...reminder })
        return
      }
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
    // question (B2.6a2), hidden folders on the way included: the full text of a large tool result (`<data>/tool-output`, where OpenCode and `dock.ts` keep
    // it), the bundled skills' files and the `plan` agent's plans (the directory of `core/src/plugin/plan.ts`).
    const own = [
      join(Global.Path.data, "tool-output"),
      ...(resources ? [join(resources, "skills")] : []),
      join(Global.Path.home, ".loginom-ai-agent", "plan"),
      // A server file that the runtime copied for this chat; the browser profile next to it stays behind the question.
      join(Global.Path.data, "loginom", "runtime", "generations") + "/**/server-cache",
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
      check = marker,
    ) =>
      ctx.permission
        .assert({
          sessionID: call.sessionID,
          agent: call.agent,
          action,
          resources,
          ...(call.messageID && call.id ? { source: { type: "tool", messageID: call.messageID, id: call.id } } : {}),
          metadata: { [check]: probe },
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
      if (options.networkClosed() && event.action === "shell" && event.effect !== "deny") {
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
      if (event.effect === "ask" && event.metadata?.[unasked] === probe) event.effect = "deny"
      if (event.effect === "ask" && packageAction === serverPackageCopyPermission.action && event.metadata) {
        const input = event.metadata.input
        if (input && typeof input === "object" && "Пакет" in input && typeof input.Пакет === "string") {
          const folder = await ServiceHost.packageCopyFolder(AbortSignal.timeout(1_000)).catch(() => undefined)
          if (folder) Object.assign(event.metadata, copyQuestion(input.Пакет, folder))
        }
      }
      // A deny keeps its own reason; only a question gets the request's text (В-75).
      const message = settled.message ?? (event.effect === "ask" ? questionText(event.metadata) : undefined)
      if (message) event.message = message
    })

    // Local data files for Loginom (B2.5a). `loginom_file_admit` takes the execution's Host lease and answers
    // LOGINOM_HOST_NOT_READY only without one. The file profile tools (B2.5b1) need no Host. Like every `loginom_*` tool,
    // they need the `loginom-automation` grant.
    const profiles = join(Global.Path.data, "file-profiles")
    const documents = projectDocuments(profiles)
    const files = await localFiles(ctx, profiles)
    const connection = connectionSettings(undefined, { publicStandDisabled: options.networkClosed })
    const { settledStatus, ...loginomSettings } = connection
    const connectionNeeded = (value: Status) =>
      value.state === "unconfigured" || value.browserFailed || value.recoveryPending ||
      (value.state !== "ready" && value.failed)
    // The service stopped starting the Host: only the user can ask for another try.
    const loginomGivenUp = () => typeof ServiceHost.connectionSettings.startup() === "object"
    const givenUp =
      "Loginom is unavailable: its service stopped, and the application no longer starts it by itself. Tell the user to press «Обновить подключение» («Reload connection» in English) in the settings, section «Loginom», and then to ask again."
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
      editor.add(
        dashboardPage({
          directory: ctx.location.directory,
          sources: (sessionID) => dashboardSources(storedAssistants(Session.ID.make(sessionID))),
          denied: (call, file) => rules(call, "edit", [file]),
        }),
      )
      editor.add({
        name: connectionRequiredTool,
        description:
          "Check connection readiness and show the connection card if setup is required, only when the user's task requires opening or changing a Loginom server package.",
        input: { type: "object", properties: {}, additionalProperties: false },
        options: { codemode: false },
        execute: async (_, call) => {
          const signal = call.signal
          const status = await settledStatus(signal)
          signal.throwIfAborted()
          if (!status.ok)
            return {
              content: loginomGivenUp()
                ? givenUp + " Stop after that."
                : "Loginom is unavailable. Explain that the Loginom operation could not start and stop.",
            }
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
      editor.add({
        name: packageInspectTool,
        description:
          "Inspect a saved Loginom package in a read-only headless browser. path: its full path in Loginom, from /user or /common. local_package_path instead of it: a .lgp file on this computer, such as one attached to a message; it is copied to the user's Loginom folder first, so pass it once and use the path of the copy from the answer. Returns saved modules, nodes, links, settings, statistics and exports without running or editing the package, finalNodes: the nodes that hold its results, the main one first, and blockSteps: the chains of steps that submodels can take.",
        input: Schema.Struct({
          path: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
          local_package_path: Schema.optionalKey(Schema.NonEmptyString),
        }),
        options: { codemode: false },
        execute: async (input, call) => {
          const signal = call.signal
          const local = input.local_package_path
          if ((input.path === undefined) === (local === undefined))
            throw new Tool.Error({ message: `${packageInspectTool} takes exactly one of path and local_package_path.` })
          if (input.path !== undefined && !Schema.is(PackagePath)(input.path))
            throw dockHostFailure(Error("LOGINOM_PACKAGE_PATH_OUTSIDE"))
          const host = await hold(call.sessionID)
          signal.throwIfAborted()
          if (!host) throw dockHostFailure(refused.get(call.sessionID) ?? "LOGINOM_HOST_NOT_READY")
          await dock.scope(call.sessionID, host).catch((error: unknown) => {
            throw dockHostFailure(error, host.generation)
          })
          signal.throwIfAborted()
          const refuse = (error: unknown): never => {
            signal.throwIfAborted()
            if (hostError(error) === "LOGINOM_CONFIG_REQUIRED") {
              throw new Tool.Error({ message: `LOGINOM_CONFIG_REQUIRED: Call ${connectionRequiredTool} and stop the review.` })
            }
            throw dockHostFailure(error, host.generation)
          }
          const copy = local === undefined ? undefined : await dock.copyPackage(local, call, host, refuse)
          const inspection = await host.packageInspect(copy?.path ?? input.path!, signal).catch((error: unknown) => {
            if (!copy) return refuse(error)
            signal.throwIfAborted()
            const failure = dockHostFailure(error, host.generation)
            throw new Tool.Error({
              message: `${failure.message} Пакет уже скопирован в Loginom: ${copy.path}. Повторяйте проверку с параметром path.`,
              metadata: failure.metadata,
            })
          })
          // The Host bounds this JSON. Generic text truncation would cut it in the middle of a value.
          const found = { finalNodes: finalNodes(inspection), blockSteps: blockChains(inspection) }
          return {
            content: JSON.stringify({
              ...(copy && {
                note: "Copied to Loginom: use path below for the report and later calls. The inspection reads settings only; it needs none of the attached data files and compares nothing with them.",
              }),
              ...found,
              ...inspection,
              ...(copy && { name: copy.name }),
            }),
            metadata: { truncated: inspection.truncated },
          }
        },
      })
      editor.add({
        name: packageFindTool,
        description:
          "Find saved Loginom packages by name. When the user names a package without its full path, call this before asking them for the path: the answer has the full paths for the tools that open or inspect a package. name: a part of the package name, in any case. folder: where to look, with its subfolders: /user is the user's own folder (default), /common the shared one. Returns up to 20 packages, the newest first. If several fit equally, ask the user which one and give their paths. It only reads.",
        input: Schema.Struct({
          name: Schema.String.check(Schema.isMaxLength(1024)),
          folder: Schema.optionalKey(Schema.String),
        }),
        options: { codemode: false },
        execute: async (input, { signal }) => {
          const found = await findPackages(input, signal).catch((error: unknown) => {
            signal.throwIfAborted()
            throw dockHostFailure(error)
          })
          return { content: JSON.stringify(found) }
        },
      })
      editor.add({
        name: packageReviewReportTool,
        description: "Publish one complete, evidence-based package review: fixes the agent makes, decisions the analyst answers, and notes.",
        input: PackageReviewReport,
        options: { codemode: false },
        execute: async (report, call) => {
          const messages = await ctx.session.context({ sessionID: call.sessionID })
          const error =
            validateReviewFindings(report, inspectedDefaults(messages, report.packagePath)) ?? blockRefusal(messages, report)
          if (error) throw new Tool.Error({ message: error })
          return {
            content: "Review report published in the interactive selection card.",
            metadata: { [packageReviewMarker]: report },
          }
        },
      })
      editor.add({
        name: packageFixReportTool,
        description:
          "Report what came of each finding the user sent to this fix, one item per finding, after the last check and the save. fixed: the change is in the copy and a step of this turn showed the expected result; checkedBy is that step's operation_id. unchecked: the change is in the copy, but Loginom refused the step that would show its result. failed: Loginom refused the change itself. Both need checkedBy of that refused step. An edit you have not started or not checked is not reported yet: do it first. text: one phrase. before and after, for fixed and unchecked except tidy-scheme and group-blocks: how the original package calculates it and how the copy does now, as «за прошлый месяц» and «за весь год», at most 120 characters each, no result numbers. totals: when a finding needs those, up to five main numbers of the result, before and after as the answer writes them; beforeBy and afterBy are the operation_ids of the steps that read them before the first change of the calculation and after the last one in the saved copy. The application compares them. totalsMissing: instead of totals, one phrase why the numbers before or after were not calculated. All texts are in the user's language for a person who did not build the package: no formulas, GUIDs, codes, node internals or column names such as Column8.",
        input: PackageFixReport,
        options: { codemode: false },
        execute: async (report, call) => {
          const plan = await fixToReport(call.sessionID)
          const promptID = await task(call.sessionID)
          if (!plan || !promptID)
            throw new Tool.Error({ message: `LOGINOM_SCOPE_DENIED: tool ${packageFixReportTool} is not available in this task` })
          const messages = await ctx.session.turnMessages({ sessionID: call.sessionID, promptID })
          const stored = await storedMessages(call.sessionID)
          const read = numbersRead(stored, messages, plan.packagePath, report.items)
          const settled = detailsSettled(messages)
          const taken = settled ? withoutWrongDetails(report, read) : report
          const wrong = validateFixReport(taken, plan, (operationId) => stepShown(messages, operationId), settled ? undefined : read)
          // Told together: after the work on what is still open one more report is enough.
          const open = wrongFindings(report, plan)
            ? undefined
            : openReport(messages, report, reviewedNodes(await ctx.session.context({ sessionID: call.sessionID })))
          // Said when the work is done: which steps have read the numbers may change until then.
          const known = resultsRead([...stored, ...messages], read)
          const untold = open || settled ? undefined : numbersUntold(messages, report, known)
          if (open || wrong || untold) throw new Tool.Error({ message: [open, wrong, untold].filter(Boolean).join("\n") })
          const totalsRead = !taken.totals?.length && changedFindings(taken.items).length ? numbersRecord(known) : undefined
          const reason = taken.totalsMissing?.trim()
          return {
            content:
              "Fix report accepted: the card shows the result of each finding. Do not repeat them in the answer." +
              (settled && validateFixReport(report, plan, () => true, read)
                ? " What was still wrong in its words and numbers is left out, so the card does not show it."
                : ""),
            metadata: {
              [packageFixMarker]: {
                version: 1,
                reviewTurnID: plan.reviewTurnID,
                packagePath: plan.packagePath,
                items: taken.items,
                ...(taken.totals?.length && { totals: taken.totals }),
                ...(totalsRead && { totalsRead }),
                ...(reason && !(totalsRead && numbersDenied(messages, reason, known)) && { totalsMissing: reason }),
              } satisfies PackageFixRecord,
            },
          }
        },
      })
      editor.add({
        name: decisionsReportTool,
        description:
          "Report what you settled for the user in the calculation of this turn: once, after its last change and before the final answer. The user sees it under the answer. request: every condition of the user's request, one by one; done only when a step showed it. decisions: every rule you chose that the user did not name, such as which rows count, what becomes of empty, repeated and unmatched values, the period, units and rounding, the weightiest first; also what you found strange in the data yourself. effect: result when another choice would change a number or a conclusion, told when the user has settled it, otherwise detail. data: one item for each fact the application listed, with its id in fact: how the calculation treats it; effect none when it does not touch the result, told when the user has named the treatment. question: at most one, the choice whose other answer would move the result most, required when you chose the treatment of a listed fact that moves it; the answer does not wait for it. totals: up to five main numbers of the answer, name and value as the answer writes them; a later report gives them under the same names. conclusion: when a total is no longer what an earlier report said, why it changed and what that means for the user; the application shows both numbers itself, so do not repeat them. Every text: one phrase of at most 200 characters in the user's language and the words of their business, with the number of rows or the sum when you know it, without node names and codes.",
        input: DecisionsReport,
        options: { codemode: false },
        execute: async (report, call) => {
          const promptID = await task(call.sessionID)
          if (!promptID || !(await reportsDecisions(call.sessionID)))
            throw new Tool.Error({ message: `LOGINOM_SCOPE_DENIED: tool ${decisionsReportTool} is not available in this task` })
          const messages = await ctx.session.turnMessages({ sessionID: call.sessionID, promptID })
          const open = stepsBeforeDecisions(messages)
          if (open.length)
            throw new Tool.Error({
              message: `Not yet: the to-do list still has ${open.map((step) => `«${step}»`).join(", ")}. Do them now, or cancel what cannot be done and say why in the answer. Report once, right before the final answer.`,
            })
          // After the blocks the model tends to report once more, shorter: the user would lose the first one.
          if (decisionsStand(messages))
            return {
              content:
                "The user already sees the decisions of this calculation, and nothing in it has changed since. Go on with the answer.",
            }
          const { found, facts, totals } = await decisionsState(call.sessionID, messages)
          // A fact answered before may be treated another way now: the model is free to say so.
          const answered = found.filter((fact) => facts.includes(fact) || report.data.some((item) => item.fact === fact.id))
          // What an earlier turn told about the data takes no line from what is new.
          const data = report.data.map((item) => (facts.some((fact) => fact.id === item.fact) ? item : { ...item, effect: "none" as const }))
          const error = validateDecisions({ ...report, data }, answered, totals)
          if (error) throw new Tool.Error({ message: error })
          const record: DecisionsRecord = { ...report, data, ...(totals && { changes: changedTotals(totals, report.totals) }) }
          return {
            content: "Decisions accepted: the user sees them under the answer. Do not list them again there; the answer itself stays complete.",
            metadata: { [decisionsMarker]: record, [decisionsFactsMarker]: answered },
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
    })

    // Bind the Host run and refresh its Dock catalog before the request takes its tool snapshot.
    const dock = await dockTools({
      plugin: ctx,
      files,
      profiles,
      lease: hold,
      // Before the Host's handshake every lease, even one already asked for, would wait for it.
      ready: () => ServiceHost.connected(),
      refusal: (sessionID) => refused.get(sessionID),
      task,
      recordExport: receipts.record,
      savesFreely: async (call) =>
        !(await rules({ sessionID: call.sessionID, agent: call.agent, messageID: call.messageID, id: call.id }, "loginom_dock_action_run", ["*"], unasked)),
      agentSaves: async (sessionID) => {
        const id = Session.ID.make(sessionID)
        const promptID = await task(sessionID)
        const messages = promptID ? await ctx.session.turnMessages({ sessionID: id, promptID }) : []
        return agentSaves(messages, storedAssistants(id, promptID || undefined))
      },
      decisionsNote: async (sessionID) => {
        const promptID = await task(sessionID)
        if (!promptID || !(await reportsDecisions(sessionID))) return
        const messages = await ctx.session.turnMessages({ sessionID: Session.ID.make(sessionID), promptID })
        return decisionsNoteOwed(messages) ? decisionsNote(messages, await decisionsState(sessionID, messages)) : undefined
      },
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
        "session.revert.committed",
        "session.deleted",
      ] as const
      for await (const event of ctx.event.subscribe({ types: [...types], signal: stop.signal })) {
        if (event.type === "session.execution.started") {
          void hold(event.data.sessionID)
          continue
        }
        if (event.type === "session.revert.committed") {
          const sessionID = Session.ID.make(event.data.sessionID)
          if ((await ctx.storage.get(planKey(sessionID))) !== undefined) await replan(sessionID).catch(() => undefined)
          continue
        }
        if (event.type === "session.deleted") {
          const prefix = conversationPrefix(event.data.sessionID)
          const packageActions = [localPackageUploadPermission.action, serverPackageCopyPermission.action]
          for (const action of packageActions) packageGrants.get(action)?.delete(event.data.sessionID)
          await Promise.allSettled([...Object.keys(kinds), ...packageActions].map((scope) => ctx.storage.remove(prefix + scope)))
          await ctx.storage.remove(planKey(event.data.sessionID)).catch(() => undefined)
          parents.delete(event.data.sessionID)
          turnedBack.delete(event.data.sessionID)
        }
        if (event.type === "session.execution.succeeded") await keepPlan(event.data.sessionID).catch(() => undefined)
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

    // The panel in the Loginom window (`./window-panel`) follows each execution. A subagent has a window of its own, but
    // the person stops and reads the conversation that started it.
    const conversation = async (sessionID: string) => {
      const seen = new Set<string>()
      for (let id = sessionID; ; ) {
        const parent = (await ctx.session.get({ sessionID: id }).catch(() => undefined))?.parentID
        if (!parent || seen.has(parent)) return id
        seen.add(id)
        id = parent
      }
    }
    const panels = windowPanels({
      send: ServiceHost.windowPanel,
      sentAt: async (sessionID) =>
        (await ctx.session.context({ sessionID })).findLast((message) => message.type === "user")?.time.created,
      // As the chat's «Стоп». A subagent runs on its own: stopping only the conversation that started it would leave it at
      // work in this window.
      interrupt: async (sessionID) => {
        const started = await conversation(sessionID)
        await ctx.session.interrupt({ sessionID, resume: true })
        if (started !== sessionID) await ctx.session.interrupt({ sessionID: started, resume: true })
      },
      subagent: async (sessionID) => (await conversation(sessionID)) !== sessionID,
    })
    void (async () => {
      const types = [
        "session.execution.started",
        "session.execution.succeeded",
        "session.execution.failed",
        "session.execution.interrupted",
        "session.deleted",
        "session.moved",
        "session.inbox.delivered",
        "session.step.started",
        "session.text.started",
        "session.tool.progress",
        "permission.asked",
        "permission.replied",
        "form.created",
        "form.replied",
        "form.cancelled",
      ] as const
      for await (const event of ctx.event.subscribe({ types: [...types], signal: stop.signal })) {
        if (event.type === "form.created") panels.asked(event.data.form.sessionID, event.data.form.id)
        else if (event.type === "form.replied" || event.type === "form.cancelled") panels.answered(event.data.sessionID, event.data.id)
        else if (event.type === "permission.asked") panels.asked(event.data.sessionID, event.data.id)
        else if (event.type === "permission.replied") panels.answered(event.data.sessionID, event.data.requestID)
        else if (event.type === "session.tool.progress") panels.progress(event.data.sessionID, event.data.id, event.data.metadata)
        else if (event.type === "session.execution.started") panels.started(event.data.sessionID)
        else if (event.type === "session.inbox.delivered") panels.delivered(event.data.sessionID)
        else if (event.type === "session.step.started") panels.thinking(event.data.sessionID)
        else if (event.type === "session.text.started") panels.writing(event.data.sessionID)
        else if (event.type === "session.deleted") panels.deleted(event.data.sessionID)
        else if (event.type === "session.moved") panels.moved(event.data.sessionID)
        else void panels.ended(event.data.sessionID, event.type === "session.execution.succeeded" ? "succeeded"
          : event.type === "session.execution.failed" ? "failed" : "interrupted")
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
      if ((checkReadFailures.delete(event.sessionID) || failedReads.has(event.sessionID)) && current.task) {
        const messages = await ctx.session.turnMessages({ sessionID: event.sessionID, promptID: current.task })
        const { failedReads: repeated, unheeded } = attemptsIn(messages)
        if (unheeded) {
          await ctx.session.interrupt({ sessionID: event.sessionID })
          return
        }
        if (repeated.length) failedReads.set(event.sessionID, repeatedReadReminder(repeated))
        else failedReads.delete(event.sessionID)
      }
      if (tasks.get(event.sessionID) !== current.task) {
        tasks.set(event.sessionID, current.task)
        repeats.reset(event.sessionID)
        if (current.task && !current.inherited) receipts.start(event.sessionID, current.task)
      }
      void hold(event.sessionID)
      // The Host may finish starting after Dock skips this tool snapshot.
      if (ServiceHost.connectionSettings.startup() === "starting") hostStarting.add(event.sessionID)
      else hostStarting.delete(event.sessionID)
      await dock.refresh(event.sessionID, current.profile, event.model, current.task)
    })

    // Hide what the task may not use, in every request that offers tools, and reject a call that names it anyway.
    const hide = async (event: SessionContext) => {
      event.messages = planningReminders(event.messages)
      const plans = await planning(event.sessionID, event.agent)
      if (plans)
        Object.keys(event.tools)
          .filter((name) => !planningCall(name))
          .forEach((name) => delete event.tools[name])
      const current = await profile(event.sessionID)
      Object.keys(event.tools)
        .filter((name) => !permits(current, name))
        .forEach((name) => delete event.tools[name])
      if (!(await fixToReport(event.sessionID))) delete event.tools[packageFixReportTool]
      if (!(await reportsDecisions(event.sessionID))) delete event.tools[decisionsReportTool]
      if (options.networkClosed()) for (const name of ["shell", "webfetch", "websearch"]) delete event.tools[name]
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
      const starting =
        !current.steering && current.profile === "default" && current.fixPlan && event.tools.skill &&
        skillAllowed("workflow-refactor") && catalog.some((skill) => skill.id === "workflow-refactor")
      if (starting) {
        event.system.push({
          type: "text",
          text: "The user submitted a package review plan. Use the skill tool to activate workflow-refactor before applying the selected improvements in the user prompt.",
        })
      }
      if (
        current.dashboardSkill && !current.steering && current.profile === "default" &&
        event.tools[dashboardPageTool] && event.tools.skill &&
        skillAllowed("loginom-automation") && catalog.some((skill) => skill.id === "loginom-automation")
      ) {
        event.system.push({
          type: "text",
          text: `Loginom tools are not available in this task yet. If the rows for the dashboard still have to be read or calculated in Loginom, activate loginom-automation with the skill tool first. Rows already returned in this conversation need only ${dashboardPageTool}.`,
        })
      }
      // The card's prompt has only the titles, and a compaction can take away the report with the IDs.
      // From the first request on: once the copy is edited, what the original gave can no longer be read.
      if (current.fixNote && (event.tools[packageFixReportTool] || (starting && event.agent !== planner)))
        event.system.push({ type: "text", text: current.fixNote })
      // The fallback for a chat without a kept grant, such as one from an earlier version (decision skill-grant-persist-new-client).
      const earlier = !current.steering && !current.inherited && !current.scheduled && current.profile === "default" &&
        !current.fixPlan && event.tools.skill ? activatedSkill(event.messages) : undefined
      if (earlier && skillAllowed(earlier) && catalog.some((skill) => skill.id === earlier)) {
        event.system.push({
          type: "text",
          text: `An earlier task of this chat used the ${earlier} skill. Loginom tools need it in each task: if the user's message continues that Loginom work, use the skill tool to activate ${earlier} first.`,
        })
      }
      if (event.agent === planner) planned.set(event.sessionID, await task(event.sessionID))
      const plan = planReturned(await ctx.storage.get(planKey(event.sessionID)), event.messages)
      if (plan) event.system.push({ type: "text", text: plan })
      const failedRead = failedReads.get(event.sessionID)
      if (failedRead) event.system.push({ type: "text", text: failedRead })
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
        } else if (!status.ok && loginomGivenUp()) {
          event.system.push({
            type: "text",
            text: `${givenUp} This matters only if the current user task needs Loginom. Answer other requests normally, without mentioning it.`,
          })
        } else delete event.tools[connectionRequiredTool]
      }
      offered.set(event.sessionID, new Set(Object.keys(event.tools)))
      dock.system(event.sessionID).forEach((text) => event.system.push({ type: "text", text }))
      // The kinds the settings deny, named before the model tries them: OpenCode does not offer their tools (B2.6b2).
      const session = await ctx.session.get({ sessionID: event.sessionID })
      const denied = deniedKinds([...settings, ...(session.permissions ?? [])])
      if (denied.length > 0) event.system.push({ type: "text", text: deniedKindsText(denied) })
      // The project of the chat's folder as it is now: a chat can be moved. A dashboard's work folder is not one.
      if (!dashboard())
        (await documents.prompt(session.location.directory)).forEach((text) => event.system.push({ type: "text", text }))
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
      if (!planningCall(event.tool, event.input) && (await planning(event.sessionID, event.agent)))
        throw new Tool.Error({ message: planningRefusal(event.tool), metadata: planningRefusalMetadata })
      if (!permits(await profile(event.sessionID), event.tool))
        throw new Error(`LOGINOM_SCOPE_DENIED: tool ${event.tool} is not available in this task`)
      if (event.tool !== skillDraftTool && (await turn(event.sessionID)).skillDraft)
        throw new Error("This request is limited to preparing a skill draft.")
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
      const command = event.tool === "shell" && !dashboard() ? readsDataFile(event.input) : undefined
      const back = turnedBack.get(event.sessionID) ?? new Set<string>()
      if (command !== undefined && !back.has(command) &&
        (permits(await profile(event.sessionID), "loginom_file_profile") ||
          (skillAllowed("loginom-automation") && catalog.some((skill) => skill.id === "loginom-automation")))) {
        turnedBack.set(event.sessionID, back.add(command))
        throw new Tool.Error({ message: dataCommandText, metadata: dataCommandMetadata })
      }
      calls.set(`${event.messageID} ${event.id}`, event.tool)
      panels.called(event.sessionID, { id: event.id, tool: event.tool, input: isRecord(event.input) ? event.input : {} })
    })

    await ctx.tool.hook("execute.after", async (event) => {
      calls.delete(`${event.messageID} ${event.id}`)
      panels.settled(event.sessionID, event.id, event.status === "completed" ? event.result : undefined)
      // A plan that is carried out no longer belongs in the conversation.
      if (event.tool === "todowrite" && event.status === "completed" && event.agent !== planner && planDone(event.input))
        await ctx.storage.remove(planKey(event.sessionID))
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
        const metadata = {
          ...event.error.metadata,
          ...refusalMetadata(text),
        }
        event.error = new Tool.Error({ message: text, metadata })
        return
      }
    })

    // Only verified skill attachments, completed skill calls or the wizard can grant a profile.
    await ctx.session.hook("prompt", async (event) => {
      await bound(event.sessionID)
      if (event.metadata?.[skillDraftMarker] === true && !skillDraftAvailable())
        throw new Error("LOGINOM_SCOPE_DENIED: a dashboard session cannot prepare a skill draft")
      // An attached agent asks for a subagent, which a dashboard session does not run (0.4 refused its subtask).
      if (event.prompt.agents?.length && dashboard())
        throw new Error("LOGINOM_SCOPE_DENIED: a dashboard session does not run subagents")
      const value = event.metadata?.[token]
      if (event.metadata) delete event.metadata[token]
      if (event.operation === "edit" || event.delivery === "queue") return
      turns.delete(event.sessionID)
      const wizard = typeof value === "string" ? pending.get(value) : undefined
      const authorized = typeof value === "string" && wizard?.sessionID === event.sessionID
      if (authorized) {
        await ctx.storage.set(wizardKey(event.sessionID, event.messageID), wizard.profile)
        pending.delete(value)
        event.metadata = { ...event.metadata, [token]: true }
      }
      repeats.reset(event.sessionID)
    })
    await ctx.session.hook("fork", async ({ sessionID }) => {
      await binding.fork(sessionID)
      const parent = (await ctx.session.get({ sessionID })).fork?.sessionID
      if (!parent) return
      if ((await ctx.storage.get(planKey(parent))) !== undefined) await replan(sessionID)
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
      localFile: async (input) => {
        const file = (await ownsSession(input.sessionID).catch(() => false)) ? receipts.localFile(input) : null
        return file && ServiceHost.liveWindow ? { ...file, sent: true as const } : file
      },
      download: async (input) => {
        if (!(await ownsSession(input.sessionID).catch(() => false))) return null
        if (!ServiceHost.liveWindow) return receipts.download(input, await userDownloadsFolder())
        const file = receipts.localFile(input)
        if (!file) return null
        await sendFile(file.path, input.name)
        return { path: input.name }
      },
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
      start: async (input) => {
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
      clear: async (input, call) => {
        if (!(await ownsSession(input.sessionID).catch(() => false)))
          return call.error("invalid_session", "The conversation is unavailable in this location", {})
        await bound(input.sessionID)
        call.signal.throwIfAborted()
        return ServiceHost.clearWriteOutcome(input, call.signal)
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
      ...packageActionInput.fields,
      targetId: Schema.optional(targetId),
      decision: Schema.optional(Schema.Literals(["clean", "discard"])),
    })
    const pendingPackageCloses = new Map<string, {
      sessionID: string
      path: string | null
      targetId?: string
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
          const session = await readSession(entry.sessionID)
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
        const session = await packageConversation(input.sessionID, input.workspaceID)
        if (!session) return call.error("invalid_session", "The conversation is unavailable in this location", {})
        return actOnPackage({
          sessionID: session.id, path: input.path, decision: "save", close: false, targetId: input.targetId,
        })
      },
      prepareDiscard: async (value, call) => {
        const input = Schema.decodeUnknownSync(preparePackageRemovalInput)(value)
        const session = await packageConversation(input.sessionID, input.workspaceID)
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
          sessionID: session.id,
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
        if (await readSession(pending.sessionID)) return { status: "blocked" }
        call.signal.throwIfAborted()
        if (pending.expiresAt <= Date.now() || !pendingPackageCloses.delete(ticket)) return { status: "blocked" }

        const { sessionID, path, targetId, decision } = pending
        return actOnPackage({ sessionID, path, targetId, decision, close: true, record: false })
      },
      close: async (value, call) => {
        const input = Schema.decodeUnknownSync(ClosePackageInput)(value)
        const session = await packageConversation(input.sessionID, input.workspaceID)
        if (!session) return call.error("invalid_session", "The conversation is unavailable in this location", {})
        if (input.decision === "cancel") return { status: "cancelled" }
        return actOnPackage({
          sessionID: session.id, path: input.path, decision: input.decision, close: true, targetId: input.targetId,
          ...(input.identity && { identity: input.identity }),
        })
      },
    })
    await ctx.rpc.register(permission, {
      terminalPolicy: async () => ({ disabled: options.networkClosed() }),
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

    await ctx.rpc.register(fileSummaryRpc, {
      read: (input, call) => summarizeFile(input.path, profiles, call.signal),
    })
    await ctx.rpc.register(projectDocumentsRpc, {
      list: async () =>
        (await documents.list(ctx.location.directory)).map(({ name, size, text }) => ({ name, size, text })),
    })
    const windows = await ctx.rpc.register(windowsRpc, {
      async list({ locale }) {
        if (locale) setPanelLocale(locale)
        const rows = await ServiceHost.windows.list()
        const visible = await Promise.all(rows.map(async (row) =>
          (await ownsSession(row.sessionID).catch(() => false)) ? row : undefined,
        ))
        return visible.filter((row) => row !== undefined)
      },
    })
    // The server gives out only files of the conversation's folder, so the page finds a copy there.
    const sendFile = async (source: string, name: string) => {
      const folder = join(".downloads", randomUUID())
      const directory = join(ctx.location.directory, folder)
      await mkdir(directory, { recursive: true })
      await copyFile(source, join(directory, basename(name)))
      setTimeout(() => void rm(directory, { recursive: true, force: true }), 10 * 60_000).unref()
      await windows.events.emit("saveFile", { path: join(folder, basename(name)) })
    }
    await ctx.rpc.register(OwnSkillsRpc, ownSkills.handlers)
    await ctx.rpc.register(ConversationSkillRpc, {
      available: async () => ({ available: skillDraftAvailable() }),
    })
    const unsubscribeSkills = ownSkills.watch(() => ctx.skill.reload())
    await ctx.skill.reload()
    const unsubscribeWindows = ServiceHost.windows.onChanged(() => {
      panels.refresh()
      void windows.events.emit("changed", {}).catch(() => undefined)
    })
    const unsubscribePanel = ServiceHost.windows.onPanelAction(async (sessionID, action, adopted) => {
      if (!adopted && !(await ownsSession(sessionID))) return false
      if (action === "stop") await panels.stop(sessionID)
      else if (action === "chat") await windows.events.emit("openChat", { sessionID: await conversation(sessionID) })
      else if ("link" in action) await windows.events.emit("openLink", { url: action.link })
      else await sendFile(action.file.path, action.file.name)
      return true
    })
    const unsubscribeApplication = ServiceHost.connectionSettings.onApplication((outcome, event) => {
      void settingsRpc.events.emit(outcome, event).catch(() => undefined)
    })
    return async () => {
      unsubscribeApplication()
      unsubscribeWindows()
      unsubscribePanel()
      panels.close()
      unsubscribeSkills()
      documents.close()
      stop.abort()
      await Promise.all([...runs.keys()].map(drop))
      await drafts.close()
    }
  },
})
