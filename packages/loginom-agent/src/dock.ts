// The Dock catalog of the Loginom Host (B2.5d). Ported from 0.4 `packages/opencode/src/product/tool-contributor.ts`
// (`contribute`), the task binding of 0.4 `session/tools.ts` and the model hints of 0.4 `turnLifecycle.system`.
//
// 0.4 built the session's tools on every turn: it bound the Host run to the task, read the Host catalog and offered each
// tool as `loginom_<name>`. OpenCode 2 takes the tool snapshot before any hook of the step runs, and a hook cannot add
// a tool the registry does not have. So the plugin keeps the tools of the current connection generation in its registry
// (`registry`), reloads it when the catalog changes, and each session sees only what its own Host run offers
// (`catalogs`); the access gate (B2.2) still decides by the task's profile.
import { createHash } from "node:crypto"
import { mkdir, realpath, writeFile } from "node:fs/promises"
import { basename, extname, join, resolve } from "node:path"
import { hostFailure, scenarioErrorText } from "@loginom-ai-agent/loginom-host/errors"
import { Package } from "@loginom-ai-agent/loginom-host/package-folder"
import {
  DockReply,
  loginomReceiptId,
  loginomRequestRejected,
  loginomResultState,
  loginomResultSummary,
} from "@loginom-ai-agent/loginom-host/loginom-result"
import { stepOperationIdPattern } from "@loginom-ai-agent/loginom-host/step-operation-id"
import type { DockProgress } from "@loginom-ai-agent/loginom-host/step-progress"
import { connectionRequiredTool } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { StepFields, uncertainStep } from "@loginom-ai-agent/loginom-host/step-state"
import { WriteOperationRef } from "@loginom-ai-agent/loginom-host/write-operation-ref"
import { SessionV1 } from "@loginom-ai-agent/loginom-host/session-v1"
import { localPackageUploadPermission, serverPackageCopyPermission } from "@loginom-ai-agent/product/permissions"
import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"
import type { Info, ToolContext } from "@opencode/plugin/promise/tool"
import { Identifier } from "@opencode/schema/identifier"
import type { Model } from "@opencode/schema/model"
import type { SessionID } from "@opencode/schema/session-id"
import { Tool } from "@opencode/schema/tool"
import { Global } from "@opencode/util/global"
import { isRecord } from "@opencode/util/record"
import { Option, Schema } from "effect"
import { ReadExports, runsChain } from "@loginom-ai-agent/loginom-host/node-read-exports"
import { local, type Profile } from "./access"
import { confirmedLocalExport, exportRecord, fullExportDestination, missingExportReceipt, type exportReceipts } from "./export-receipts"
import { draftAutosave } from "./draft-autosave"
import { exactScanReceipt } from "./file-profile-core"
import { ServiceHost } from "./host"
import { permissionFailure, type localFiles } from "./local-file"
import { decodeLoginomMetadata, ExportMetadata, PackageSchemaRef, type LoginomMetadataInput } from "./loginom-metadata"
import { manualEditNotice } from "./manual-edits"
import { copyQuestion, exportsQuestion, repeatQuestion } from "./permissions"
import { rememberSavedPackage } from "./package-schema"
import { visiblePackageAccess } from "./package-access"
import { copyStateCheckCode } from "./step-attempts"
import { CopyReviewSkip, PackageReview } from "@loginom-ai-agent/loginom-host/package-review"

type Lease = ServiceHost.Lease
type ManualEditProgress = Extract<DockProgress, { loginomFields: object }>["loginomFields"]
type Files = Awaited<ReturnType<typeof localFiles>>
type Definition = (typeof Catalog.Type.tools)[number]

const Catalog = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.optional(Schema.String),
      inputSchema: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
})
const decodeCatalog = Schema.decodeUnknownSync(Catalog)
const decodeReply = Schema.decodeUnknownSync(DockReply)
const decodeHostFields = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))
const decodeExport = Schema.decodeUnknownOption(ExportMetadata)
const decodeSchemaRef = Schema.decodeUnknownOption(Schema.Struct({ package_schema: PackageSchemaRef }))
const decodeStep = Schema.decodeUnknownOption(StepFields)
const decodePackageReview = Schema.decodeUnknownOption(PackageReview)
const decodeCopyReviewSkip = Schema.decodeUnknownSync(CopyReviewSkip)

// The product's own tools that serve a delivery to Loginom, offered only beside a prepared Dock: the catalog then
// describes Dock actions. The profile and the scan only read a local file. Hidden until then, they left a model that looks
// at the data first, as one should, with nothing but the terminal, and the person answered for every command.
const prepared = ["loginom_file_admit", "loginom_file_sample"]
// OpenCode's default tool result limits (`core/src/tool-output.ts`); a larger Dock reply keeps its control summary.
const limits = { lines: 2_000, bytes: 50 * 1024 }

