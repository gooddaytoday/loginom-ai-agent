// The parts of the SDK only the app's built-in plugins use, for workspace imports only: `tsconfig.build.json` leaves it
// out of `dist`, and `script/pack.ts` exports it as `null`. Public SDK modules never import it.

import type {
  FormAnswer,
  FormInfo,
  JsonValue,
  SessionMessageAssistant,
  SessionMessageAssistantTool,
} from "@opencode/client/promise"
import type { Schema } from "effect"
import type { OpenCodeClient, OpenCodeEvent, PermissionRequest, RpcCallOptions } from "@opencode/client/promise"
import type { Context } from "./context.js"
import {
  Contract,
  Registry,
  type Catalog,
  type Messages,
  type Persisted,
  type StoreDeclaration,
  type StoreFrom,
} from "./core.js"
import type {
  ComposerNote,
  Desktop,
  Layout,
  Locale,
  MountedSession,
  Screen,
  StorageScope,
  StoreOptions,
  Tabs,
} from "./host-apis.js"
import type { MainContext } from "./main.js"
import type { Command, IconName, Panel, PanelTab, SlotMap } from "./registries.js"
import { type Component, type JSX } from "solid-js"

/** Contracts shared only by the app's built-in plugins. */
export const BuiltinContract = {
  /**
   * Reserves a contract ID for built-in providers and consumers.
   * @param id - An ID in the owning plugin's `<plugin>.builtin.<name>` namespace.
   */
  define: <T, const Id extends `${string}.builtin.${string}`>(id: Id) => Contract.define<T, Id>(id),
  /**
   * Detects reserved IDs regardless of how the token was created.
   * @param id - The requested contract ID.
   */
  isReserved: (id: string) => id.includes(".builtin."),
}

/** Host capabilities for a built-in form in the provider dialog. */
export interface ProviderSetupProps {
  /** Client for the server whose provider profile the form edits. */
  readonly client: OpenCodeClient
  /** Location where the dialog was opened, or the server's default Location. */
  readonly location: RpcCallOptions["location"]
  /** Refreshes the catalog and selects a model after the form saves a provider. */
  readonly onConnected: (
    providerID: string,
    models: readonly string[],
    selected: string,
    signal: AbortSignal,
  ) => Promise<void>
}

/** A form that connects a provider not yet present in the integration catalog. */
export interface ProviderSetup {
  /** Stable identifier for the setup action. */
  readonly id: string
  /** Localized label for the action and dialog. */
  readonly title: string
  /** Reports whether to list this action first, initially and on changes until the dialog aborts the signal. */
  readonly preferFirst?: (
    client: () => OpenCodeClient,
    directory: string | undefined,
    signal: AbortSignal,
    report: (first: boolean) => void,
    listen: (handler: (event: OpenCodeEvent) => void) => VoidFunction,
  ) => Promise<void>
  /** Identifies configured providers to place alongside the action in Settings. */
  readonly matchesProvider?: (id: string) => boolean
  /** Change action for providers that own a profile entry. */
  readonly edit?: {
    /** Localized label for the button. */
    readonly title: string
    /** Opens the form of a connected provider, returning true once a person saved it. */
    readonly run: (
      client: OpenCodeClient,
      provider: {
        /** ID of the connected provider. */
        readonly id: string
        /** An administrator set the provider up, so only its key can change. */
        readonly keyOnly: boolean
      },
      directory: string | undefined,
    ) => Promise<boolean>
  }
  /** Removal action for providers that own a profile entry rather than just a credential. */
  readonly removal?: {
    /** Localized label for the removal button. */
    readonly title: string
    /** Runs confirmation and removal, returning true only when the server confirmed it. */
    readonly run: (
      client: OpenCodeClient,
      provider: {
        /** ID sent to the server. */
        readonly id: string
        /** Name shown in confirmation. */
        readonly name: string
      },
      directory: string | undefined,
      signal: AbortSignal,
    ) => Promise<boolean>
  }
  /** Renders the form inside the host's provider dialog. */
  readonly render: (props: ProviderSetupProps) => JSX.Element
}

/** Setup actions contributed by the app's built-in plugins. */
export const BuiltinProviderSetup = Registry.define<ProviderSetup>("builtin-provider-setup")

type BuiltinDeepLink = { readonly channel: string; readonly data: typeof Schema.Json.Type }

type DeepLinkListener = (data: BuiltinDeepLink["data"]) => void

const deepLinkListeners = new Map<string, DeepLinkListener>()

const pendingDeepLinks = new Map<string, BuiltinDeepLink["data"]>()

/**
 * Delivers opaque data in this Desktop renderer, retaining only the latest payload on an unsubscribed channel.
 * @param link - The destination channel and its JSON payload.
 */
export function deliverBuiltinDeepLink(link: BuiltinDeepLink) {
  const listener = deepLinkListeners.get(link.channel)

  if (listener) return listener(link.data)

  pendingDeepLinks.set(link.channel, link.data)
}

/**
 * Consumes a built-in channel's latest buffered link, then every live link.
 * @param channel - The channel the built-in owns.
 * @param listener - Decodes and handles each payload.
 * @returns Stops listening; later arrivals are buffered again.
 */
export function subscribeBuiltinDeepLinks(channel: string, listener: DeepLinkListener) {
  deepLinkListeners.set(channel, listener)
  const pending = pendingDeepLinks.get(channel)

  pendingDeepLinks.delete(channel)

  if (pending !== undefined) listener(pending)

  return () => {
    if (deepLinkListeners.get(channel) === listener) deepLinkListeners.delete(channel)
  }
}

/**
 * Runs fn when the main thread is idle (a short timeout where requestIdleCallback is missing, e.g. Safari). Load lazy
 * chunks this way from setup, so they are compiled before a session first opens.
 *
 * @param fn - The work to run.
 * @returns Cancels it if it has not run.
 *
 * @example
 * ```ts
 * const Page = lazy(() => import("./page"))
 * onCleanup(onIdle(() => void Page.preload()))
 * ```
 */
export function onIdle(fn: () => void) {
  if (typeof requestIdleCallback !== "undefined") {
    const id = requestIdleCallback(fn)

    return () => cancelIdleCallback(id)
  }

  const id = setTimeout(fn, 200)

  return () => clearTimeout(id)
}

/** The live state and display options of a tool call in the timeline. */
export interface ToolRendererProps {
  /** The call's identifier in the transcript, when rendered as a session tool row. */
  readonly id?: string
  /** The owning session's key, when rendered on a session route. */
  readonly sessionKey?: string
  /** The exact tool name in the transcript, even when the renderer registered a prefix. */
  readonly tool: string
  /** The registered display title, which can follow the window's locale. */
  readonly title: string
  /** The tool's input fields, including partial input while streaming. */
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- A renderer decodes the input for its own tool.
  readonly input: Readonly<Record<string, unknown>>
  /** Tool-specific data attached to this call. */
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- A renderer decodes the metadata for its own tool.
  readonly metadata: Readonly<Record<string, unknown>>
  /** True for the newest call of this tool in the current user turn; false for history or unknown identity. */
  readonly latest: boolean
  /** Identifies this call in the transcript. Omitted for displays outside a turn. */
  readonly call?: {
    /** The user message that anchors this turn. */
    readonly turnID: string
    /** The assistant message that owns the call. */
    readonly messageID: string
    /** The original tool call ID within the assistant message. */
    readonly toolCallID: string
  }
  /** The call's current status. */
  readonly status?: string
  /** Whether the timeline identified the call as stopped. Omitted when the timeline does not report stops. */
  readonly stopped?: boolean
  /** The output text, once available. */
  readonly output?: string
  /** Whether disclosure starts open. */
  readonly defaultOpen?: boolean
  /** The current disclosure state, if controlled by the timeline. */
  readonly open?: boolean
  /** Saves the user's disclosure choice in the timeline. */
  readonly onOpenChange?: (open: boolean) => void
}

