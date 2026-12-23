import type {
  FileDiffInfo,
  SessionInfo,
  SessionMessageAssistantTool,
  SessionMessageInfo,
  SessionStatus,
  ShellOutputInput,
  ShellOutputOutput,
} from "@opencode/client/promise"
import { createSimpleContext } from "@opencode/ui/context"
import { PreloadMultiFileDiffResult } from "@pierre/diffs/ssr"
import type { JSX } from "solid-js"
import type { ToolProps } from "../tools/tool-renderer"

export type SessionSummary = Pick<SessionInfo, "id" | "parentID" | "title" | "time">

type ProviderCatalog = {
  all: Map<string, { models: Record<string, { name: string }> }>
  default: {
    [key: string]: string
  }
  connected: Array<string>
}

type Data = {
  agent?: {
    name: string
    color?: string
  }[]
  provider?: ProviderCatalog
  session: SessionSummary[]
  session_status: {
    [sessionID: string]: SessionStatus
  }
  session_diff: {
    [sessionID: string]: FileDiffInfo[]
  }
  session_diff_preload?: {
    [sessionID: string]: PreloadMultiFileDiffResult<unknown, undefined>[]
  }
}

/** Names a finished turn by its Session and the user message that opened it. */
export type TurnDiffInput = { sessionID: string; from: string }

/** A turn's diff load as the host reports it; a turn not loaded yet reads as `loading`. */
export type TurnDiffState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly diffs: readonly FileDiffInfo[] }
  | { readonly status: "failed" }

/** The host's cache of the files each finished turn changed. */
export type TurnDiffSource = {
  state: (input: TurnDiffInput) => TurnDiffState
  /** Starts loading the turn's diffs, or retries a failed load; does nothing while loading or once loaded. */
  load: (input: TurnDiffInput) => void
}

export type NavigateToSessionFn = (sessionID: string) => void

export type SessionHrefFn = (sessionID: string) => string

export type ReadMediaUrlFn = (uri: string, mime: string, signal?: AbortSignal) => Promise<string | undefined>

export type PeekMediaUrlFn = (uri: string, mime: string) => string | undefined

/** A host-rendered tool card with its display title and a fallback supplied by the timeline. */
export type ToolRenderContribution = {
  readonly title: string
  handlesFailure?(metadata: NonNullable<ToolProps["metadata"]>): boolean
  renderBeforeError?(props: ToolProps, fallback: () => JSX.Element): JSX.Element
  render(props: ToolProps, fallback: () => JSX.Element): JSX.Element
}

export type ToolSeparation = {
  has(tool: string, status: ToolProps["status"], metadata: ToolProps["metadata"], stopped?: boolean): boolean
  /**
   * A call that says nothing to a person reading the timeline. A stretch of only such calls and thoughts takes no row;
   * one that says something keeps them inside. A host that has this shows no thoughts.
   */
  quiet?(call: SessionMessageAssistantTool): boolean
  /** Whether the agent gets past this failed call on its own, in the run still going or one that ended well. */
  retried?(metadata: Readonly<Record<string, unknown>>): "now" | "done" | undefined
}

/** Lookups scoped to the host that owns the session's contributed tools. */
export type ToolRenderers = {
  find(
    tool: string,
    status: ToolProps["status"],
    metadata: ToolProps["metadata"],
    stopped?: boolean,
  ): ToolRenderContribution | undefined
  separate(): ToolSeparation | undefined
  /**
   * Says in plain words what a call does. A host that has this names no tool, thought or token in the timeline.
   * `minor` marks a call that names a stretch of work only when nothing else does.
   */
  activity?(call: {
    tool: string
    input: Readonly<Record<string, unknown>>
    metadata: Readonly<Record<string, unknown>>
    running: boolean
  }): { text: string; minor?: true; quiet?: true } | undefined
  project?(messages: SessionMessageInfo[]): SessionMessageInfo[]
}

export const {
  use: useData,
  provider: DataProvider,
  context: DataContext,
} = createSimpleContext({
  name: "Data",
  init: (props: {
    data: Data
    directory: string
    sessionID?: string
    /** Whether message meta names the agent; the app follows its Show agent setting. Defaults to true. */
    agents?: boolean
    /** Whether the assistant copy control stays visible at rest; the app enables this on dev/local builds. */
    copyAlwaysVisible?: boolean
    shellRunning?: (id: string) => boolean
    shellOutput?: (input: ShellOutputInput) => Promise<ShellOutputOutput>
    turnDiff?: TurnDiffSource
    toolRenderers?: ToolRenderers
    readMedia?: ReadMediaUrlFn
    peekMedia?: PeekMediaUrlFn
    onNavigateToSession?: NavigateToSessionFn
    onSessionHref?: SessionHrefFn
    /** Whether `experimental.background_compaction` is on for this location; automatic compactions then show quietly. */
    backgroundCompaction?: boolean
    /** Hide the start divider once compaction has completed. */
    hideCompletedCompactionStart?: boolean
  }) => {
    return {
      get store() {
        return props.data
      },
      get directory() {
        return props.directory
      },
      get sessionID() {
        return props.sessionID
      },
      get agents() {
        return props.agents ?? true
      },
      get copyAlwaysVisible() {
        return props.copyAlwaysVisible === true
      },
      get backgroundCompaction() {
        return props.backgroundCompaction === true
      },
      get hideCompletedCompactionStart() {
        return props.hideCompletedCompactionStart === true
      },
      navigateToSession: props.onNavigateToSession,
      sessionHref: props.onSessionHref,
      shellRunning: props.shellRunning,
      shellOutput: props.shellOutput,
      get turnDiff() {
        return props.turnDiff
      },
      toolRenderers: props.toolRenderers,
      readMedia: props.readMedia,
      peekMedia: props.peekMedia,
    }
  },
})