const available =
  "Activate the bundled skill for the Loginom task. A request to calculate, group, join, compare, forecast or export the user's data is a Loginom task even when it does not name Loginom, an Excel or CSV file for other people included: do it with loginom-automation. Do not write scripts or start Python or other shell commands for it and never hand over an empty template instead of figures, unless the user asks for a script. Use loginom-automation to build or edit a scenario, package-review to audit a saved or attached package read-only in a headless browser, and workflow-refactor to apply selected improvements or structural refactorings to a working copy. When the user wants a dashboard or a page with charts, activate loginom-dashboard first. Use loginom_dock_prepare for visible browser work and input artifacts. Help and diagnostics are available without preparation. Dock tool names have the loginom_ prefix. Connection credentials are managed privately by the desktop. Never ask the model to enter or reveal them."
const unavailable = (failure: string) =>
  "Loginom tools are currently unavailable (" +
  failure +
  "). No new Loginom action was dispatched by this failed preparation. Report this concrete failure and preserve the existing scenario. Attachment admission is not confirmed by the presence of a chat attachment; do not claim input_artifacts were admitted or uploaded. After connection/recovery is resolved, continue in the same chat. Never ask for credentials in chat or substitute fabricated results."

export async function dockTools(input: {
  plugin: {
    tool: Pick<Plugin.Context["tool"], "transform" | "reload">
    location: Pick<Plugin.Context["location"], "directory">
    model: Pick<Plugin.Context["model"], "list">
    session: Pick<Plugin.Context["session"], "context" | "get">
    storage: Pick<Plugin.Context["storage"], "set">
  }
  files: Pick<Files, "ask" | "snapshot" | "uploadConsented">
  profiles: string
  /** The execution's Host lease (B2.3) and why it is missing, if acquiring it failed. */
  lease: (sessionID: string) => Promise<Lease | undefined>
  /** Whether a lease is at hand without waiting for the Host's handshake. */
  ready: () => boolean
  refusal: (sessionID: string) => string | undefined
  task: (sessionID: string) => Promise<string>
  recordExport: ReturnType<typeof exportReceipts>["record"]
  /** Whether a package is saved without a question in this conversation. */
  savesFreely: (call: ToolContext) => Promise<boolean>
  /** The files the agent itself saved: since the person's last message, or only before it. */
  agentSaves: (sessionID: string) => Promise<ReadonlyMap<string, "now" | "earlier">>
  /** What the reply to the agent's own save asks before the answer: the decisions behind the calculation. */
  decisionsNote: (sessionID: string) => Promise<string | undefined>
  wrap: (tool: Info) => Info
}) {
  const plugin = input.plugin
  // Every Dock tool of the current connection generation that a session of this Location was offered. A new generation
  // replaces them all; tools of the old one leave the registry.
  const registry = { generation: undefined as number | undefined, tools: new Map<string, Definition>() }
  const registered = new Set<string>()
  // What each session's Host run offered at its latest refresh, or why it offers nothing.
  const catalogs = new Map<string, { names: Set<string>; failure?: string }>()
  // The task and profile each Host run is bound to; a new run is bound to nothing.
  const bound = new WeakMap<Lease, { task: string; profile: Profile }>()
  // The exports the user has agreed to run in each conversation: they are asked about once.
  const agreed = new Map<string, typeof ReadExports.Type>()
  // The copies the user has allowed, by their operation: «not ready yet» is answered by the same call, not by a new copy.
  const copies = new Map<string, Set<string>>()
  const keepDraft = draftAutosave({
    allowed: input.savesFreely,
    turn: input.task,
    agentSaves: input.agentSaves,
    title: async (sessionID) => (await plugin.session.get({ sessionID })).title,
  })
  const agree = (sessionID: string, exports: typeof ReadExports.Type) =>
    agreed.set(sessionID, [...(agreed.get(sessionID) ?? []), ...exports])

  await plugin.tool.transform((editor) =>
    registry.tools.forEach((definition) => editor.add(input.wrap(tool(definition)))),
  )

  // A run serves one task with one profile (`loginom-host/src/host-port.ts`). Its first binding may name the task's
  // profile, as 0.4 bound the profile it derived from history; a later task binds as `default` and then requests and
  // applies its grant, as 0.4 did for a command or a loaded skill. An unchanged binding asks the Host nothing.
  const bind = async (lease: Lease, task: string, profile: Profile) => {
    const scope = (value: Profile) => ({ taskMessageID: SessionV1.MessageID.make(task), profile: value })
    const current = bound.get(lease)
    if (!current) {
      await lease.scope("bind", scope(profile))
      bound.set(lease, { task, profile })
      return
    }
    if (current.task === task && current.profile === profile) return
    if (current.task !== task) {
      await lease.scope("bind", scope("default"))
      bound.set(lease, { task, profile: "default" })
      if (profile === "default") return
    }
    await lease.scope("request", scope(profile))
    await lease.scope("apply", scope(profile))
    bound.set(lease, { task, profile })
  }

  // What each session's latest step asked for, for a lease that came only after the step began.
  const wanted = new Map<string, { profile: Profile; task?: string }>()
  /** Gives a lease the rights of the session's current step: a Host that was still starting then was bound to nothing. */
  const scope = async (sessionID: string, lease: Lease) => {
    const step = wanted.get(sessionID)
    if (step) await bind(lease, step.task ?? (await input.task(sessionID)), step.profile)
  }

  /**
   * Binds the session's Host run to its task and reads its catalog before each step's tool snapshot.
   * A failure leaves the session without Dock tools and tells the model why.
   */
  const refresh = async (sessionID: string, profile: Profile, model?: Model.Ref, task?: string) => {
    wanted.set(sessionID, { profile, task })
    // A Host still starting holds up no session: until its handshake the session has no Dock tools, as in 0.4.
    const lease = input.ready() ? await input.lease(sessionID) : undefined
    if (!lease) {
      const refusal = input.refusal(sessionID)
      if (refusal) catalogs.set(sessionID, { names: new Set(), failure: "acquire: " + scenarioErrorText(refusal) })
      else catalogs.delete(sessionID)
      return
    }
    const failed = (phase: string) => (error: unknown) => {
      catalogs.set(sessionID, { names: new Set(), failure: phase + ": " + scenarioErrorText(error) })
      return undefined
    }
    const scoped = await Promise.resolve(task ?? input.task(sessionID))
      .then((taskID) => bind(lease, taskID, profile))
      .then(() => true, failed("scope"))
    if (!scoped) return
    const catalog = await lease.tools().then(decodeCatalog).catch(failed("catalog"))
    if (!catalog) return
    // A text-only model keeps working from the DOM instead of an unreadable screenshot (0.4).
    const image = catalog.tools.some((item) => item.name === "browser_take_screenshot") && (await images(model))
    const offered = catalog.tools.filter(
      (item) => item.inputSchema.type === "object" && (item.name !== "browser_take_screenshot" || image),
    )
    catalogs.set(sessionID, { names: new Set(offered.map((item) => `loginom_${item.name}`)) })
    // A run of an earlier generation, still finishing across a reconnect, leaves the registry to the newer one.
    const generation = lease.generation
    if (registry.generation !== undefined && generation < registry.generation) return
    const changed =
      registry.generation !== generation ||
      offered.some((item) => JSON.stringify(registry.tools.get(`loginom_${item.name}`)) !== JSON.stringify(item))
    if (registry.generation !== generation) registry.tools.clear()
    registry.generation = generation
    offered.forEach((item) => {
      registry.tools.set(`loginom_${item.name}`, item)
      registered.add(`loginom_${item.name}`)
    })
    if (changed) await plugin.tool.reload().catch(() => undefined)
  }

  // Hides the Dock tools the session's Host run does not offer, and the delivery tools until it offers Dock actions.
  const hide = (event: Pick<SessionContext, "sessionID" | "tools">) => {
    const names = catalogs.get(event.sessionID)?.names ?? new Set<string>()
    Object.keys(event.tools)
      .filter(
        (name) =>
          (registered.has(name) && !names.has(name)) ||
          (prepared.includes(name) && !names.has("loginom_dock_action_describe")),
      )
      .forEach((name) => delete event.tools[name])
  }

  // 0.4 `turnLifecycle.system`: nothing without a Host, the failure when the Host could not prepare the session.
  const system = (sessionID: string) => {
    const catalog = catalogs.get(sessionID)
    if (!catalog) return []
    return [catalog.failure ? unavailable(catalog.failure) : available]
  }

  const forget = (sessionID: string) => {
    catalogs.delete(sessionID)
    wanted.delete(sessionID)
  }

  return { refresh, scope, hide, system, forget, copyPackage }

  async function images(model: Model.Ref | undefined) {
    if (!model) return false
    const models = await plugin.model.list().then(
      (output) => output.data,
      () => [],
    )
    return models.some(
      (item) =>
        item.providerID === model.providerID && item.id === model.id && item.capabilities.input.includes("image"),
    )
  }

  function tool(definition: Definition): Info {
    const name = definition.name
    const key = `loginom_${name}`
    const schema = definition.inputSchema
    const properties = Object.fromEntries(
      Object.entries((schema.properties as Record<string, unknown> | undefined) ?? {}).filter(
        ([property]) => property !== "host_context_token",
      ),
    )
    return {
      name: key,
      description: definition.description ?? "",
      input: {
        ...schema,
        properties: {
          ...properties,
          ...(name === "dock_prepare"
            ? {
                local_package_path: {
                  type: "string",
                  minLength: 1,
                  description:
                    "Local .lgp path for intent open_package, instead of server package_path; incompatible with workflow_ref. The backend authorizes and snapshots the file.",
                },
              }
            : {}),
        },
        required: (schema.required as string[] | undefined)?.filter((item) => item !== "host_context_token"),
      },
      options: { codemode: false },
      execute: (args, call) => execute(name, (args ?? {}) as Record<string, unknown>, call),
    }
  }

  async function packageName(path: string) {
    const sourcePath = resolve(plugin.location.directory, path)
    const name = basename(await realpath(sourcePath).catch(() => sourcePath))
    if (extname(name).toLowerCase() !== ".lgp")
      throw Error("local_package_path requires a .lgp file. Путь: " + sourcePath)
    return name
  }

  /**
   * Copies a package from this computer to the person's folder, for a check. `dock_prepare` would also open it for editing
   * in place of the package in the window; this is the short session of its own that the application uploads packages by.
   */
  async function copyPackage(path: string, call: ToolContext, lease: Lease, refuse: (error: unknown) => never) {
    const name = await packageName(path)
    const { file } = await input.files.snapshot(path, call)
    // The name in Loginom has a prefix of its own and may not be longer than `PackageName`.
    const target = await lease
      .packageUploadTarget(JSON.stringify(["local-file", call.messageID, call.id]), name.slice(-100))
      .catch(refuse)
    await input.files
      .ask(call, {
        action: localPackageUploadPermission.action,
        resources: [localPackageUploadPermission.resource],
        save: [],
        metadata: {
          ...(target.approvalScope && { approvalScope: target.approvalScope }),
          requireUserDecision: true,
          input: { file: name, destination: target.destination },
        },
      })
      .catch((error) => {
        throw permissionFailure(resolve(plugin.location.directory, path), error)
      })
    const saved = await ServiceHost.uploadPackage(
      { generation: target.generation, name: basename(target.destination), content: file.data },
      call.signal,
    ).catch(refuse)
    if (!Schema.is(Package)(saved)) return refuse(Error("LOGINOM_PACKAGE_UPLOAD_UNCERTAIN"))
    // As the search by name writes the person's folder: the report is compared with the inspection by its path.
    return { path: `/user/${saved.name}`, name: basename(name, extname(name)) }
  }

  async function execute(name: string, args: Record<string, unknown>, call: ToolContext): Promise<Tool.Result> {
    const key = `loginom_${name}`
    const lease = await input.lease(call.sessionID)
    if (!lease) throw dockHostFailure(input.refusal(call.sessionID) ?? "LOGINOM_HOST_NOT_READY")
    const directory = plugin.location.directory
    const localPackage = name === "dock_prepare" && Object.hasOwn(args, "local_package_path")
    if (localPackage) {
      if (typeof args.local_package_path !== "string" || !args.local_package_path.length)
        throw Error("local_package_path must be a non-empty local path")
      if (args.intent !== "open_package" || args.package_path !== undefined || args.workflow_ref !== undefined)
        throw Error(
          "local_package_path requires open_package without package_path or workflow_ref. Путь: " +
            resolve(directory, args.local_package_path),
        )
    }
    const editCopy = name === "dock_prepare" && args.copy_for_edit === true
    const copyPath = editCopy && typeof args.package_path === "string" ? args.package_path : undefined
    if (editCopy && (!copyPath || localPackage || args.intent !== "open_package"))
      throw Error("copy_for_edit requires open_package with a server package_path")
    // Pin the tool to its admitted turn even if the user sends another message during the permission wait.
    const task = bound.get(lease)?.task ?? await input.task(call.sessionID)
    const packagePath = localPackage ? (args.local_package_path as string) : undefined
    const packagePermission = packagePath
      ? await (async () => {
          call.signal.throwIfAborted()
          const name = await packageName(packagePath)
          const admissionID = JSON.stringify(["local-file", call.messageID, call.id])
          const target = await lease.packageUploadTarget(admissionID, name)
          return { admissionID, name, target }
        })()
      : undefined
    const artifactTarget = name === "dock_artifact_deliver"
      ? await (async () => {
          call.signal.throwIfAborted()
          const { artifact_id, upload_grant_id } = args
          if (typeof artifact_id !== "string" || typeof upload_grant_id !== "string")
            throw Error("LOGINOM_INPUT_INVALID")
          // The runtime resolves the same immutable, session-scoped grant at dispatch.
          return lease.artifactUploadTarget(artifact_id, upload_grant_id).catch((error) => {
            throw Error(scenarioErrorText(error))
          })
        })()
      : undefined
    const uploadTarget = packagePermission
      ? { name: packagePermission.name, destination: packagePermission.target.destination }
      : artifactTarget
    // The resource tells the product's permission kinds apart (B2.6a): an uploaded local package is a save, an export
    // node writes outside the package.
    const nodeType = name === "dock_node_apply" ? (args.target as { type?: unknown } | undefined)?.type : undefined
    const resource = localPackage ? "local_package" : artifactTarget?.destination ?? (typeof nodeType === "string" ? nodeType : "*")
    const actionInput = args.parameters
    const path = actionInput && typeof actionInput === "object" && "path" in actionInput ? actionInput.path : undefined
    const targetPath = typeof path === "string" ? path : args.package_path
    const operation = args.action_key
    const savePackage =
      name === "dock_action_run" && (operation === "package.save_as" || operation === "package.save_checkpoint")
    const conflictPolicy =
      savePackage && actionInput && typeof actionInput === "object" && "conflict_policy" in actionInput
        ? actionInput.conflict_policy
        : undefined
    const details = {
      ...(typeof operation === "string" ? { operation } : {}),
      ...(typeof targetPath === "string" ? { path: targetPath } : {}),
      ...(conflictPolicy === "fail" || conflictPolicy === "replace" ? { conflictPolicy } : {}),
    }
    const permission = copyPath ? serverPackageCopyPermission : localPackage ? localPackageUploadPermission : undefined
    const conversation = editCopy || packagePermission?.target.approvalScope === "conversation"
    // A data file the user attached is consent to deliver it (owner decision attachment-upload-consent). A pasted file
    // has no path; its consent covers the exact bytes it carries in the session's context.
    const pasted = async (sha256: string) => (await admissions(call.sessionID)).some(({ files }) =>
      files.some((file) => createHash("sha256").update(Buffer.from(file.data, "base64")).digest("hex") === sha256))
    const attachedUpload = artifactTarget !== undefined && typeof args.artifact_id === "string" &&
      ((await input.files.uploadConsented(call.sessionID, args.artifact_id)) ||
        (artifactTarget.sha256 !== undefined && (await pasted(artifactTarget.sha256))))
    const copy = copyPath && typeof args.operation_id === "string" ? JSON.stringify([args.operation_id, copyPath]) : undefined
    const allowed = copies.get(call.sessionID) ?? new Set<string>()
    if (!attachedUpload && !(copy && allowed.has(copy))) await input.files.ask(call, {
      action: permission?.action ?? key,
      resources: [resource],
      save: permission || uploadTarget ? [] : ["*"],
      metadata: {
        ...(conversation && { approvalScope: "conversation" }),
        ...(uploadTarget
          ? { requireUserDecision: true, input: { file: uploadTarget.name, destination: uploadTarget.destination } }
          : { loginom: details }),
        ...(copyPath && copyQuestion(copyPath)),
      },
    }).catch((error) => {
      throw packagePath ? permissionFailure(resolve(directory, packagePath), error) : error
    })
    if (copy) copies.set(call.sessionID, allowed.add(copy))
    // The run also sets off what stands before the node: exports ordered before it, or inside a submodel it needs.
    const chained = runsChain(name, args)
      ? await lease.planReadExports(name, args, task, call.signal, agreed.get(call.sessionID) ?? []).catch((error) => {
          throw dockHostFailure(error, lease.generation)
        })
      : undefined
    if (chained?.length) {
      await input.files.ask(call, {
        action: "loginom_dock_node_apply",
        resources: [...new Set(chained.map(({ type }) => type))],
        save: [],
        metadata: exportsQuestion(chained),
      })
      agree(call.sessionID, chained.filter(({ once }) => !once))
    }
    const approvedReadExports = chained && [...(agreed.get(call.sessionID) ?? []), ...chained.filter(({ once }) => once)]

    const forwarded = { ...args }
    const packageSource = packagePermission && packagePath
      ? await (async () => {
          const source = await input.files.snapshot(packagePath, call)
          if (source.file.name !== packagePermission.name) throw Error("LOGINOM_FILE_CHANGED: " + source.sourcePath)
          delete forwarded.local_package_path
          if (forwarded.operation_id === undefined) forwarded.operation_id = prepareOperationId(call.id)
          return source
        })()
      : undefined
    const parameters = args.parameters as { source_switch?: { profile_id?: unknown } } | undefined
    const profileID = name === "dock_node_apply" ? parameters?.source_switch?.profile_id : undefined
    const scanReceipt =
      typeof profileID === "string"
        ? await exactScanReceipt(profileID, join(input.profiles, call.sessionID)).catch(() => undefined)
        : undefined
    const signal = call.signal
    let publishing = Promise.resolve()
    let progressMetadata: Tool.Metadata = {}
    let editFields: ManualEditProgress | undefined
    const operationId = typeof forwarded.operation_id === "string" && stepOperationIdPattern.test(forwarded.operation_id)
      ? forwarded.operation_id
      : prepareOperationId(call.id)
    let confirmedUpload: ReturnType<typeof decodeLoginomMetadata>
    // The results of earlier turns. Which file is open only the runtime knows for sure: a reload of this Location keeps the window.
    const results = (path: unknown) => input.agentSaves(call.sessionID).then(
      (saves) => [...saves].flatMap(([path, when]) => (when === "earlier" ? [path] : [])),
      () => (typeof path === "string" ? [path] : []),
    )
    const kept = savePackage ? await results(targetPath) : undefined
    const send = async (repeatOutside?: true) => lease
      .call(
        name,
        forwarded,
        task,
        signal,
        // Help and connection diagnostics carry no attachments (0.4 `toolPolicy.isLocalLoginom`).
        local.has(key) ? undefined : await admissions(call.sessionID),
        packageSource && packagePermission && {
          admissionID: packagePermission.admissionID, target: packagePermission.target, file: packageSource.file,
        },
        scanReceipt,
        (update) => {
          if ("upload" in update) {
            confirmedUpload = decodeLoginomMetadata(undefined, { toolCallId: call.id, host: { upload: update.upload } })
            if (!confirmedUpload?.upload) return
            progressMetadata = { ...progressMetadata, generation: update.generation, loginom: confirmedUpload }
          } else {
            if (signal.aborted) return
            if ("loginomFields" in update) editFields = update.loginomFields
            else progressMetadata = { ...progressMetadata, ...update, ...(confirmedUpload && { loginom: confirmedUpload }) }
          }
          const loginom = editFields && decodeLoginomMetadata(progressMetadata.loginom, {
            toolCallId: call.id,
            operation: { operationId, state: "running" },
            host: editFields,
          })
          const metadata = loginom ? { ...progressMetadata, loginom } : progressMetadata
          publishing = publishing
            .then(async () => {
              if ("upload" in update || !signal.aborted) await call.progress(metadata)
            })
            .catch(() => undefined)
        },
        { turn: call.messageID, call: call.id },
        approvedReadExports,
        repeatOutside,
        kept,
      )
    const follow = (reply?: typeof DockReply.Type) => keepDraft(name, forwarded, reply, call, async (tool, request) =>
      decodeReply(await lease.call(tool, request, task, signal, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        isRecord(request.parameters) ? await results(request.parameters.path) : undefined)),
    ).catch(() => undefined)
    const result = await send()
      .catch(async (error) => {
        // The Host refused before dispatch: an earlier run of such a node could have sent its data already.
        if (hostFailure(error).error !== "LOGINOM_REPEAT_OUTSIDE") throw error
        await input.files.ask(call, { action: key, resources: [resource], save: [], metadata: repeatQuestion })
        return send(true)
      })
      .finally(() => publishing)
      .then(decodeReply)
      .catch(async (error) => {
        const note = await follow()
        const fields = confirmedUpload?.upload ? { ...editFields, upload: confirmedUpload.upload } : editFields
        throw dockHostFailure(error, lease.generation, fields && {
          toolCallId: call.id,
          operation: { operationId, state: "settled" },
          host: fields,
        }, name === "dock_prepare" && forwarded.copy_for_edit === true ? operationId : undefined, note)
      })
    const fields: Readonly<Record<string, unknown>> = Option.getOrUndefined(decodeHostFields(result._meta?.loginomFields)) ?? {}
    const { export: candidate, ...host } = fields
    const file = !result.isError && task ? Option.getOrUndefined(decodeExport(candidate)) : undefined
    const recorded = file
      ? input.recordExport(call.sessionID, task, exportRecord(file), confirmedLocalExport(file, result._meta?.outputFiles))
      : undefined
    const schemaRef = name === "dock_prepare" ? decodeSchemaRef(host) : undefined
    if (schemaRef?._tag === "Some" && forwarded.intent !== "existing_workflow") {
      // A new package supersedes the previous local file. Storage failure does not invalidate the prepared window.
      await rememberSavedPackage(plugin.storage, call.sessionID, packageSource, schemaRef.value.package_schema)
        .catch(() => undefined)
    }
    const saved = await follow(result)
    const decisions = savePackage && loginomResultState(result) === "completed"
      ? await input.decisionsNote(call.sessionID).catch(() => undefined)
      : undefined
    return dockToolResult(result, lease.generation, {
      toolCallId: call.id,
      host,
      note: [saved, decisions].filter(Boolean).join("\n\n"),
      ...(editCopy && { copyOperationId: operationId }),
      ...(file && (recorded === "duplicate" || recorded === "unavailable"
        ? { duplicateArtifactId: file.artifactId }
        : { agent: { export: file } })),
      missingExport: recorded === undefined || recorded === "unavailable" ? file?.artifactId : undefined,
      hasSession: (sessionID) => plugin.session.get({ sessionID }),
      packageReview: { sessionID: call.sessionID, turnID: call.messageID },
      failureEdits: editFields,
    })
  }

  // Inline attachments of the session's user messages reach a Dock call as eager admissions, as 0.4 admitted `data:`
  // file parts; a package goes through `local_package_path`, and a file on disk through `loginom_file_admit`.
  async function admissions(sessionID: string) {
    const history = await plugin.session.context({ sessionID })
    return history.flatMap((message) => {
      if (message.type !== "user") return []
      const files = (message.files ?? []).flatMap((file) =>
        file.source.type !== "inline" ||
        !file.name ||
        file.name.toLowerCase().endsWith(".lgp") ||
        file.mime.toLowerCase().split(";")[0] === "application/x-loginom-package"
          ? []
          : [{ name: file.name, data: file.data }],
      )
      return files.length ? [{ userMessage: message.id, files }] : []
    })
  }
}

