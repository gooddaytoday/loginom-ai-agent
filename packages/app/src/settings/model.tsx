import { produce, reconcile, unwrap } from "solid-js/store"
import { createEffect, createMemo, createSignal } from "solid-js"
import { createMediaQuery } from "@solid-primitives/media"
import { Effect, Option, Predicate, Schema, SchemaGetter } from "effect"
import { createSimpleContext } from "@opencode/ui/context"
import { setNewIcons } from "@opencode/ui/icon"
import { timelinePresets, type TimelineCategory, type TimelineDetail } from "@opencode/session-ui/timeline/detail"
import { persisted } from "@/runtime/persistence/storage"
import { Persistence } from "@/runtime/persistence/schema"
import { usePlatform } from "@/runtime/platform/platform"
import { ScopedKey, type ServerScope } from "@/runtime/server/scope"
import { permissionAutoApproveEnabled } from "./pages"
import { isHiddenSetting } from "./route"

export type Settings = typeof settingsSchema.Type

export type WorkspaceDefaultDestination = Settings["workspaces"]["defaultDestination"]

export type WorkspaceLastUsed = Settings["workspaces"]["lastUsed"][string]

export type FollowUpBehavior = Settings["general"]["followUpBehavior"]

export type BackgroundActivity = Settings["general"]["backgroundActivity"]

export type TimelineWidth = Settings["general"]["timelineWidth"]

export type SidebarOrganize = Settings["general"]["sidebarOrganize"]

export type TabLayout = Settings["appearance"]["tabLayout"]

export type ReduceMotion = Settings["appearance"]["reduceMotion"]

export type NotificationSettings = Settings["notifications"]

export type SoundSettings = Settings["sounds"]

// Names a project for per-project settings: project IDs are only unique within one server.
export function projectSettingsKey(scope: ServerScope, projectID: string | undefined) {
  return projectID ? ScopedKey.from(scope, projectID) : undefined
}

export const monoDefault = "IBM Plex Mono"

export const sansDefault = "Source Sans Pro"

export const terminalDefault = "JetBrainsMono Nerd Font Mono"

const monoFallback =
  '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace'

const sansFallback =
  '"Source Sans Pro", "Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'

const terminalFallback =
  '"JetBrainsMono Nerd Font Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace'

const monoBase = monoFallback

const sansBase = sansFallback

const terminalBase = terminalFallback

function input(font: string | undefined) {
  return font ?? ""
}

