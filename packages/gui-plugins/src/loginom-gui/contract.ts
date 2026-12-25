import { WindowIdentity } from "@loginom-ai-agent/loginom-host/window-identity"
import { Contract, Ipc } from "@opencode/plugin/gui"
import { BuiltinContract } from "@opencode/plugin/gui/builtin"
import { Location } from "@opencode/schema/location"
import { Schema } from "effect"
import type { NodeContext } from "./node-context"
import type { Package } from "./package-model"

export type PackageConnectionIdentity = { readonly server: string; readonly key: string; readonly generation: number }

/** A package for an action: from Loginom, a file picked on this computer, or an `.lgp` attached to the composer by its server path. */
export type PackageInput =
  | RemotePackageSelection
  | { kind: "file"; file: File }
  | { kind: "path"; name: string; path: string; server: string }

export type RemotePackageSelection = {
  kind: "loginom"
  package: Package
  connection: PackageConnectionIdentity
}

export type PackageSelection = Extract<PackageInput, { kind: "file" }> | RemotePackageSelection

export type PackageAction = {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly acceptsFile?: boolean
  readonly chooseLocal?: () => void
  run(input: PackageInput): void
}

export const PackagePicker = Contract.define<
  {
    open(action: PackageAction): void
    pick(select: (input: PackageInput) => void, showPage: () => void): void
    register(action: PackageAction): () => void
  },
  "loginom-gui.package-picker"
>("loginom-gui.package-picker")

/** A ready request about one subject, sent by the message field as the person's own message. */
export type MessageRequest = {
  /** The id of the server whose field sends it (`ServerRef.id`). */
  readonly server: string
  /** The conversation that sends it. Without it, the next field shown on the server does. */
  readonly session?: string
  /** Every skill the request needs; a field without one of them does not send it. */
  readonly skills: readonly string[]
  readonly text: string
  /** The short line the chat shows instead. */
  readonly shown: string
}

/** What a dashboard needs: its own skill gives no access to Loginom, so nothing could open a package or a file. */
export const dashboardSkills = ["loginom-dashboard", "loginom-automation"] as const

/** Sends a request from anywhere in the window, such as a page without a message field. */
export const MessageRequests = BuiltinContract.define<
  { send(request: MessageRequest): void },
  "loginom-gui.builtin.message-requests"
>("loginom-gui.builtin.message-requests")

/** Node actions supply the originating conversation and a node from a verified package snapshot. */
export const LoginomNodeDraft = BuiltinContract.define<
  { attach(context: NodeContext): void },
  "loginom-gui.builtin.node-draft"
>("loginom-gui.builtin.node-draft")

export const reportName = "loginom-agent-diagnostics.json"

export const ReportSave = Ipc.define({
  id: "loginom-gui.diagnostics.save",
  methods: {
    write: {
      input: Schema.Struct({ title: Schema.String, content: Schema.String }),
      output: Schema.NullOr(Schema.String),
    },
  },
})

const Session = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))

export const WindowTarget = Schema.Struct({
  sessionID: Session,
  location: Location.Ref,
  identity: Schema.optionalKey(WindowIdentity),
})

export const Focus = Schema.Literals(["focused", "no-window", "starting", "taskbar", "manual", "workspace-unavailable"])

export const WindowFeedback = Schema.Struct({
  focus: Focus,
  layout: Schema.optional(Schema.Literals(["layout-unavailable", "split-incomplete"])),
})

export const LoginomWindow = Ipc.define({
  id: "loginom-gui.window",
  methods: {
    track: { input: Schema.Union([Session, Schema.Literal(false), Schema.Null]) },
    show: {
      input: Schema.Struct({ ...WindowTarget.fields, fromSessionID: Schema.optionalKey(Session) }),
      output: WindowFeedback,
    },
    // Brings forward the one application window that shows the conversation. False in every other window.
    front: { input: Session, output: Schema.Boolean },
  },
})

const NetworkLockInput = Schema.Union([
  Schema.Struct({
    mode: Schema.Literals(["online", "closed"]),
    /** With "closed": what the app connects to by itself for every employee of the computer. */
    loginom: Schema.optionalKey(Schema.String),
    models: Schema.optionalKey(
      Schema.Array(Schema.Struct({ address: Schema.String, ids: Schema.Array(Schema.String) })),
    ),
    /** More origins; the servers above need no entry here. */
    allowed: Schema.Array(Schema.String),
    /** Saves the same file where the person chooses, for other computers, and changes nothing on this one. */
    export: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({ unlock: Schema.Literal(true) }),
])

export type NetworkLockInput = typeof NetworkLockInput.Type

const NetworkLockResult = Schema.Union([
  Schema.Struct({ status: Schema.Literals(["done", "cancelled", "failed"]) }),
  Schema.Struct({ status: Schema.Literal("manual"), file: Schema.String, text: Schema.String }),
])

export type NetworkLockResult = typeof NetworkLockResult.Type

/** Desktop only: writes the administrator's network file after the system asked for the administrator's password. */
export const NetworkLock = Ipc.define({
  id: "loginom-gui.network-lock",
  methods: { apply: { input: NetworkLockInput, output: NetworkLockResult } },
})

/** Desktop only: closes the app as quitting does, with its question about unsaved packages, and starts it again. */
export const AppRestart = Ipc.define({ id: "loginom-gui.app-restart", methods: { restart: {} } })

const ProxyStatus = Schema.Literals(["none", "timeout", "failed", "unreachable", "socks-only"])

const ProxySetting = Schema.Struct({ enabled: Schema.Boolean, status: ProxyStatus })

export type SystemProxySetting = typeof ProxySetting.Type

export const SystemProxy = Ipc.define({
  id: "loginom-gui.system-proxy",
  state: ProxySetting,
  methods: {
    get: { output: ProxySetting },
    set: { input: Schema.Boolean },
  },
})

export const DashboardTarget = Schema.Struct({
  id: Schema.String,
  directory: Schema.String,
  nodeName: Schema.String,
  action: Schema.Literals(["create", "edit"]),
  notice: Schema.optional(Schema.Struct({ kind: Schema.String })),
})

export const DashboardLink = Schema.Union([Schema.Struct({ id: Schema.String, code: Schema.String }), DashboardTarget])

export const DashboardPreview = Ipc.define({
  id: "loginom-gui.dashboard",
  methods: {
    open: {
      input: Schema.Struct({ url: Schema.String }),
      output: Schema.Struct({ id: Schema.String }),
    },
    close: {
      input: Schema.Struct({ id: Schema.String }),
      output: Schema.Void,
    },
  },
})