/** A settled call and its display address in the conversation. */
export interface ToolProjectionCall {
  /** Opaque display key for this call in its containing message. */
  readonly key: string
  /** Original tool entry from the transcript. */
  readonly call: SessionMessageAssistantTool
}

/** A built-in plugin's renderer for one tool it owns. */
export interface ToolRenderer {
  /**
   * The exact tool name, or a namespace prefix ending in `*`. Native names are reserved.
   * The timeline picks an eligible exact renderer first, then the longest eligible matching prefix.
   */
  readonly tool: string
  /** A display title. Use a getter for a localized title. */
  readonly title: string
  /**
   * Changes the timeline presentation of calls selected by this renderer. Unlisted calls keep their original rows.
   * A null entry omits the row, while an object adds display-only metadata. The transcript stays intact.
   * Return edits keyed by the supplied projection keys. Tool call IDs can repeat in different messages.
   * @param calls - The renderer's settled calls in transcript order, within the current session.
   */
  project?(calls: readonly ToolProjectionCall[]): ReadonlyMap<string, Record<string, JsonValue> | null>
  /** Keep visible calls on their own rows, even when tool activity is grouped. */
  readonly separate?: boolean
  /**
   * Restricts this renderer to calls with matching data. Other calls use the usual renderer and grouping.
   * @param status - The call's current status.
   * @param metadata - The call's current metadata.
   * @param stopped - Whether the timeline identified the call as stopped, if available.
   */
  matches?(status: ToolRendererProps["status"], metadata: ToolRendererProps["metadata"], stopped?: boolean): boolean
  /**
   * Return true when the call metadata can explain a failure. The timeline otherwise uses its standard error card.
   * @param metadata - The metadata recorded on the failed tool call.
   */
  handlesFailure?(metadata: ToolRendererProps["metadata"]): boolean
  /**
   * Says in plain words what a call does. A host with a renderer that has this names no tool, thought or token.
   * `minor` marks a call that names a stretch of work only when nothing else does.
   * @param call - The call to describe.
   */
  activity?(call: {
    /** The tool's name. */
    tool: string
    /** The call's input, as far as it has arrived. */
    input: Readonly<Record<string, unknown>>
    /** The metadata the call has recorded. */
    metadata: Readonly<Record<string, unknown>>
    /** Whether the call has not settled yet. */
    running: boolean
  }):
    | {
        /** The words shown for the call. */
        text: string
        /** Set when the words name a stretch of work only if nothing else does. */
        minor?: true
        /** Set when a finished call has nothing to show on a row of its own. */
        quiet?: true
      }
    | undefined
  /**
   * Draws call notices above the timeline's standard error card while leaving its reason and controls intact.
   * If omitted or if rendering throws, the card appears on its own.
   * @param props - Live failed call data and the timeline's display options.
   */
  renderBeforeError?(props: ToolRendererProps): JSX.Element
  /**
   * Draws a call under the plugin context. The host shows its tool error card if this throws.
   * @param props - Live call data and the timeline's display options.
   */
  render(props: ToolRendererProps): JSX.Element
}

/**
 * The tool renderer registry for built-in plugins. Register once in setup; unloading the plugin withdraws the item.
 * @example
 * ```ts
 * ctx.add(ToolRenderer, { tool: "example_action", title: ctx.t("action"), separate: true, render })
 * ```
 */
export const ToolRenderer = Registry.define<ToolRenderer>("tool.renderer")

/** A task from the latest todo list recorded in a turn. */
export interface TurnTodo {
  /** The task text supplied by the agent. */
  readonly content: string
  /** The agent's recorded state: waiting, underway, done, or cancelled. */
  readonly status: "pending" | "in_progress" | "completed" | "cancelled"
}

/** A completed or active turn as seen by a timeline contribution. */
export type TurnPresentationInput = {
  /** The owning session key, matching `SessionRef.key`. */
  readonly sessionKey: string
  /** Assistant messages in transcript order. */
  readonly messages: readonly SessionMessageAssistant[]
} & (
  | {
      /** The agent is still working. */
      readonly phase: "working"
      /** The latest todo list in this turn, or an empty list before the agent sets it. */
      readonly todos: readonly TurnTodo[]
      /** The turn carries out the plan the conversation agreed on just before it. */
      readonly planned?: boolean
    }
  | {
      /** The turn is settled, including failure or interruption. */
      readonly phase: "completed"
      /** Elapsed milliseconds from the opening prompt to the last assistant message. */
      readonly durationMs: number
    }
)

/** The completed turn and its owning connection, available to a built-in footer. */
export type TurnPresentationFooterProps = {
  /** The owning server's host key, as accepted by `ctx.servers.get`. */
  readonly serverID: string
  /** The owning session's identifier on its server. */
  readonly sessionID: string
  /** The user message anchoring the footer at the end of the turn. */
  readonly messageID: string
  /** Delivered user inputs in order, from the opener through any corrections. */
  readonly promptIDs: readonly string[]
  /** The assistant messages currently loaded for the turn, in transcript order. */
  readonly messages: readonly SessionMessageAssistant[]
}

/** Localized content before the turn's activity or after its answer. */
export type TurnPresentationValue =
  | {
      /** Display an ordered plan without changing the live activity rows. */
      readonly kind: "plan"
      /** Accessible name of the ordered list. */
      readonly label: string
      /** Show the label as a heading and each finished or current task's state in words. */
      readonly titled?: boolean
      /** Tasks in display order. */
      readonly items: readonly {
        /** The task text to display. */
        readonly text: string
        /** An accessible description of the task's state. */
        readonly statusLabel: string
        /** Which of the completed, current, or upcoming markers to show. */
        readonly status: "completed" | "in_progress" | "pending"
      }[]
    }
  | {
      /** A disclosure button for the completed turn's activity rows. */
      readonly kind: "summary"
      /** The localized summary shown on the disclosure button, when there is activity to disclose. */
      readonly label?: string
      /** Optional component after the answer, mounted when the footer is in the visible timeline. */
      readonly footer?: Component<TurnPresentationFooterProps>
      /** Tool call IDs whose rows carry results and stay visible while activity is collapsed. */
      readonly visibleToolIDs?: readonly string[]
      /** Tool parts eligible to fold into the summary, including actions omitted from its label. */
      readonly summarizedParts: readonly {
        /** Assistant message that contains the tool part. */
        readonly messageID: string
        /** Tool part identifier within that assistant message. */
        readonly partID: string
      }[]
    }

/** Supplies optional plan and summary rows for a built-in plugin's turns. */
export interface TurnPresentation {
  /**
   * Describes a turn owned by this plugin. Return undefined to leave the timeline's presentation in place.
   * @param input - The turn's messages and state.
   */
  describe(input: TurnPresentationInput): TurnPresentationValue | undefined
}

/**
 * Registry for built-in turn presentations. The first contribution to describe a turn supplies its row.
 * @example
 * ```ts
 * ctx.add(TurnPresentation, { describe })
 * ```
 */
export const TurnPresentation = Registry.define<TurnPresentation>("turn.presentation")