function family(font: string) {
  if (/^[\w-]+$/.test(font)) return font

  return `"${font.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
}

function stack(font: string | undefined, base: string) {
  const value = font?.trim() ?? ""

  if (!value) return base

  return `${family(value)}, ${base}`
}

export function monoInput(font: string | undefined) {
  return input(font)
}

export function sansInput(font: string | undefined) {
  return input(font)
}

export function monoFontFamily(font: string | undefined) {
  return stack(font, monoBase)
}

export function sansFontFamily(font: string | undefined) {
  return stack(font, sansBase)
}

export function terminalInput(font: string | undefined) {
  return input(font)
}

export function terminalFontFamily(font: string | undefined) {
  return stack(font, terminalBase)
}

const placementSchema = Schema.Literals(["separate", "grouped", "hidden"])

const detailsSchema = Schema.Literals(["collapsed", "expanded"])

const activitySchema = Persistence.struct({ placement: placementSchema, details: detailsSchema })

const placementOnlySchema = Persistence.struct({ placement: placementSchema })

const generalSchema = Persistence.struct({
  // Retired preferences without readers; kept so stored values still decode and round-trip.
  autoSave: Persistence.optional(Schema.Boolean),
  showFileTree: Persistence.optional(Schema.Boolean),
  showTurnNavigator: Persistence.optional(Schema.Boolean),
  // Owned by the updater plugin, which copies it out once; kept so settings rewrites cannot drop it first.
  releaseNotes: Persistence.optional(Schema.Boolean),
  showNavigation: Persistence.optional(Schema.Boolean),
  showSearch: Persistence.optional(Schema.Boolean),
  showTerminal: Persistence.optional(Schema.Boolean),
  timelineDetail: Persistence.struct({
    shell: activitySchema,
    edit: activitySchema,
    thinking: activitySchema,
    subagents: placementOnlySchema,
    notices: placementOnlySchema,
    tools: placementOnlySchema,
    commentary: placementOnlySchema,
  }),
  showCustomAgents: Schema.Boolean,
  showTurnDiffs: Schema.Boolean,
  backgroundActivity: Schema.Literals(["off", "left", "center", "right"]),
  timelineWidth: Schema.Literals(["focused", "comfortable", "wide"]),
  // The "New icons" design experiment, off until it ships.
  newIcons: Schema.Boolean,
  // The "Fold long messages" experiment, off until it ships.
  foldUserMessages: Schema.Boolean,
  // The redesigned keyboard-first question dock, off until it ships.
  newQuestionUI: Schema.Boolean,
  // The redesigned session timeline, off until it ships.
  newTimeline: Persistence.optional(Schema.Boolean),
  sidebarOrganize: Schema.Literals(["projects", "list", "customize", "recent"]),
  mobileTitlebarPosition: Schema.Literals(["top", "bottom"]),
  // Owned by the review plugin, which copies it out once; kept so settings rewrites cannot drop it first.
  mobileDiffWrap: Persistence.optional(Schema.Boolean),
  followUpBehavior: Schema.Literals(["queue", "steer"]),
})

const appearanceSchema = Persistence.struct({
  fontSize: Schema.Number,
  mono: Schema.String,
  sans: Schema.String,
  terminal: Schema.String,
  // "inbox" is experimental: the vertical layout with a server-wide session inbox in place of tabs.
  tabLayout: Schema.Literals(["horizontal", "vertical", "inbox"]),
  sidebarOpen: Persistence.optional(Schema.Boolean),
  reduceMotion: Schema.Literals(["system", "on", "off"]),
})

const permissionsSchema = Persistence.struct({
  // The default for every project.
  autoApprove: Schema.Boolean,
  // Projects that override the default, keyed by server scope and project ID. Absent projects use the default.
  autoApproveProjects: Persistence.record(
    Schema.Boolean.pipe(Schema.catchDecoding(() => Effect.succeed(Option.none()))),
  ),
})

const workspacesSchema = Persistence.struct({
  defaultDestination: Schema.Literals(["last-used", "local", "new"]),
  lastUsed: Persistence.record(
    Schema.Literals(["local", "workspace"]).pipe(Schema.catchDecoding(() => Effect.succeed(Option.none()))),
  ),
})

const notificationsSchema = Persistence.struct({
  turnFinished: Schema.Boolean,
  decision: Schema.Boolean,
  errors: Schema.Boolean,
})

const soundsSchema = Persistence.struct({
  agentEnabled: Schema.Boolean,
  agent: Schema.String,
  permissionsEnabled: Schema.Boolean,
  permissions: Schema.String,
  questionsEnabled: Schema.Boolean,
  questions: Schema.String,
  errorsEnabled: Schema.Boolean,
  errors: Schema.String,
  interfaceEnabled: Schema.optional(Schema.Boolean),
})

export const settingsSchema = Persistence.struct({
  general: generalSchema,
  // Owned by the details plugin, which copies it out once; kept so settings rewrites cannot drop it first.
  sessionSummary: Schema.optional(
    Persistence.struct({ projectExpanded: Schema.Boolean, serverExpanded: Schema.Boolean }),
  ),
  appearance: appearanceSchema,
  keybinds: Persistence.record(Schema.String.pipe(Schema.catchDecoding(() => Effect.succeed(Option.none())))),
  permissions: permissionsSchema,
  workspaces: workspacesSchema,
  notifications: notificationsSchema,
  sounds: soundsSchema,
})

function storedTimelineCategory(category: TimelineCategory) {
  return Persistence.optional(
    Schema.Union([
      Persistence.legacy({
        placement: Persistence.optional(placementSchema),
        details: Persistence.optional(detailsSchema),
      }),
      Schema.Literals(["expanded", "collapsed", "hidden", "visible"]),
    ]).pipe(
      Schema.decode({
        decode: SchemaGetter.transform((value) => {
          if (!Predicate.isString(value)) return value

          return {
            placement:
              value === "hidden"
                ? "hidden"
                : category === "subagents"
                  ? "separate"
                  : category === "tools"
                    ? "grouped"
                    : value === "expanded"
                      ? "separate"
                      : value === "collapsed"
                        ? "grouped"
                        : undefined,
            details: value === "expanded" ? "expanded" : "collapsed",
          }
        }),
        encode: SchemaGetter.passthrough(),
      }),
    ),
  )
}

function legacyTimelineActivity(value: boolean | "hidden" | "compact" | "full" | null | undefined) {
  if (value === undefined || value === null) return
  const expanded = value === true || value === "full"

  return {
    placement: value === "hidden" ? "hidden" : expanded ? "separate" : "grouped",
    details: expanded ? "expanded" : "collapsed",
  } as const
}

export const settingsPersistence = Persistence.migrate(
  settingsSchema,
  Persistence.legacy({
    general: Persistence.optional(
      Persistence.legacy({
        // Keep invalid explicit values distinct from absent values so legacy preferences cannot replace them.
        timelineDetail: Schema.optional(
          Schema.NullOr(
            Persistence.legacy({
              shell: storedTimelineCategory("shell"),
              edit: storedTimelineCategory("edit"),
              thinking: storedTimelineCategory("thinking"),
              subagents: storedTimelineCategory("subagents"),
              notices: storedTimelineCategory("notices"),
              tools: storedTimelineCategory("tools"),
            }),
          ),
        ).pipe(Schema.catchDecoding(() => Effect.succeed(Option.some(null)))),
        reasoningMode: Schema.optional(Schema.NullOr(Schema.Literals(["hidden", "compact", "full"]))).pipe(
          Schema.catchDecoding(() => Effect.succeed(Option.some(null))),
        ),
        showReasoningSummaries: Persistence.optional(Schema.Boolean),
        shellToolPartsExpanded: Persistence.optional(Schema.Boolean),
        editToolPartsExpanded: Persistence.optional(Schema.Boolean),
      }),
    ),
    notifications: Persistence.optional(
      Persistence.legacy({
        turnFinished: Persistence.optional(Schema.Boolean),
        decision: Persistence.optional(Schema.Boolean),
        agent: Persistence.optional(Schema.Boolean),
        permissions: Persistence.optional(Schema.Boolean),
        questions: Persistence.optional(Schema.Boolean),
      }),
    ),
  }).pipe(
    Schema.decode({
      decode: SchemaGetter.transform((value) => {
        const general = value.general
        const notifications = value.notifications

        return {
          ...value,
          ...(general &&
            general.timelineDetail === undefined && {
              general: {
                ...general,
                timelineDetail: {
                  shell: legacyTimelineActivity(general.shellToolPartsExpanded),
                  edit: legacyTimelineActivity(general.editToolPartsExpanded),
                  thinking: legacyTimelineActivity(
                    general.reasoningMode === undefined ? general.showReasoningSummaries : general.reasoningMode,
                  ),
                },
              },
            }),
          ...(notifications && {
            notifications: {
              ...notifications,
              turnFinished: notifications.turnFinished ?? notifications.agent,
              // Preserve an opt-out from either category when combining the old switches.
              decision:
                notifications.decision ??
                (notifications.permissions === false ? false : (notifications.questions ?? notifications.permissions)),
            },
          }),
        }
      }),
      encode: SchemaGetter.transform((value) => value),
    }),
  ),
)

export const defaultSettings: Settings = {
  general: {
    timelineDetail: { ...timelinePresets[2].value },
    showCustomAgents: false,
    showTurnDiffs: false,
    backgroundActivity: "left",
    timelineWidth: "comfortable",
    newIcons: false,
    foldUserMessages: false,
    newQuestionUI: false,
    sidebarOrganize: "list",
    mobileTitlebarPosition: "top",
    followUpBehavior: "steer",
  },
  appearance: { fontSize: 14, mono: "", sans: "", terminal: "", tabLayout: "horizontal", reduceMotion: "system" },
  keybinds: {},
  permissions: { autoApprove: false, autoApproveProjects: {} },
  workspaces: { defaultDestination: "last-used", lastUsed: {} },
  notifications: { turnFinished: true, decision: true, errors: false },
  sounds: {
    agentEnabled: true,
    agent: "staplebops-01",
    permissionsEnabled: true,
    permissions: "staplebops-02",
    questionsEnabled: true,
    questions: "staplebops-05",
    errorsEnabled: true,
    errors: "nope-03",
    interfaceEnabled: true,
  },
}

/** The switches of the sounds that tell about the agent, and the one of the app's own effects. */
const messageSounds = ["agentEnabled", "permissionsEnabled", "questionsEnabled", "errorsEnabled"] as const

const soundSwitches = [...messageSounds, "interfaceEnabled"] as const

function withFallback<T>(read: () => T | undefined, fallback: T) {
  return createMemo(() => read() ?? fallback)
}

/** Only local/dev desktop builds offer the Recent side-tab organization. */
export function recentSessionsAvailable(platform: "web" | "desktop", channel: ImportMetaEnv["VITE_OPENCODE_CHANNEL"]) {
  return platform === "desktop" && (channel === "local" || channel === "dev")
}

export const {
  use: useSettings,
  provider: SettingsProvider,
  context: SettingsModelContext,
} = createSimpleContext({
  name: "Settings",
  gate: false,
  init: () => {
    const [store, setStore, , ready] = persisted({ key: "settings.v3" }, settingsPersistence, defaultSettings)

    const [product, setProduct] = createSignal(false)

    // Whether this window shows the setting; the product hides some of OpenCode's.
    const offers = (id: string) => !product() || !isHiddenSetting(id)

    // A value saved for a setting this window hides is not used: nobody could change it back.
    const offered = <T,>(id: string, read: () => T | undefined, fallback: T) =>
      withFallback(() => (offers(id) ? read() : undefined), fallback)

    const [sidebarRoom, setRoom] = createSignal(true)
    const [sidebarNarrow, setSidebarNarrow] = createSignal(false)

    const sidebarOrganizeOptions: SidebarOrganize[] = recentSessionsAvailable(
      usePlatform().platform,
      import.meta.env.VITE_OPENCODE_CHANNEL,
    )
      ? ["list", "projects", "customize", "recent"]
      : ["list", "projects", "customize"]

    const showCustomAgents = offered(
      "settings-show-custom-agents",
      () => store.general?.showCustomAgents,
      defaultSettings.general.showCustomAgents,
    )

    const font = offered("settings-code-font", () => store.appearance?.mono, defaultSettings.appearance.mono)

    createEffect(() => {
      if (typeof document === "undefined") return
      const root = document.documentElement
      const mono = monoFontFamily(font())
      root.style.setProperty("--font-family-mono", mono)
      root.style.setProperty("--font-family-sans", sansFontFamily(store.appearance?.sans))
      // Inline code can first appear during history backfill. Load its selected
      // face with the shell so that font discovery does not resize that mount.
      void document.fonts?.load(`440 13px ${mono}`).catch(() => undefined)
    })

    const newIcons = withFallback(() => store.general?.newIcons, defaultSettings.general.newIcons)
    createEffect(() => setNewIcons(newIcons()))

    const reduceMotion = withFallback(() => store.appearance?.reduceMotion, defaultSettings.appearance.reduceMotion)
    const systemReducedMotion = createMediaQuery("(prefers-reduced-motion: reduce)")

    // Motion styles key off this attribute instead of the media query so the setting can override the system.
    createEffect(() => {
      if (typeof document === "undefined") return
      const reduce = reduceMotion() === "system" ? systemReducedMotion() : reduceMotion() === "on"
      document.documentElement.dataset.motion = reduce ? "reduce" : "full"
    })

    const timelineWidth = withFallback(() => store.general?.timelineWidth, defaultSettings.general.timelineWidth)

    // The session column's width token keys off this attribute, so every surface sharing it follows the setting.
    createEffect(() => {
      if (typeof document === "undefined") return
      document.documentElement.dataset.timelineWidth = timelineWidth()
    })

    const turnFinished = withFallback(
      () => store.notifications?.turnFinished,
      defaultSettings.notifications.turnFinished,
    )

    const soundEnabled = createMemo(() =>
      messageSounds.some((key) => store.sounds?.[key] ?? defaultSettings.sounds[key]),
    )

    const autoApproveDefault = withFallback(
      () => store.permissions?.autoApprove,
      defaultSettings.permissions.autoApprove,
    )

    // A project's explicit choice, or undefined when it uses the default.
    const autoApproveOverride = (project: ScopedKey | undefined) =>
      project ? store.permissions?.autoApproveProjects?.[project] : undefined

    return {
      ready,
      get current() {
        return store
      },
      /** Whether this is the product's window, which has its own navigation and fewer settings. */
      product,
      setProduct,
      offers,
      general: {
        timelineDetail: withFallback(() => store.general?.timelineDetail, defaultSettings.general.timelineDetail),
        setTimelineDetail(value: TimelineDetail) {
          setStore("general", "timelineDetail", structuredClone(unwrap(value)))
        },
        showCustomAgents,
        setShowCustomAgents(value: boolean) {
          setStore("general", "showCustomAgents", value)
        },
        showTurnDiffs: offered(
          "settings-show-turn-diffs",
          () => store.general?.showTurnDiffs,
          defaultSettings.general.showTurnDiffs,
        ),
        setShowTurnDiffs(value: boolean) {
          setStore("general", "showTurnDiffs", value)
        },
        backgroundActivity: offered(
          "settings-background-activity",
          () => store.general?.backgroundActivity,
          defaultSettings.general.backgroundActivity,
        ),
        setBackgroundActivity(value: BackgroundActivity) {
          setStore("general", "backgroundActivity", value)
        },
        timelineWidth,
        setTimelineWidth(value: TimelineWidth) {
          setStore("general", "timelineWidth", value)
        },
        newIcons,
        setNewIcons(value: boolean) {
          setStore("general", "newIcons", value)
        },
        foldUserMessages: withFallback(() => store.general?.foldUserMessages, defaultSettings.general.foldUserMessages),
        setFoldUserMessages(value: boolean) {
          setStore("general", "foldUserMessages", value)
        },
        newTimeline: withFallback(() => store.general?.newTimeline, false),
        setNewTimeline(value: boolean) {
          setStore("general", "newTimeline", value)
        },
        newQuestionUI: withFallback(() => store.general?.newQuestionUI, defaultSettings.general.newQuestionUI),
        setNewQuestionUI(value: boolean) {
          setStore("general", "newQuestionUI", value)
        },
        sidebarOrganizeOptions,
        sidebarOrganize: createMemo(() => {
          const value = store.general?.sidebarOrganize

          return sidebarOrganizeOptions.includes(value) ? value : defaultSettings.general.sidebarOrganize
        }),
        setSidebarOrganize(value: SidebarOrganize) {
          setStore("general", "sidebarOrganize", value)
        },
        mobileTitlebarPosition: withFallback(
          () => store.general?.mobileTitlebarPosition,
          defaultSettings.general.mobileTitlebarPosition,
        ),
        setMobileTitlebarPosition(value: "top" | "bottom") {
          setStore("general", "mobileTitlebarPosition", value)
        },
        followUpBehavior: offered(
          "settings-follow-up-behavior",
          () => store.general?.followUpBehavior,
          defaultSettings.general.followUpBehavior,
        ),
        setFollowUpBehavior(value: FollowUpBehavior) {
          setStore("general", "followUpBehavior", value)
        },
      },
      visibility: {
        customAgents: showCustomAgents,
      },
      appearance: {
        fontSize: withFallback(() => store.appearance?.fontSize, defaultSettings.appearance.fontSize),
        setFontSize(value: number) {
          setStore("appearance", "fontSize", value)
        },
        font,
        setFont(value: string) {
          setStore("appearance", "mono", value.trim() ? value : "")
        },
        uiFont: withFallback(() => store.appearance?.sans, defaultSettings.appearance.sans),
        setUIFont(value: string) {
          setStore("appearance", "sans", value.trim() ? value : "")
        },
        terminalFont: offered(
          "settings-terminal-font",
          () => store.appearance?.terminal,
          defaultSettings.appearance.terminal,
        ),
        setTerminalFont(value: string) {
          setStore("appearance", "terminal", value.trim() ? value : "")
        },
        tabLayout: withFallback(() => store.appearance?.tabLayout, defaultSettings.appearance.tabLayout),
        setTabLayout(value: TabLayout) {
          setStore("appearance", "tabLayout", value)
        },
        // A window too narrow for both keeps its own answer, closed until asked, so the saved one returns with the room.
        sidebarOpen: () => (sidebarRoom() ? (store.appearance?.sidebarOpen ?? true) : sidebarNarrow()),
        setSidebarOpen(value: boolean) {
          if (sidebarRoom()) setStore("appearance", "sidebarOpen", value)
          else setSidebarNarrow(value)
        },
        setSidebarRoom(value: boolean) {
          if (value === sidebarRoom()) return
          setSidebarNarrow(false)
          setRoom(value)
        },
        reduceMotion,
        setReduceMotion(value: ReduceMotion) {
          setStore("appearance", "reduceMotion", value)
        },
      },
      keybinds: {
        get: (action: string) => (offers(action) ? store.keybinds?.[action] : undefined),
        set(action: string, keybind: string) {
          setStore("keybinds", action, keybind)
        },
        reset(action: string) {
          // A returned object would merge into the stored one, keeping the key; delete it on the store itself.
          setStore(
            "keybinds",
            produce((draft) => {
              delete draft[action]
            }),
          )
        },
        resetAll() {
          setStore("keybinds", reconcile({}))
        },
      },
      permissions: {
        autoApproveDefault,
        setAutoApproveDefault(value: boolean) {
          setStore("permissions", "autoApprove", value)
        },
        autoApproveOverride,
        // Undefined makes the project use the default again.
        setAutoApproveOverride(project: ScopedKey, value: boolean | undefined) {
          const projects = { ...store.permissions?.autoApproveProjects }

          if (value === undefined) delete projects[project]
          else projects[project] = value
          setStore("permissions", "autoApproveProjects", reconcile(projects))
        },
        // Whether a project's requests are approved without asking.
        autoApproves: (project: ScopedKey | undefined) =>
          permissionAutoApproveEnabled && (autoApproveOverride(project) ?? autoApproveDefault()),
        // Whether any request on the server may be approved without asking.
        autoApprovesOnServer(scope: ServerScope) {
          if (!permissionAutoApproveEnabled) return false
          if (autoApproveDefault()) return true
          const prefix = ScopedKey.prefix(scope)

          return Object.entries(store.permissions?.autoApproveProjects ?? {}).some(
            ([key, value]) => value && key.startsWith(prefix),
          )
        },
      },
      workspaces: {
        // Without the setting a conversation starts in its folder: "last used" would follow a choice nobody sees.
        defaultDestination: createMemo((): WorkspaceDefaultDestination =>
          offers("settings-workspace-destination")
            ? (store.workspaces?.defaultDestination ?? defaultSettings.workspaces.defaultDestination)
            : "local",
        ),
        setDefaultDestination(value: WorkspaceDefaultDestination) {
          setStore("workspaces", (current) => ({
            ...defaultSettings.workspaces,
            ...current,
            defaultDestination: value,
          }))
        },
        lastUsed(scope: ServerScope, projectID: string) {
          return store.workspaces?.lastUsed?.[ScopedKey.from(scope, projectID)]
        },
        setLastUsed(scope: ServerScope, projectID: string, value: WorkspaceLastUsed) {
          setStore("workspaces", (current) => ({
            ...defaultSettings.workspaces,
            ...current,
            lastUsed: { ...current?.lastUsed, [ScopedKey.from(scope, projectID)]: value },
          }))
        },
      },
      notifications: {
        turnFinished,
        setTurnFinished(value: boolean) {
          setStore("notifications", "turnFinished", value)
        },
        decision: withFallback(() => store.notifications?.decision, defaultSettings.notifications.decision),
        setDecision(value: boolean) {
          setStore("notifications", "decision", value)
        },
        // The product has one switch for how a turn ends, so a failed one is told unless that switch is off.
        errors: createMemo(() =>
          offers("settings-notifications-errors")
            ? (store.notifications?.errors ?? defaultSettings.notifications.errors)
            : turnFinished(),
        ),
        setErrors(value: boolean) {
          setStore("notifications", "errors", value)
        },
      },
      sounds: {
        // The product's one switch. Until it is touched, the sounds a person turned off one by one stay off.
        enabled: soundEnabled,
        setEnabled(value: boolean) {
          setStore("sounds", (current) => ({
            ...defaultSettings.sounds,
            ...current,
            ...Object.fromEntries(soundSwitches.map((key) => [key, value])),
          }))
        },
        agentEnabled: withFallback(() => store.sounds?.agentEnabled, defaultSettings.sounds.agentEnabled),
        setAgentEnabled(value: boolean) {
          setStore("sounds", "agentEnabled", value)
        },
        agent: withFallback(() => store.sounds?.agent, defaultSettings.sounds.agent),
        setAgent(value: string) {
          setStore("sounds", "agent", value)
        },
        permissionsEnabled: withFallback(
          () => store.sounds?.permissionsEnabled,
          defaultSettings.sounds.permissionsEnabled,
        ),
        setPermissionsEnabled(value: boolean) {
          setStore("sounds", "permissionsEnabled", value)
        },
        permissions: withFallback(() => store.sounds?.permissions, defaultSettings.sounds.permissions),
        setPermissions(value: string) {
          setStore("sounds", "permissions", value)
        },
        questionsEnabled: withFallback(() => store.sounds?.questionsEnabled, defaultSettings.sounds.questionsEnabled),
        setQuestionsEnabled(value: boolean) {
          setStore("sounds", "questionsEnabled", value)
        },
        questions: withFallback(() => store.sounds?.questions, defaultSettings.sounds.questions),
        setQuestions(value: string) {
          setStore("sounds", "questions", value)
        },
        errorsEnabled: withFallback(() => store.sounds?.errorsEnabled, defaultSettings.sounds.errorsEnabled),
        setErrorsEnabled(value: boolean) {
          setStore("sounds", "errorsEnabled", value)
        },
        errors: withFallback(() => store.sounds?.errors, defaultSettings.sounds.errors),
        setErrors(value: string) {
          setStore("sounds", "errors", value)
        },
        interfaceEnabled: createMemo(
          () =>
            (store.sounds?.interfaceEnabled ?? true) && (offers("settings-sounds-interface") || soundEnabled()),
        ),
        setInterfaceEnabled(value: boolean) {
          setStore("sounds", "interfaceEnabled", value)
        },
      },
    }
  },
})