type DockMetadataInput = LoginomMetadataInput & {
  copyOperationId?: string
  missingExport?: string
  hasSession?: (id: SessionID) => Promise<unknown>
  packageReview?: { sessionID: string; turnID: string }
  /** What the product did after the step, for the model. */
  note?: string
  failureEdits?: ManualEditProgress
}

export function prepareOperationId(callId: string) {
  return stepOperationIdPattern.test(callId) ? callId : "call:" + createHash("sha256").update(callId, "utf16le").digest("hex")
}

// The call was under way when its Host ended. Another one takes over; it repeats nothing and knows nothing of this call.
const cutOff =
  "Связь с Loginom прервалась во время этого действия, и оно могло выполниться. Связь восстанавливается сама. " +
  `Если loginom_dock_prepare ещё нет среди инструментов, сначала вызовите ${connectionRequiredTool}: он дождётся связи. ` +
  "Прежние ссылки на сценарий больше не действуют. Если в этом разговоре пакет уже сохраняли или прервалось само сохранение, откройте его: loginom_dock_prepare с intent open_package и тем же путём, посмотрите схему и выполните только то, чего в ней не хватает. " +
  "Если пакет ещё не сохраняли, черновик пропал: начните с intent new_draft и соберите сценарий заново. " +
  "Сохранение не повторяйте, пока не проверите, что уже сохранено. О пропавших несохранённых правках скажите пользователю."