/**
 * Registers a source key which the timeline reports when a model request used it. Only built-ins
 * can register keys. Omit the registration to keep that source out of the work summary.
 *
 * @example
 * ctx.add(TimelineInstructionSource, "api/team-instructions")
 */
export const TimelineInstructionSource = Registry.define<string>("timeline.instruction-source")

/**
 * Presentation and send check for a built-in plugin's structured composer notes, matched by the note's origin.
 * @example
 * ```ts
 * ctx.add(ComposerNoteHandler, { render: renderNote, check: verifyNote })
 * ```
 */
export const ComposerNoteHandler = Registry.define<{
  /**
   * Renders the draft chip. The fallback is the standard note card.
   * @param input - The note data and its removal action.
   */
  render(input: {
    /** The data stored with the note. */
    readonly data: string
    /** Removes the note from its draft. */
    readonly remove: () => void
  }): JSX.Element
  /**
   * Returns a message to block sending, or undefined to accept the note.
   * @param data - The data stored with the note.
   * @param session - The receiving conversation, if it already exists and is mounted.
   * @param signal - Aborts the check when its composer closes.
   */
  check(data: string, session: MountedSession | undefined, signal: AbortSignal): Promise<string | undefined>
  /**
   * Translates a server delivery rejection this plugin recognizes.
   * @param reason - The cancellation reason code returned by the server.
   */
  deliveryWarning?(reason: string): string | undefined
}>("composer.note")

/** Live question data and the host's draft and reply controls. */
export interface QuestionRendererProps {
  /** The open question and its server metadata. */
  readonly request: FormInfo
  /** Whether the host is settling a submitted reply. */
  readonly busy: boolean
  /** Text saved for this question while it remains open, including across dock remounts. */
  readonly draft: string
  /**
   * Updates the saved text.
   * @param text - The current text in the renderer's input.
   */
  setDraft(text: string): void
  /**
   * Submits the answer through the host's form controller.
   * @param answer - The answer keyed by form field.
   */
  reply(answer: FormAnswer): void
}

/** A built-in plugin's renderer for questions it recognizes. */
export interface QuestionRenderer {
  /**
   * Selects questions this plugin renders.
   * @param request - The open question as published by the server.
   */
  matches(request: FormInfo): boolean
  /**
   * Draws the question in the composer dock.
   * @param props - Live question data and the host's draft and reply controls.
   */
  render(props: QuestionRendererProps): JSX.Element
}

/** The registry of question renderers supplied by built-in plugins. */
export const QuestionRenderer = Registry.define<QuestionRenderer>("question.renderer")

/** A `Command` with the fields only built-ins set. */
export interface BuiltinCommand extends Command {
  /**
   * Published command id whose shortcut this command shares, e.g. `tab.close` for a command that closes a tab inside
   * its `scope`. The command takes that command's custom shortcut, or `bind` while it has none, and Settings >
   * Shortcuts lists only that command. Pair it with `scope`, so the shared shortcut reaches this command only there.
   */
  readonly follows?: string
  /** While disabled, keep typed invocations in the composer and display this reason below it. */
  readonly slashDisabledReason?: string
}

/**
 * The `Command` registry, with the fields only built-ins set. The host reads every command through it.
 *
 * @example
 * ```ts
 * ctx.add(BuiltinCommand, { id: "close", title: ctx.t("close"), follows: "tab.close", scope: SCOPE, run: close })
 * ```
 */
export const BuiltinCommand = Registry.define<BuiltinCommand>("command")

/** A `PanelTab` with the fields only built-ins set. */
export interface BuiltinPanelTab extends PanelTab {
  /**
   * Renders before the tabs in stored order. Opening it also stores it first and leaves the preview tab open, so
   * closing it selects the first remaining tab. Fallback selection takes a `first` tab after the regular tabs and
   * before a pinned tab.
   */
  readonly first?: boolean
  /** Stable DOM ids for the trigger and the tab panel. */
  readonly dom?: {
    /** The trigger's id. */
    readonly tab?: string
    /** The tab panel's id. */
    readonly panel?: string
  }
}

/** A `Panel` with the fields only built-ins set. */
export interface BuiltinPanel extends Panel {
  /**
   * Stored tab keys from before plugins (e.g. "review"), or from this plugin's earlier id, mapped to this panel's tab
   * ids. The host rewrites them once.
   */
  readonly legacy?: Readonly<Record<string, string>>
  /**
   * Lists the panel's tabs, as `Panel.list` does; a tab may set the built-in fields.
   *
   * @param input - A session getter, the constant owning screen and this call's stored tab ids.
   */
  list(input: Parameters<Panel["list"]>[0]): readonly BuiltinPanelTab[]
}

/**
 * The `Panel` registry, with the fields only built-ins set. The host reads every panel through it.
 *
 * @example
 * ```ts
 * ctx.add(BuiltinPanel, { id: "main", region: "side", legacy: { review: "main" }, list, render })
 * ```
 */
export const BuiltinPanel = Registry.define<BuiltinPanel>("panel")

/** Whether a conversation is idle, running, or waiting for input. */
export type NavigationActivity = "idle" | "running" | "input"

/** A visible project in the navigation. */
export type NavigationProject = {
  /** Stable project ID on the connected server. */
  id: string
  /** Canonical path on the server. */
  directory: string
  /** The project's display name. */
  title: string
  /** The project's own page is what the window shows. */
  pageOpen?: boolean
}

/** A conversation in the navigation, including those whose projects are hidden. */
export type NavigationSession = {
  /** Session ID on this server. */
  id: string
  /** The displayed session title. */
  title: string
  /** Canonical project path, or its own location when the project is not listed. */
  directory: string
  /** Whether the owning project is hidden from project lists. */
  hiddenProject: boolean
  /** Creation time in epoch milliseconds. */
  created: number
  /** Time of the last change in epoch milliseconds. */
  updated: number
  /** Whether this session is active in the shell. */
  active: boolean
  /** The current progress or input state. */
  activity: NavigationActivity
  /** Finished while the person was elsewhere and not opened since. */
  done?: boolean
}

type RegisterWorkspace = (input: { directory: string; hidden: boolean }) => Promise<void>

type ForgetWorkspace = (directory: string) => Promise<boolean>

