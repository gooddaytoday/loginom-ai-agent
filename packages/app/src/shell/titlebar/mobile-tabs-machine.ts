import type { Tab } from "@/shell/tabs/tabs"

// The drawer's exit transition takes 200ms. A pending action still runs if its close notification is lost.
export const MOBILE_TABS_CLOSE_TIMEOUT_MS = 500

export type MobileTabsState =
  | { readonly status: "closed"; readonly attempt: number; readonly restoreFocus: boolean }
  | { readonly status: "open"; readonly attempt: number }
  | { readonly status: "closing-to-settings"; readonly attempt: number }
  | { readonly status: "closing-to-tab"; readonly attempt: number; readonly tab: Tab }
  | { readonly status: "disposed" }

export type MobileTabsEvent =
  /** The drawer asks to open or close (trigger, swipe, outside tap, Escape). */
  | { readonly type: "drawer.changed"; readonly open: boolean }
  /** Home, New session or Help was picked. */
  | { readonly type: "close" }
  | { readonly type: "settings.requested" }
  | { readonly type: "tab.requested"; readonly tab: Tab }
  | { readonly type: "content.present"; readonly present: boolean }
  | { readonly type: "focus.released" }
  | { readonly type: "close.timed-out"; readonly attempt: number }
  | { readonly type: "route.changed" }
  | { readonly type: "viewport.changed"; readonly mobile: boolean }
  | { readonly type: "disposed" }

export type MobileTabsEffect =
  | { readonly type: "timer.start"; readonly attempt: number; readonly timeoutMs: number }
  | { readonly type: "timer.clear" }
  | { readonly type: "settings.open" }
  | { readonly type: "tab.open"; readonly tab: Tab }

export type MobileTabsTransition = {
  readonly state: MobileTabsState
  readonly effects: readonly MobileTabsEffect[]
}

export const INITIAL_MOBILE_TABS_STATE: MobileTabsState = Object.freeze({
  status: "closed",
  attempt: 0,
  restoreFocus: true,
})

const DISPOSED: MobileTabsState = Object.freeze({ status: "disposed" })

const NONE: readonly MobileTabsEffect[] = []

const CLEAR: readonly MobileTabsEffect[] = [{ type: "timer.clear" }]

export function transitionMobileTabs(state: MobileTabsState, event: MobileTabsEvent): MobileTabsTransition {
  if (state.status === "disposed") return unchanged(state)
  const closing = state.status === "closing-to-settings" || state.status === "closing-to-tab"

  if (event.type === "disposed") return { state: DISPOSED, effects: closing ? CLEAR : NONE }

  if (event.type === "drawer.changed") {
    // The drawer can echo the close while it slides out.
    if (event.open === (state.status === "open") || (closing && !event.open)) return unchanged(state)

    return {
      state: event.open
        ? { status: "open", attempt: state.attempt }
        : { status: "closed", attempt: state.attempt, restoreFocus: true },
      effects: closing ? CLEAR : NONE,
    }
  }

  if (event.type === "close" || event.type === "route.changed") {
    if (state.status === "closed") return unchanged(state)

    return { state: { status: "closed", attempt: state.attempt, restoreFocus: true }, effects: closing ? CLEAR : NONE }
  }

  if (event.type === "settings.requested" || event.type === "tab.requested") {
    if (state.status !== "open") return unchanged(state)
    const attempt = state.attempt + 1

    return {
      state: event.type === "settings.requested"
        ? { status: "closing-to-settings", attempt }
        : { status: "closing-to-tab", attempt, tab: event.tab },
      effects: [{ type: "timer.start", attempt, timeoutMs: MOBILE_TABS_CLOSE_TIMEOUT_MS }],
    }
  }

  if (event.type === "content.present") {
    return state.status === "closing-to-settings" && !event.present ? finish(state) : unchanged(state)
  }

  if (event.type === "focus.released") {
    return state.status === "closing-to-tab" ? finish(state) : unchanged(state)
  }

  if (event.type === "close.timed-out") {
    if (!closing || event.attempt !== state.attempt) return unchanged(state)

    return finish(state)
  }

  // Leaving the phone layout unmounts the drawer before it can report the end of its exit.
  if (event.mobile || state.status === "closed") return unchanged(state)

  return closing ? finish(state) : { state: { status: "closed", attempt: state.attempt, restoreFocus: true }, effects: NONE }
}

export function selectMobileTabsOpen(state: MobileTabsState) {
  return state.status === "open"
}

export function selectMobileTabsRestoreFocus(state: MobileTabsState) {
  return state.status !== "closing-to-tab" && (state.status !== "closed" || state.restoreFocus)
}

function finish(
  state: Extract<MobileTabsState, { status: "closing-to-settings" | "closing-to-tab" }>,
): MobileTabsTransition {
  const opensTab = state.status === "closing-to-tab"

  return {
    state: { status: "closed", attempt: state.attempt, restoreFocus: !opensTab },
    effects: [...CLEAR, opensTab ? { type: "tab.open", tab: state.tab } : { type: "settings.open" }],
  }
}

function unchanged(state: MobileTabsState): MobileTabsTransition {
  return { state, effects: NONE }
}