const lost = new Set(["LOGINOM_HOST_CLOSED", "LOGINOM_RUNTIME_TIMEOUT", "LOGINOM_CALL_UNCERTAIN"])

export function dockHostFailure(
  cause: unknown,
  generation?: Lease["generation"],
  feed?: LoginomMetadataInput,
  copyOperationId?: string,
  /** What of the work is saved, said only when the step may have been lost with the window. */
  note?: string,
) {
  const { error: code, details } = hostFailure(cause)
  const message = [code === "LOGINOM_HOST_CLOSED" ? `${code}: ${cutOff}` : scenarioErrorText(cause), lost.has(code) && note]
    .filter(Boolean).join("\n\n")
  const operationRef = details && "operationRef" in details ? details.operationRef : undefined
  const metadata = {
    ...(generation === undefined ? {} : { generation }),
    ...(operationRef && { loginomOperationRef: operationRef }),
    isError: true,
  }

  const reportedId = details && "operationId" in details ? details.operationId : undefined
  const operationId = reportedId ?? (code === "LOGINOM_CALL_UNCERTAIN" ? copyOperationId : undefined)
  const metadataFeed = feed && { ...feed, toolCallId: prepareOperationId(feed.toolCallId) }
  if (operationId) {
    const loginom = decodeLoginomMetadata(uncertainStep(operationId), metadataFeed && {
      ...metadataFeed,
      operation: { operationId, state: "settled" },
    })

    return new Tool.Error({ message, metadata: { ...metadata, loginom } })
  }

  const loginom = metadataFeed && decodeLoginomMetadata(undefined, metadataFeed)

  const fileConflict = details && "fileConflict" in details ? details.fileConflict : undefined

  return new Tool.Error({
    message,
    metadata: {
      ...metadata,
      loginomHostError: code,
      ...(fileConflict && { loginomFileConflict: fileConflict }),
      ...(loginom && { loginom }),
    },
  })
}