/** Live inventory and actions offered to the active navigation contribution. */
export interface ShellNavigationInput {
  /** Visible projects used in this window's profile. */
  readonly projects: readonly NavigationProject[]
  /** Top-level conversations on this server. */
  readonly sessions: readonly NavigationSession[]
  /**
   * Load the newest conversations for one project independently of the shared inventory.
   *
   * @param projectID - The project's ID.
   * @param limit - Maximum number of conversations to add to the inventory.
   * @param signal - Cancels the request when this view no longer needs it.
   * @returns Whether more conversations are available on the server.
   */
  loadProjectSessions(projectID: string, limit: number, signal: AbortSignal): Promise<boolean>
  /**
   * Display names of all visible projects on the server, even if not used on this client.
   *
   * @param signal - Cancels the lookup when the user leaves or it times out.
   */
  projectNames(signal: AbortSignal): Promise<readonly string[]>
  /**
   * Register a named project and open its page.
   *
   * @param input - The directory and its display name.
   */
  createProject(input: {
    /** An existing directory the server can resolve. */
    directory: string
    /** The name to display, independently of the path. */
    name: string
    /** Cancels the action before opening the project. */
    signal: AbortSignal
    /** Whether to open the project on success. Defaults to true. */
    open?: boolean
  }): Promise<void>
  /**
   * Forget an unused project when its directory is empty or already gone.
   *
   * @param directory - The canonical project directory.
   * @param options - Restricts which project records can be forgotten.
   */
  forgetProject(directory: string, options?: {
    /** Restrict forgetting to hidden projects, such as private conversation workspaces. */
    hiddenOnly?: boolean
    /** Also withdraw the project from the visible project inventory. */
    withdraw?: boolean
  }): Promise<boolean>
  /**
   * Remove sessions after the shell's close checks for the entire list.
   *
   * @param ids - The root session IDs to remove.
   * @param callbacks - Validate each root before committing and report successful removals.
   * @returns Whether removal went ahead after the checks.
   */
  removeSessions?(ids: readonly string[], callbacks: {
    /**
     * Recheck a root and its descendants after the user has made their decisions.
     * @param id - The root about to be removed.
     */
    beforeRemove?(id: string): Promise<void>
    /**
     * Receives the root ID of a tree whose deletion succeeded.
     * @param id - The root that was removed.
     */
    onRemoved(id: string): void
  }): Promise<boolean>
  /**
   * Withdraw a removed session from the shell's inventory and open tabs.
   *
   * @param id - The removed session's ID.
   * @param directory - The location of the removed session.
   */
  sessionRemoved?(id: string, directory: string): void
  /**
   * Open an existing project's page.
   *
   * @param directory - The project's canonical directory.
   */
  openProject(directory: string): void
  /**
   * Start an unsent conversation in an existing project.
   *
   * @param directory - The project's canonical directory.
   */
  openDraft(directory: string): void
  /**
   * Open a session tab.
   *
   * @param id - Session ID from the inventory.
   */
  openSession(id: string): void
  /**
   * Set the status shown when the sidebar is closed.
   *
   * @param status - The aggregate activity.
   * @param label - Its accessible description.
   */
  announce(status: NavigationActivity, label: string): void
}

/** The shell actions that creating a project needs, also outside the navigation. */
export type NavigationProjectActions = Pick<ShellNavigationInput, "projectNames" | "createProject" | "forgetProject">

/** A project page can place the normal, unsent composer inside its own layout. */
export interface NavigationProjectPageInput {
  /** The project selected by the navigation. */
  readonly project: NavigationProject
  /**
   * Renders the project draft's composer.
   *
   * @param placeholder - The prompt shown before the user types.
   */
  composer(placeholder: string): JSX.Element
  /**
   * Lists this project's top-level sessions by creation time.
   *
   * @param limit - Number of sessions to return.
   * @param signal - Cancels the request when the page closes.
   */
  sessions(limit: number, signal: AbortSignal): Promise<readonly Pick<NavigationSession, "id" | "title">[]>
  /**
   * Opens a conversation displayed on the page.
   *
   * @param id - Conversation ID.
   */
  openSession(id: string): void
}

/** A built-in replacement for the local server's navigation and new-session workspace policy. */
export interface ShellNavigation {
  /** Label for the shell's new-session action. */
  readonly newSessionTitle: string
  /** The default shortcut for toggling the sidebar, if overridden. */
  readonly sidebarShortcut?: string
  /**
   * Render the navigation inside this contribution's boundary.
   *
   * @param input - Reactive inventory and shell actions.
   */
  render(input: ShellNavigationInput): JSX.Element
  /**
   * Optionally replace the draft layout when the user explicitly opens a project page.
   *
   * @param input - The selected project, its composer and history.
   */
  projectPage?(input: NavigationProjectPageInput): JSX.Element
  /**
   * Ask for a new project and create it without leaving the current page.
   *
   * @param actions - Registers the project and rolls it back.
   * @returns The project's directory, or nothing when the person changed their mind.
   */
  newProject?(actions: NavigationProjectActions): Promise<string | undefined>
  /**
   * Choose the directory the new draft opens in.
   *
   * @param input - Destination context and the ability to register a workspace.
   */
  draft(input: {
    /** The draft's stable identifier. */
    draftID: string
    /** Cancels opening this draft when its workspace times out. */
    signal: AbortSignal
    /** The selected directory, if the current route has one. */
    directory?: string
    /** Whether the selected project is hidden from inventories. */
    hidden: boolean
    /** Registers a workspace before the window opens it. */
    register: RegisterWorkspace
    /** Rolls back the failed hidden workspace and its empty directory together. */
    forget: ForgetWorkspace
  }): Promise<string>
  /**
   * Remove an unused private draft workspace; leave explicit project directories intact.
   *
   * @param input - The draft location and its server cleanup.
   */
  discardDraft(input: {
    /** Directory used by the draft that was closed or promoted. */
    directory: string
    /** Rolls back the draft workspace and its empty directory together. */
    forget(): Promise<boolean>
  }): Promise<void>
  /**
   * Provide optional workspace preparation instead of the normal worktree creation flow.
   *
   * @param input - The draft context and first prompt.
   */
  prepare(input: {
    /** Whether the draft project is hidden from inventories. */
    hidden: boolean
    /** The first prompt's plain text. */
    prompt: string
    /** Registers a workspace before a session starts there. */
    register: RegisterWorkspace
    /** Rolls back the failed hidden workspace and its empty directory together. */
    forget: ForgetWorkspace
  }):
    | (() => Promise<{
        /** The actual workspace for the new session. */
        directory: string
        /**
         * Release the prepared workspace when the attempt settles.
         *
         * @param keep - Whether a session was created and promoted there.
         */
        finish(keep: boolean): Promise<void>
      }>)
    | undefined
}

/**
 * The built-in registry for replacing the shell's local navigation.
 *
 * @example
 * ```ts
 * ctx.add(ShellNavigation, navigation)
 * ```
 */
export const ShellNavigation = Registry.define<ShellNavigation>("shell-navigation")

/** A top-level page at `/page/<plugin>/<id>`. */
export interface Page {
  /** Nonempty page id within this plugin, used as a route segment. */
  readonly id: string
  /** Label shown in app navigation. */
  readonly title: string
  /** Lists the page in app navigation, lowest `order` first. */
  readonly nav?: {
    /** Sort position in app navigation; defaults to zero. */
    readonly order?: number
    /** Icon before the label; without one, only the label shows. */
    readonly icon?: IconName
  }
  /** Renders the page inside the plugin's contribution boundary. */
  render(): JSX.Element
}

/**
 * The registry of top-level pages contributed by built-in plugins.
 *
 * @example
 * ```ts
 * ctx.add(Page, { id: "overview", title: ctx.t("overview"), nav: {}, render: () => <Overview /> })
 * ```
 */
export const Page = Registry.define<Page>("page")

/** A file a built-in plugin presents separately from the composer's standard attachments. */
export interface ComposerFileType {
  /** The MIME type stored with the draft's file reference. */
  readonly mime: string
  /**
   * Recognizes the file without opening it. The composer passes a matching file by path, not as inline media.
   * @param filename - The basename from the picker, file drop or clipboard.
   */
  matches(filename: string): boolean
}

/** The registry of file types claimed by built-in plugins in the composer. */
export const ComposerFileType = Registry.define<ComposerFileType>("composer-file-type")

/** The current draft and its file actions. Read draft and files reactively. */
export interface ComposerSlotInput {
  /** Opaque identity of this composer draft, stable across editor remounts and suitable as a WeakMap key. */
  readonly draft: object
  /** Whether the composer is starting a new session rather than continuing an existing one. */
  readonly isNewSession: boolean
  /** The id of the server that runs the draft (`ServerRef.id`); the `files` paths are on it, also for a new session. */
  readonly server: string
  /** Path attachments already available to this draft; excludes pending uploads and inline media. */
  readonly files: readonly {
    /** The attachment's identity in the draft. */
    readonly id: string
    /** The display name already stored with the attachment. */
    readonly filename: string
    /** The MIME type stored with the attachment. */
    readonly mime: string
    /** The attachment path on the server that runs the draft. */
    readonly path: string
  }[]
  /**
   * Opens the composer's standard attachment picker or attaches a file already selected by the user.
   * @param file - A local file selected in another picker, if any.
   */
  attach(file?: File): void
  /**
   * Removes a file from the current draft without touching the file itself.
   * @param id - The attachment's identity in the draft.
   */
  removeFile(id: string): void
  /** Returns focus to the current draft editor at its saved caret. */
  focusEditor(): void
  /**
   * Checks the current location's skill list; undefined while the list loads.
   * @param id - The skill's stable id.
   */
  hasSkill(id: string): boolean | undefined
  /**
   * Adds a request with a skill mention to the current draft without submitting it.
   * @param skill - The skill's stable id.
   * @param text - The request to add after the mention.
   * @param shown - A short line the chat shows instead, while the request is sent unchanged.
   */
  appendSkillPrompt(skill: string, text: string, shown?: string): void
  /**
   * Adds the request as `appendSkillPrompt` does and sends the draft as the person's own message would go: with the
   * model, effort, folder and permissions chosen here. A running turn is not steered: the request waits for it.
   * Nothing is sent while one of the skills is missing here.
   * @param skills - The skills' stable ids.
   * @param text - The request to send after the mentions.
   * @param shown - A short line the chat shows instead, when the person added nothing of their own.
   */
  sendSkillPrompt(skills: readonly string[], text: string, shown?: string): void
  /**
   * Sends what the slot shows beside the field, such as a selected package, with the person's next message. It is not
   * part of the draft: the field does not show it, and a command leaves without it. Call it while the slot renders; it
   * ends with the slot, and a later call replaces it.
   * @param read - Runs with the text of a message being sent. Returns nothing when the slot shows no subject.
   */
  accompany(
    read: (text: string) =>
      | {
          /** The subject for the model and the timeline. Leave it out when the text already names it. */
          note?: ComposerNote
          /** Runs once the message has left the field. */
          sent(): void
        }
      | undefined,
  ): void
  /**
   * Opens a built-in plugin page without submitting the draft.
   * @param plugin - The id of the built-in plugin that owns the page.
   * @param page - The id of that plugin's registered page.
   * @param query - Optional parameters understood by the destination page.
   */
  openPage(plugin: string, page: string, query?: URLSearchParams): void
}

/** The current composer and navigation available to an attachment menu entry. */
export interface ComposerAddInput extends Pick<ComposerSlotInput, "draft" | "isNewSession" | "attach"> {
  /**
   * Opens a registered page of the same plugin.
   *
   * @param id - ID of the contributed page.
   */
  openPage(id: string): void
}

/** An entry supplied by a built-in plugin to the composer attachment menu. */
export interface ComposerAddItem {
  /** Label shown in the menu. */
  readonly title: string
  /** Optional second line, shown where the menu has room for it. */
  readonly description?: string
  /** Optional icon shown beside the label. */
  readonly icon?: IconName
  /** Optional displayed keyboard shortcut. */
  readonly keys?: readonly string[]
  /** This item uses the host's attachment picker in place of the default attachment row. */
  readonly replacesAttachment?: boolean
  /**
   * Limits the item to composers where it is applicable. Items are shown by default.
   * @param input - The current draft and its actions.
   */
  when?(input: ComposerAddInput): boolean
  /**
   * Runs when the user picks the entry.
   *
   * @param input - The draft and its page navigation.
   */
  run(input: ComposerAddInput): void
}

/**
 * The registry of additional composer attachment menu entries for built-in plugins.
 *
 * @example
 * ```ts
 * ctx.add(ComposerAddItem, { title: "Open assets", run: ({ openPage }) => openPage("assets") })
 * ```
 */
export const ComposerAddItem = Registry.define<ComposerAddItem>("composer-add-item")

/** The transcript and navigation for the end of a settled turn. */
export interface TurnResultProps {
  /** The session that owns the turn. */
  readonly session: MountedSession
  /** The user message that started the turn. */
  readonly promptID: string
  /** Assistant messages associated with the prompt, in transcript order. */
  readonly messages: readonly SessionMessageAssistant[]
  /**
   * Reveals a tool call in the same timeline. Returns whether the call is in the timeline.
   * @param call - The owning assistant message ID and the original tool call ID within it.
   */
  revealTool(call: Pick<NonNullable<ToolRendererProps["call"]>, "messageID" | "toolCallID">): boolean
}

/** A built-in plugin's optional content under the last assistant row of a settled turn. */
export interface TurnResultRenderer {
  /**
   * Renders in the plugin's contribution boundary.
   * @param props - The settled turn's input.
   */
  render(props: TurnResultProps): JSX.Element
}

/** Registry of turn-result renderers. The host rejects registration from external plugins. */
export const TurnResultRenderer = Registry.define<TurnResultRenderer>("session.turn.result")

/** A conversation a user is about to close or delete. */
export interface SessionCloseTarget {
  /** The server that owns the conversation. */
  readonly server: string
  /** The id of the conversation on that server. */
  readonly sessionID: string
}

/** Decisions that apply before and after each checked conversation tree is removed. */
export interface SessionRemovalDecisions {
  /**
   * Applies decisions that must succeed before deleting this tree.
   * @param targets - The conversations in the tree about to be deleted.
   */
  beforeRemove?(targets: readonly SessionCloseTarget[]): Promise<boolean>
  /**
   * Applies decisions after confirmed deletion, independently of the confirmation dialog's lifetime.
   * @param targets - The conversations in the deleted tree.
   */
  afterRemove?(targets: readonly SessionCloseTarget[]): Promise<boolean>
}

/** Lets a built-in plugin ask for a decision before the shell closes or deletes a conversation. */
export interface BeforeSessionClose {
  /**
   * Returns false when this guard does not apply to a cascade on the target's server.
   * If omitted, App obtains a checked tree so the guard can inspect every descendant.
   * @param target - The root of the conversation subtree to delete.
   * @param signal - Aborts when the user cancels or the server check stops.
   */
  requiresTree?(target: SessionCloseTarget, signal: AbortSignal): Promise<boolean>

  /**
   * Collects decisions without changing the conversations. False vetoes the whole action. A returned function runs
   * only after every guard approves, and can report failure with false.
   * @param input - The conversations and the lifetime of the close attempt.
   */
  prepare(input: {
    /** All conversations affected by the action, including those outside the current route. */
    readonly targets: readonly SessionCloseTarget[]
    /** Aborts when the user cancels or after the attempt settles. */
    readonly signal: AbortSignal
  }): Promise<false | void | (() => Promise<boolean>)>

  /**
   * Collects all decisions for a deletion, then applies them to each tree in the indicated phase.
   * @param input - The conversations and the lifetime of the confirmation and pre-removal checks.
   */
  prepareRemoval?(input: Parameters<BeforeSessionClose["prepare"]>[0]): Promise<false | void | SessionRemovalDecisions>
}