export async function dockToolResult(
  result: typeof DockReply.Type,
  generation: Lease["generation"],
  feed?: DockMetadataInput,
): Promise<Tool.Result> {
  const text = result.content
    .flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : []))
    .join("\n\n")
  const state = loginomResultState(result)
  const copyCheck = state === "failed" && feed?.copyOperationId && text === copyStateCheckCode
    ? uncertainStep(feed.copyOperationId)
    : undefined
  const summary = oversized(text) ? loginomResultSummary(result) : undefined
  const outputPath = summary ? await retain(text) : undefined
  const body =
    summary && outputPath
      ? `${summary}\n\nTable data and verbose details were omitted by the backend response limit. The complete original result is retained at ${outputPath}. Do not infer unread data or repeat mutations solely to retrieve omitted text.`
      : text
  const fields = feed?.host ?? result._meta?.loginomFields
  const host =
    typeof fields === "object" && fields !== null && "packageAccess" in fields
      ? {
          ...fields,
          packageAccess: (await visiblePackageAccess(fields.packageAccess, feed?.hasSession)) ?? fields.packageAccess,
        }
      : fields
  const notice = host && typeof host === "object" && "manualEdits" in host ? manualEditNotice(host.manualEdits) : undefined
  const windowRestarted = result._meta?.loginomWindowRestarted === true
  const content = [windowRestarted ? "Окно Loginom перезапущено" : undefined, notice, body, feed?.note].filter(Boolean).join("\n\n")
  const operationId = notice && state !== "failed" ? loginomReceiptId(result) : undefined
  const loginom = decodeLoginomMetadata(
    result._meta?.loginom,
    feed && {
      ...feed,
      toolCallId: prepareOperationId(feed.toolCallId),
      // A failure receipt replaces the progress block. Keep the edits already shown in the timeline.
      agent: state === "failed" && feed.failureEdits ? { ...feed.failureEdits, ...feed.agent } : feed.agent,
      host,
      operation:
        typeof operationId === "string"
          ? { operationId, state: state === "pending" ? "running" : "settled" }
          : feed.operation,
    },
    copyCheck ?? Option.getOrUndefined(decodeStep(result._meta?.loginomFields)),
  )
  const operationRef = result._meta?.loginomOperationRef
  // The page offers no repeat of a refused request (`./step-attempts`): the same call is refused again.
  const rejected = loginom && !loginom.phase && loginomRequestRejected(result)
  const metadata = {
    generation,
    ...(loginom ? { loginom: rejected ? { ...loginom, phase: "request_rejected" } : loginom } : {}),
    ...(Schema.is(WriteOperationRef)(operationRef) && { loginomOperationRef: operationRef }),
  }
  if (state === "failed")
    throw new Tool.Error({
      message: copyCheck
        ? "Copy creation could not be confirmed. Verify the package state before retrying."
        : content || "LOGINOM_TOOL_FAILED",
      metadata: { ...metadata, isError: true, ...(copyCheck && { loginomCopyError: copyStateCheckCode }) },
    })
  // Session forks copy the completed step, even when the export journal cannot be opened.
  const destination = loginom?.omitted?.["export.destination"] !== undefined ? feed?.agent?.export?.destination : undefined
  const images = result.content.flatMap((block) =>
    block.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string"
      ? [{ type: "file" as const, uri: `data:${block.mimeType};base64,${block.data}`, mime: block.mimeType }]
      : [],
  )
  return {
    content: images.length ? [{ type: "text", text: content }, ...images] : content,
    metadata: {
      ...metadata,
      ...(windowRestarted && { loginomWindowRestarted: true }),
      ...(feed?.packageReview && state === "completed" && copyComparison(result._meta ?? {}, feed.packageReview)),
      ...(destination && { [fullExportDestination]: destination }),
      ...(feed?.missingExport ? { [missingExportReceipt]: feed.missingExport } : {}),
      ...(Array.isArray(result._meta?.outputFiles) ? { outputFiles: result._meta.outputFiles } : {}),
      // A reply within OpenCode's limits is left to it; a larger one with a control summary was shortened here.
      ...(outputPath ? { truncated: true, outputPath } : {}),
      ...(state === "pending" ? { loginomPending: true } : {}),
    },
  }
}