/**
 * Registers a guard for user-initiated conversation closes and deletes.
 * @example
 * ```ts
 * ctx.add(BeforeSessionClose, { prepare: ({ targets, signal }) => prepareClose(targets, signal) })
 * ```
 */
export const BeforeSessionClose = Registry.define<BeforeSessionClose>("session.beforeClose")

/** The draft that the slots of the new session screen fill. */
export interface NewSessionSlotInput {
  /**
   * Keeps state for the lifetime of this draft tab, including when its route unmounts.
   * @param key - A stable, plugin-prefixed name for the state.
   * @param init - Creates the state on first access in this draft.
   */
  draftState<T>(key: string, init: () => T): T
  /** Whether the draft prompt contains any non-whitespace text. */
  hasPromptText(): boolean
  /**
   * Prefills the draft and tags its origin without submitting it.
   * @param text - The replacement text, leaving attachments in place.
   * @param origin - A plugin-prefixed identifier for the source of the text.
   */
  insertPrompt(text: string, origin: string): void
  /**
   * Listen for successful promotion of this draft. Returns a function that unregisters the listener.
   * @param listener - Receives the origin captured at submit time, if any.
   */
  onStarted(listener: (origin: string | undefined) => void): () => void
  /**
   * Top-level conversations on the draft's server, unordered. Undefined until the first load answers, so an empty
   * list means there really are none.
   */
  conversations(): readonly NavigationSession[] | undefined
  /**
   * Opens a conversation from `conversations`.
   *
   * @param id - Session ID from the list.
   */
  openSession(id: string): void
  /**
   * Sends the draft with `text` at its start, keeping what the user already typed and attached. Waits for `file` to
   * upload first; if the upload fails, the text stays in the field unsent.
   *
   * @param text - The task.
   * @param origin - A plugin-prefixed identifier for the source of the text.
   * @param file - A file to attach before sending.
   */
  start(text: string, origin: string, file?: File): void
  /** The skill this draft was opened to run; undefined for an ordinary draft. */
  skill():
    | {
        /** The skill to run. */
        readonly id: string
        /** The skill's name as shown to the user. */
        readonly name: string
      }
    | undefined
  /** Sends the draft as it stands, its skill and attachments included. */
  send(): void
  /** The server the draft talks to, as `ctx.servers` names it. */
  readonly server: string
  /** The directory the draft opens in, the location for server calls about it. */
  readonly directory: string
  /** The draft's attachments, in the order they were added. */
  files(): readonly {
    /** Tells apart two attachments with the same name. */
    readonly id: string
    /** The name the user attached. */
    readonly filename: string
    /** The absolute path on the server; undefined for a picture or PDF the model receives directly. */
    readonly path?: string
  }[]
}

/** The slots of `SlotMap`, and those only built-ins fill. */
export interface BuiltinSlotMap extends SlotMap {
  /** An extension below the last timeline row, tied to its owning session and route visibility. */
  readonly "session.timeline.end": {
    /** The timeline's owning session. */
    readonly session: SlotMap["session.header"]["session"]
    /** Whether the timeline's route is visible. */
    readonly active: boolean
    /** Whether the session currently has work in progress. */
    readonly busy: boolean
  }
  /** A passive status mark for the conversation in the sidebar or tab strip. */
  readonly "session.sidebar.status": {
    /** The connection key for the server that owns this row. */
    readonly server: string
    /** The conversation id, if the row represents an existing session. */
    readonly sessionID: string | undefined
    /** Whether the conversation currently has work in progress. */
    readonly busy: boolean
  }
  /** Controls immediately before the model selector in the conversation and draft composer. */
  readonly "composer.model.before": Record<string, never>
  /** Controls at the end of the window's content header. Empty contributions leave no header row. */
  readonly "window.header.end": Record<string, never>
  /** Content immediately below the conversation title bar. */
  readonly "session.header.below": Omit<SlotMap["session.header"], "compact">
  /** Content immediately above the editable prompt in normal mode. */
  readonly "composer.above": ComposerSlotInput
  /** Actions beside the session location on narrow screens, while the conversation is visible. */
  readonly "session.header.mobile": Pick<SlotMap["session.header"], "session" | "screen">
  /** Items after Copy branch name in the branch submenu. Only rendered for a named branch with an owning screen. */
  readonly "session.location.branch.menu": SlotMap["session.location.menu"]
  /** Items after the host's copy and reveal actions in the session directory's path submenu. Requires an owning screen. */
  readonly "session.location.path.menu": SlotMap["session.location.menu"]
  /**
   * Replaces the project menu's current location row; one contribution owns it. Without one the host shows a static
   * row.
   */
  readonly "session.location.workspace": SlotMap["session.location.menu"] & {
    /** The current worktree name, or the localized label for the local repository. */
    readonly label: string
    /** The location icon: monitor for the local repository, worktree for a worktree. */
    readonly icon: IconName
  }
  /** Replaces the wordmark above the draft composer. */
  readonly "session.new.heading": NewSessionSlotInput
  /** Replaces the empty normal-mode draft hint. */
  readonly "session.new.composer.placeholder": NewSessionSlotInput
  /** Replaces the project picker's label and moves the picker into the composer toolbar. */
  readonly "session.new.composer.project": {
    /** Display name of the selected project; omitted when the chat will start without a project. */
    readonly project?: string
  }
  /** Content below the draft composer and its location controls. */
  readonly "session.new.below": NewSessionSlotInput
}

/** A `Slot` that may also fill the slots only built-ins use. */
export type BuiltinSlot = {
  [At in keyof BuiltinSlotMap]: {
    /** The slot; see `BuiltinSlotMap`. */
    readonly at: At
    /** Slot contents render in ascending order. Defaults to 0. */
    readonly order?: number
    /**
     * Renders the content once; its own reactivity updates it.
     *
     * @param input - The slot's input.
     */
    render(input: BuiltinSlotMap[At]): JSX.Element
  }
}[keyof BuiltinSlotMap]

/**
 * The `Slot` registry, with the slots only built-ins fill. The host reads every slot through it.
 *
 * @example
 * ```ts
 * ctx.add(BuiltinSlot, { at: "session.location.workspace", render: (input) => <Row {...input} /> })
 * ```
 */
export const BuiltinSlot = Registry.define<BuiltinSlot>("slot")

/**
 * An older home of a built-in's window value, imported once into a store that has no value yet: a `StoreFrom` key, or
 * a part of a shared app key, chosen by `pick`. The older home keeps its copy until the store is removed; a key it
 * picks a part of stays for its other owners, while the store keeps a marker that blocks the import.
 *
 * @example
 * ```ts
 * BuiltinStore.global(Prefs, { projectExpanded: true }, {
 *   key: "settings.v3",
 *   pick: (value: { sessionSummary?: unknown } | null) => value?.sessionSummary,
 * })
 * ```
 */
export type BuiltinStoreFrom =
  | StoreFrom
  | {
      /** The raw stored key that holds the older value. */
      readonly key: string
      /**
       * For session scope: `key` is a global key (e.g. "layout") whose field `sessions` holds every session's
       * state by the host's session key. pick receives only this session's entry, or undefined.
       */
      readonly sessions?: string
      /**
       * Returns the part of the older JSON this store keeps, or undefined for none. The store decodes it as it decodes
       * a stored value (see `StoreDeclaration.schema`). With `pick`, the older key stays for its other owners.
       *
       * @param value - The older key's parsed JSON, or null when it is missing; with `sessions`, this session's entry
       *   or undefined.
       */
      // SAFETY: the older value is stored JSON with no schema of its own; the store decodes what pick returns.
      // oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns -- see SAFETY above
      pick(value: unknown): unknown
    }

/** A `StoreDeclaration` whose older homes may be parts of shared app keys. Build one with `BuiltinStore`. */
export interface BuiltinStoreDeclaration<
  S extends StoreDeclaration["schema"] = StoreDeclaration["schema"],
  Scope extends "global" | "session" = "global" | "session",
> extends StoreDeclaration<S, Scope> {
  /** Older homes the value is imported from once, in place of `from`. See `BuiltinStoreFrom`. */
  readonly builtinFrom?: BuiltinStoreFrom | readonly BuiltinStoreFrom[]
}

/**
 * Declares a built-in's window state, as `Store` does, with older homes that may be parts of shared app keys.
 *
 * @example
 * ```ts
 * stores: { seen: BuiltinStore.global(Seen, {}, "highlights.v1") }
 * ```
 */
export const BuiltinStore = {
  /**
   * One value for the app, as `Store.global`.
   *
   * @param schema - Decodes the stored JSON; an object schema.
   * @param initial - The value before anything is stored.
   * @param from - Older homes to import the value from once.
   */
  global: <S extends StoreDeclaration["schema"]>(
    schema: S,
    initial: NoInfer<S["Type"]>,
    from?: BuiltinStoreFrom | readonly BuiltinStoreFrom[],
  ): BuiltinStoreDeclaration<S, "global"> => ({ scope: "global", schema, initial, builtinFrom: from }),
  /**
   * One value per session, as `Store.session`.
   *
   * @param schema - Decodes the stored JSON; an object schema.
   * @param initial - The value before anything is stored.
   * @param from - Older homes to import the value from once; `{ key, sessions, pick }` reads one session's entry of a
   *   global key.
   */
  session: <S extends StoreDeclaration["schema"]>(
    schema: S,
    initial: NoInfer<S["Type"]>,
    from?: BuiltinStoreFrom | readonly BuiltinStoreFrom[],
  ): BuiltinStoreDeclaration<S, "session"> => ({ scope: "session", schema, initial, builtinFrom: from }),
}

/** What `BuiltinStorage.store` opens: `StoreOptions` whose older homes may be parts of shared app keys. */
export interface BuiltinStoreOptions<S extends Schema.ConstraintCodec<object, unknown>>
  extends Omit<StoreOptions<S>, "from"> {
  /** Older homes to import the value from once. See `BuiltinStoreFrom`. */
  readonly from?: BuiltinStoreFrom | readonly BuiltinStoreFrom[]
}

type WindowStorage = Context["storage"]

/** Window storage whose older homes may be parts of shared app keys. */
export interface BuiltinStorage extends WindowStorage {
  /**
   * Opens a store, as `Storage.store` does.
   *
   * @param key - The store's key in your namespace.
   * @param options - Its schema, initial value, scope and older homes.
   */
  store<S extends Schema.ConstraintCodec<object, unknown>>(
    key: string,
    options: BuiltinStoreOptions<S>,
  ): Persisted<S["Type"]>
  /**
   * Deletes the value, as `Storage.remove` does.
   *
   * @param key - The store's key in your namespace.
   * @param options - The store's scope and older homes.
   */
  remove(
    key: string,
    options?: {
      /** The store's scope. Defaults to `"global"`. */
      readonly scope?: StorageScope
      /** The store's `from`. */
      readonly from?: BuiltinStoreFrom | readonly BuiltinStoreFrom[]
    },
  ): void
}

/** `Desktop` with the abilities only built-ins use. */
export interface BuiltinDesktop extends Desktop {
  /**
   * Keeps the window focused for automation and debugging.
   *
   * @param enabled - Turns it on or off.
   */
  forceFocus(enabled: boolean): Promise<void>

  /**
   * Gets the local path of a file the user selected in this window, when the platform supports it.
   *
   * @param file - The file received from a picker or drop.
   * @returns The absolute path, or undefined for a file created in the renderer.
   */
  pathForFile?(file: File): string | undefined
}

/** Minimum viewport width in CSS pixels for the desktop session layout. */
export const SESSION_DESKTOP_MIN_WIDTH = 640

/** `Layout` with the abilities only built-ins use. */
export interface BuiltinLayout extends Layout {
  /**
   * Opens a draft with an optional skill trial. The named skill must exist on the selected server.
   *
   * @param input - The destination, prompt and optional skill to try.
   */
  draft(input: Parameters<Layout["draft"]>[0] & {
    /** Explicit skill to attach to the draft for the trial. */
    readonly skill?: {
      /** Stable skill ID on the selected server. */
      readonly id: string
      /** Skill name shown in the composer. */
      readonly name: string
      /** A short line the chat shows instead of the prefilled prompt, while it is sent unchanged. */
      readonly shown?: string
    }
  }): void
  /**
   * Runs an app command as the command palette does, e.g. `mcp.toggle` (the `/mcp` dialog). Does nothing when the
   * command is unavailable or disabled. App command ids are the app's own, not a plugin contract.
   *
   * @param id - The app command's id.
   */
  command(id: string): void
}

/** `Locale` with the abilities only built-ins use. */
export interface BuiltinLocale extends Locale {
  /**
   * Overrides the writing direction.
   *
   * @param direction - `ltr` or `rtl`.
   */
  setDirection(direction: "ltr" | "rtl"): void
}

/** A note with durable data that its built-in handler checks before sending. */
export type BuiltinComposerNote = ComposerNote & {
  /** The serialized data for the note's renderer and send check. */
  data: string
}

/** Tabs with navigation to an existing message in the session timeline. */
export interface BuiltinTabs extends Tabs {
  /**
   * Opens a session tab and can reveal a message in its timeline.
   *
   * @param session - The session's server and id.
   * @param options - How to open the tab.
   */
  open(
    session: Parameters<Tabs["open"]>[0],
    options?: {
      /** Also shows the tab and the session in it. */
      readonly focus?: boolean
      /** With focus, reveals this message in the session timeline. */
      readonly messageID?: string
      /** With focus, reports that the requested session could not be opened. */
      readonly onUnavailable?: () => void
    },
  ): void
}

/** Shortcuts to the app's persisted timeline detail presets. */
export interface BuiltinTimeline {
  /**
   * The effective two-mode display preference. Detailed and Everything expand details
   * and other presets and custom settings use compact renderer details.
   */
  detail(): "compact" | "detailed"
  /**
   * Sets the app's shared timeline preset for all sessions, persisted by the app.
   * @param mode - Compact or Detailed, as offered by the app's settings.
   */
  setDetail(mode: "compact" | "detailed"): void
}