// One answer for a saved copy. None at all means that the card from before an undone save still stands.
function copyComparison(meta: Record<string, unknown>, owner: { sessionID: string; turnID: string }) {
  const review = Option.getOrUndefined(decodePackageReview(meta.packageCopyReview))
  if (review) return { loginomPackageChanges: { v: 1, ...owner, ...review } }
  const skipped = meta.packageCopyReview === undefined ? meta.loginomCopyReviewSkipped : "unreadable"
  if (meta.packageCopyUnchanged === true || skipped === "unchanged") return { loginomPackageUnchanged: true }
  if (meta.loginomCopyReviewDeferred === true) return { loginomCopyReviewDeferred: true }
  if (skipped !== undefined) return { loginomCopyReviewSkipped: decodeCopyReviewSkip(skipped) }
}

function oversized(text: string) {
  return text.split("\n").length > limits.lines || Buffer.byteLength(text, "utf8") > limits.bytes
}

// Where OpenCode keeps a truncated tool result, so its retention removes this one too.
async function retain(text: string) {
  const directory = join(Global.Path.data, "tool-output")
  const file = join(directory, "tool_" + Identifier.create(false))
  return mkdir(directory, { recursive: true })
    .then(() => writeFile(file, text))
    .then(
      () => file,
      () => undefined,
    )
}