/** The window context as the app's host builds it for every plugin, with the members only built-ins use. */
export interface BuiltinContext extends Context {
  /** Desktop-only abilities, `forceFocus` included; undefined on the web. */
  readonly desktop: BuiltinDesktop | undefined
  /** The interface language and its writing direction, which `setDirection` overrides. */
  readonly locale: BuiltinLocale
  /** The session layout, with `command`. */
  readonly layout: BuiltinLayout
  /** The app's route, with navigation to a built-in plugin's pages. */
  readonly router: Context["router"] & {
    /**
     * Opens a top-level page contributed by the calling plugin. Waits for the app interface to mount.
     *
     * @param id - The page's id within the plugin, as registered with `Page`.
     * @param query - Optional search parameters for this visit.
     */
    openPage(id: string, query?: URLSearchParams): void
  }
  /** The routed session's screen, with structured note attachment for built-ins. */
  readonly screen: Screen & {
    /**
     * Attaches a structured note to the current composer, when a session screen is mounted.
     *
     * @param note - The note to attach. The host assigns its origin to the caller's plugin id.
     */
    attachNote(note: BuiltinComposerNote): void
  }
  /** The app's tabs, with navigation to an existing message. */
  readonly tabs: BuiltinTabs
  /** Stores whose older homes may be parts of shared app keys. */
  readonly storage: BuiltinStorage
  /**
   * The current timeline detail preset. Use the app's saved setting for plugin tool details.
   * @example
   * ```ts
   * const timeline = builtinContext(ctx).timeline
   * timeline.setDetail(timeline.detail() === "compact" ? "detailed" : "compact")
   * ```
   */
  readonly timeline: BuiltinTimeline
}

/**
 * The members only built-ins use, on a window context from setup or `usePlugin()`.
 *
 * @param ctx - The plugin's context.
 * @returns The same object, typed with the built-in members.
 *
 * @example
 * ```ts
 * const locale = builtinContext(usePlugin()).locale
 * locale.setDirection(locale.direction() === "rtl" ? "ltr" : "rtl")
 * ```
 */
export function builtinContext(ctx: Context): BuiltinContext {
  // SAFETY: the app's window host attaches the built-in APIs to the built-in plugins that call this helper.
  return ctx as BuiltinContext
}

/**
 * An older home of a built-in's main store value, imported once while the store holds nothing. Where `from` takes a
 * list, it names several, newest first, and the first that holds a value is imported. The older home keeps its copy
 * until the store is removed.
 * - `{ settings, file? }`: a key of a desktop settings file, the app's own unless `file` names another.
 * - `{ state }`: a key of another main storage namespace.
 *
 * @example
 * ```ts
 * builtinMainContext(ctx).storage.store("keepScreenActive", {
 *   schema: Schema.Boolean,
 *   initial: false,
 *   from: { state: ["loginom-ai-agent.settings", "keepScreenActive"] },
 * })
 * ```
 */
export type MainStoreFrom =
  | {
      /** The key in the settings file, e.g. `ssh.servers`. */
      readonly settings: string
      /** Another settings file of the desktop app, e.g. `loginom-ai-agent.updater`. Defaults to the app's settings file. */
      readonly file?: string
    }
  | {
      /** The storage namespace and the key in it, e.g. `["loginom-ai-agent.settings", "keepScreenActive"]`. */
      readonly state: readonly [namespace: string, key: string]
    }

type MainStorage = MainContext["storage"]

/** Main storage with older homes a built-in's values are imported from once. */
export interface BuiltinMainStorage extends MainStorage {
  /**
   * Opens a store, as `Storage.store` does in main.
   *
   * @param key - The store's key in your namespace.
   * @param options - The store's options.
   */
  store<S extends Schema.ConstraintCodec<unknown, unknown>>(
    key: string,
    options: {
      /** Decodes the stored JSON; any schema. */
      readonly schema: S
      /** The value before anything is stored, and after `remove`. */
      readonly initial: S["Type"]
      /** Older homes to import the value from once, while the key holds nothing. See `MainStoreFrom`. */
      readonly from?: MainStoreFrom | readonly MainStoreFrom[]
    },
  ): Persisted<S["Type"], S["Type"]>
  /**
   * Deletes the value, so opening the key again reads its `initial`. Pass the store's `from`: every older home it names
   * is deleted too, so none is imported again.
   *
   * @param key - The store's key in your namespace.
   * @param options - The store's options.
   */
  remove(
    key: string,
    options?: {
      /** The store's `from`. */
      readonly from?: MainStoreFrom | readonly MainStoreFrom[]
    },
  ): void
}

/** The app process's lifetime. */
export interface Lifecycle {
  /**
   * Marks the app as quitting and disposes every plugin but the caller, then runs handoff (e.g. quitAndInstall) or
   * relaunches. The caller outlives shutdown until the handoff settles, and keeps running when it fails: the other
   * plugins start again, then the promise rejects, so the caller can retry at once. It also rejects when a restart is
   * already in progress or the app is quitting.
   *
   * @param handoff - Runs once the others are disposed; omit it to relaunch.
   *
   * @example
   * ```ts
   * await builtinMainContext(ctx).lifecycle.restart(() => updater.quitAndInstall())
   * ```
   */
  restart(handoff?: () => void | Promise<void>): Promise<void>
}

/** The main context as the desktop host builds it for every plugin, with the members only built-ins use. */
export interface BuiltinMainContext extends MainContext {
  /** Synchronous storage whose stores may import older homes. */
  readonly storage: BuiltinMainStorage
  /** Restarts the app, keeping this plugin through a handoff. */
  readonly lifecycle: Lifecycle
}

/**
 * The members only built-ins use, on a main context.
 *
 * @param ctx - The plugin's main context.
 * @returns The same object, typed with the built-in members.
 *
 * @example
 * ```ts
 * const lifecycle = builtinMainContext(ctx).lifecycle
 * ```
 */
export function builtinMainContext(ctx: MainContext): BuiltinMainContext {
  // SAFETY: the desktop host builds every main context as a `BuiltinMainContext` (it types the context it builds by
  // it), and built-ins run only in that host.
  return ctx as BuiltinMainContext
}

/**
 * A built-in's copy by locale: English inline, and other locales inline or as a loader the host calls when the user
 * picks that locale, so a built-in's translations load only when used. A loader that fails leaves English.
 *
 * @example
 * ```ts
 * i18n: builtinCatalog({ en, de: () => import("./i18n/de") })
 * ```
 */
export type BuiltinCatalog = {
  /** English, the source copy and the fallback for every key. */
  readonly en: Messages
} & {
  readonly [locale: string]:
    | Messages
    | (() => Promise<{
        /** The locale's messages. */
        readonly default: Messages
      }>)
}

/**
 * Declares a built-in's catalog with lazily loaded locales. Both hosts load a locale's loader when the user picks it;
 * a plugin bundle's catalog is checked to be inline.
 *
 * @param catalog - English inline, other locales inline or as loaders.
 * @returns The catalog, as `Plugin.define` takes it.
 */
export function builtinCatalog(catalog: BuiltinCatalog): Catalog {
  // SAFETY: both hosts read a catalog as `BuiltinCatalog` and call a locale's loader; only built-ins pass one.
  return catalog as Catalog
}

/** The pending request and its owning server, with a callback to close the prompt. */
export interface PermissionDockInput {
  /** The pending permission request, including the session that owns it. */
  readonly request: PermissionRequest
  /** The client connected to the server that owns the request. */
  readonly client: OpenCodeClient
  /** The workspace directory to use for location-scoped RPCs. */
  readonly directory: string
  /** Localized description, when the application recognizes the tool. */
  readonly description?: string
  /** Close the prompt after the server accepts the response or confirms the request has closed. */
  readonly confirm: () => void
}

/** Built-in plugins can replace the permission prompt in the composer. The first matching contribution is used. */
export const PermissionDock = Registry.define<{
  /** Local contribution id. */
  id: string
  /** Whether the plugin provides the prompt for this request. */
  matches: (request: PermissionRequest) => boolean
  /** Localized status announced in the timeline while the prompt is pending. */
  waiting: string
  /** Render the prompt with the supplied server and response callback. */
  render: (input: PermissionDockInput) => JSX.Element
}>("permission-dock")
