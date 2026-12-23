// The panel in the Loginom window for a person who looks there and not at the chat: what the agent does now, its last
// finished steps and how long the turn runs. The server counts it, as the chat may be closed or show another
// conversation. `turnPanel` turns events into a state, `windowPanels` sends it and repeats it while the turn runs, so a
// window that opens later or loses a message catches up, and one whose agent died notices the silence.
import type { WindowPanel } from "@loginom-ai-agent/loginom-host/windows"
import type { Tool } from "@opencode/schema/tool"
import { Option } from "effect"
import { callActivity, decodeProgress, type ActivityCopy } from "./activity"
import * as English from "./en"
import * as Russian from "./ru"

const texts = { ru: Russian, en: English }
export type PanelLocale = keyof typeof texts

type Said = { text: string; minor?: true }

type Turn = {
  /** When the person sent the message, as the chat counts. */
  startedAt: number
  endedAt?: number
  /** The agent has used the Loginom window in this turn. */
  shown: boolean
  phase: Exclude<WindowPanel["state"], "none" | "ask">
  questions: ReadonlySet<string>
  /** Running calls, the newest last. */
  calls: ReadonlyMap<string, Said | undefined>
  progress?: string
  writing: boolean
  done: readonly string[]
}

export type TurnEvent =
  | { type: "started"; at: number }
  | { type: "sent"; at: number }
  | { type: "called"; id: string; window: boolean; said?: Said }
  | { type: "progress"; id: string; text: string }
  | { type: "settled"; id: string; said?: Said }
  | { type: "thinking" | "writing" }
  | { type: "asked" | "answered"; id: string }
  | { type: "stop" }
  | { type: "ended"; phase: "stopped" | "done" | "fail"; at: number }

const running = (turn: Turn) => turn.phase === "work" || turn.phase === "stopping"

export function turnPanel(turn: Turn | undefined, event: TurnEvent): Turn | undefined {
  if (event.type === "started")
    return {
      startedAt: event.at,
      shown: false,
      phase: "work",
      questions: new Set(),
      calls: new Map(),
      writing: false,
      done: [],
    }
  if (!turn || !running(turn)) return turn

  switch (event.type) {
    case "sent":
      return { ...turn, startedAt: event.at }
    case "called":
      return {
        ...turn,
        shown: turn.shown || event.window,
        calls: new Map(turn.calls).set(event.id, event.said),
        writing: false,
      }
    case "progress":
      return turn.calls.has(event.id) ? { ...turn, progress: event.text } : turn
    case "settled": {
      if (!turn.calls.has(event.id)) return turn
      const calls = new Map(turn.calls)
      calls.delete(event.id)
      const said = event.said && !event.said.minor ? event.said.text : undefined
      return {
        ...turn,
        calls,
        progress: calls.size ? turn.progress : undefined,
        // One step can take several calls: said twice in a row, it is still one line.
        done: said && said !== turn.done.at(-1) ? [...turn.done, said].slice(-3) : turn.done,
      }
    }
    case "thinking":
    case "writing":
      return turn.writing === (event.type === "writing") ? turn : { ...turn, writing: event.type === "writing" }
    case "asked":
      return { ...turn, questions: new Set(turn.questions).add(event.id) }
    case "answered": {
      if (!turn.questions.has(event.id)) return turn
      const questions = new Set(turn.questions)
      questions.delete(event.id)
      return { ...turn, questions }
    }
    case "stop":
      return { ...turn, phase: "stopping" }
    case "ended":
      return { ...turn, phase: event.phase, endedAt: event.at, questions: new Set() }
  }
}

const fill = (message: string, params?: Record<string, string | number>) =>
  message.replace(/{{\s*(\w+)\s*}}/g, (_, name: string) => String(params?.[name] ?? ""))

export function panelCopy(locale: PanelLocale): ActivityCopy {
  const words = texts[locale].activity
  return { t: (key, params) => fill(words[key], params) }
}

/** The message for the window. `undefined` while the turn has not touched the window. */
export function windowPanel(turn: Turn | undefined, locale: PanelLocale, now: number): WindowPanel | undefined {
  if (!turn?.shown) return
  const words = texts[locale].windowPanel
  const copy = panelCopy(locale)
  // The person may come back hours later: the window says when the work ended, how long it took and what was done.
  if (turn.phase === "stopped" || turn.phase === "done" || turn.phase === "fail") {
    const ended = turn.endedAt ?? now
    const minutes = Math.floor((ended - turn.startedAt) / 60_000)
    const note = turn.phase === "stopped" ? words.stoppedNote : turn.phase === "fail" ? words.failNote : undefined
    return {
      state: turn.phase,
      title: fill(words[turn.phase], { time: new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(ended) }),
      time: minutes > 0 ? fill(words.minutes, { minutes }) : words.underMinute,
      done: [...turn.done],
      ...(note && { note }),
      button: words.chat,
      close: words.close,
    }
  }
  if (turn.questions.size && turn.phase === "work")
    return { state: "ask", title: words.ask, done: [], button: words.chat }

  // The chat's live line picks the same way: the newest call that tells something, then the phase Loginom reports.
  const calls = [...turn.calls.values()].filter((said) => said !== undefined).reverse()
  const said =
    calls.find((call) => !call.minor)?.text ??
    (turn.calls.size ? turn.progress : undefined) ??
    calls[0]?.text ??
    copy.t(turn.writing ? "work.writing" : "work.thinking")
  const minutes = Math.max(0, Math.floor((now - turn.startedAt) / 60_000))
  return {
    state: turn.phase,
    title: words[turn.phase],
    time: minutes ? copy.t("work.minutes", { minutes }) : copy.t("work.underMinute"),
    now: turn.phase === "stopping" ? words.finishing : said.replace(/…$/, "") + "…",
    done: [...turn.done],
    button: words.stop,
  }
}

/** Whether a tool works in the conversation's Loginom window; help, files and the catalog do not. */
export function usesWindow(tool: string) {
  if (tool === "loginom_dock_action_describe" || tool === "loginom_dock_diagnostics") return false
  return tool.startsWith("loginom_dock_") || tool.startsWith("loginom_browser_")
}

const beat = 5_000
// A question that closes at once, as an allowed request does, never blinks.
const questionDelay = 300
// How long the window stays closed for the action that was under way when the person stopped the agent. Setting up a node
// takes about half a minute; one that hangs does not keep the person out for longer than this.
const stopLimit = 60_000

const shared: { locale: PanelLocale } = { locale: "ru" }

/** The language the person reads the chat in: the panel speaks it too. */
export function setPanelLocale(locale: PanelLocale) {
  shared.locale = locale
}

export function windowPanels(options: {
  /** Shows the panel and tells whether the window still carries out something. */
  send: (sessionID: string, panel: WindowPanel) => Promise<boolean>
  /** When the person sent the message this turn answers. */
  sentAt: (sessionID: string) => Promise<number | undefined>
  interrupt: (sessionID: string) => Promise<unknown>
  /** A subagent has its own window but no answer of its own for the person. */
  subagent: (sessionID: string) => Promise<boolean>
}) {
  type Entry = {
    turn: Turn
    /** A call came before the event that starts its turn, or in the middle of a turn this process took over. */
    implicit: boolean
    timer?: ReturnType<typeof setInterval>
    asking: Map<string, ReturnType<typeof setTimeout>>
    inputs: Map<string, { tool: string; input: Record<string, unknown> }>
    files: Map<string, string>
  }
  const entries = new Map<string, Entry>()
  const none: WindowPanel = { state: "none", title: "", done: [] }

  const show = (sessionID: string, entry: Entry) => {
    const panel = windowPanel(entry.turn, shared.locale, Date.now())
    return panel ? options.send(sessionID, panel) : Promise.resolve(false)
  }
  const quiet = (entry: Entry) => {
    clearInterval(entry.timer)
    entry.timer = undefined
    for (const timer of entry.asking.values()) clearTimeout(timer)
    entry.asking.clear()
  }
  const beats = (sessionID: string, entry: Entry) => {
    void show(sessionID, entry)
    if (!entry.turn.shown || !running(entry.turn)) return
    entry.timer ??= setInterval(() => void show(sessionID, entry), beat)
    entry.timer.unref?.()
  }
  const apply = (sessionID: string, event: TurnEvent) => {
    const entry = entries.get(sessionID)
    if (!entry) return
    const turn = turnPanel(entry.turn, event)
    if (!turn || turn === entry.turn) return
    entry.turn = turn
    beats(sessionID, entry)
  }
  const begin = (sessionID: string, options: { implicit: boolean; shown: boolean; files?: Map<string, string> }) => {
    const turn = { ...turnPanel(undefined, { type: "started", at: Date.now() })!, shown: options.shown }
    const entry: Entry = {
      turn, implicit: options.implicit, asking: new Map(), inputs: new Map(), files: options.files ?? new Map(),
    }
    entries.set(sessionID, entry)
    beats(sessionID, entry)
    readSentAt(sessionID, entry)
    return entry
  }
  const readSentAt = (sessionID: string, entry: Entry) =>
    void options.sentAt(sessionID).then(
      (at) => {
        if (at !== undefined && entries.get(sessionID) === entry && at !== entry.turn.startedAt)
          apply(sessionID, { type: "sent", at })
      },
      () => undefined,
    )

  // Input names a delivered file only by its artifact; the call that admitted the file knew its path.
  const named = (entry: Entry, input: Record<string, unknown>) => {
    const path = typeof input.artifact_id === "string" ? entry.files.get(input.artifact_id) : undefined
    return path ? { ...input, path } : input
  }

  return {
    started(sessionID: string) {
      const previous = entries.get(sessionID)
      if (previous?.implicit && running(previous.turn)) {
        previous.implicit = false
        return
      }
      // A message sent while the agent stops goes on at once: the window stays closed over the step it still finishes.
      const shown = previous?.turn.shown === true && previous.turn.phase === "stopping"
      if (previous) quiet(previous)
      if (previous?.turn.shown && !shown) void options.send(sessionID, none)
      begin(sessionID, { implicit: false, shown, files: previous?.files })
    },
    /** A message the person sent while the agent works restarts the chat's clock, and this one. */
    delivered(sessionID: string) {
      const entry = entries.get(sessionID)
      if (entry) readSentAt(sessionID, entry)
    },
    called(sessionID: string, call: { id: string; tool: string; input: Record<string, unknown> }) {
      const entry = entries.get(sessionID) ?? begin(sessionID, { implicit: true, shown: false })
      entry.inputs.set(call.id, call)
      const said = callActivity(panelCopy(shared.locale), {
        tool: call.tool,
        input: named(entry, call.input),
        metadata: {},
        running: true,
      })
      apply(sessionID, { type: "called", id: call.id, window: usesWindow(call.tool), ...(said && { said }) })
    },
    progress(sessionID: string, id: string, metadata: Record<string, unknown>) {
      const step = Option.getOrUndefined(decodeProgress(metadata.loginomStep))
      if (!step) return
      const text = panelCopy(shared.locale).t(step.phase === "waiting" ? "work.waiting" : `phase.${step.phase}`)
      apply(sessionID, { type: "progress", id, text })
    },
    settled(
      sessionID: string,
      id: string,
      result: Pick<Tool.Result, "metadata" | "content"> | undefined,
    ) {
      const entry = entries.get(sessionID)
      const call = entry?.inputs.get(id)
      if (!entry || !call) return
      entry.inputs.delete(id)
      const path = call.input.path
      if (result && typeof path === "string")
        for (const [artifact] of JSON.stringify(result.content ?? "").matchAll(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/g))
          entry.files.set(artifact, path)
      const metadata = result?.metadata ?? {}
      // A failed step is not a finished one, and an interim answer only says that the step still runs.
      const finished = result && metadata.isError !== true && metadata.loginomPending !== true && !failed(metadata.loginom)
      const said = finished
        ? callActivity(panelCopy(shared.locale), { tool: call.tool, input: call.input, metadata, running: false })
        : undefined
      apply(sessionID, { type: "settled", id, ...(said && { said }) })
    },
    thinking: (sessionID: string) => apply(sessionID, { type: "thinking" }),
    writing: (sessionID: string) => apply(sessionID, { type: "writing" }),
    asked(sessionID: string, id: string) {
      const entry = entries.get(sessionID)
      if (!entry || entry.asking.has(id)) return
      entry.asking.set(
        id,
        setTimeout(() => {
          entry.asking.delete(id)
          if (entries.get(sessionID) === entry) apply(sessionID, { type: "asked", id })
        }, questionDelay),
      )
    },
    answered(sessionID: string, id: string) {
      const entry = entries.get(sessionID)
      clearTimeout(entry?.asking.get(id))
      entry?.asking.delete(id)
      apply(sessionID, { type: "answered", id })
    },
    /** «Остановить» in the panel: the chat's «Стоп», once. */
    async stop(sessionID: string) {
      const entry = entries.get(sessionID)
      if (entry?.turn.phase !== "work") return
      apply(sessionID, { type: "stop" })
      await options.interrupt(sessionID).catch(() => undefined)
    },
    async ended(sessionID: string, outcome: "succeeded" | "failed" | "interrupted") {
      const entry = entries.get(sessionID)
      if (!entry) return
      const alone = () => entries.get(sessionID) === entry
      if (outcome === "interrupted" && entry.turn.shown) {
        // The window opens when the step that was under way is complete, not in the middle of it.
        apply(sessionID, { type: "stop" })
        const limit = Date.now() + stopLimit
        while (alone() && Date.now() < limit && (await show(sessionID, entry)))
          await new Promise((resolve) => setTimeout(resolve, 500))
      }
      const hidden = outcome === "succeeded" && entry.turn.shown && (await options.subagent(sessionID).catch(() => false))
      if (!alone()) return
      const phase = outcome === "succeeded" ? "done" : outcome === "failed" ? "fail" : "stopped"
      apply(sessionID, { type: "ended", phase, at: Date.now() })
      quiet(entry)
      if (hidden) void options.send(sessionID, none)
    },
    deleted(sessionID: string) {
      const entry = entries.get(sessionID)
      if (entry) quiet(entry)
      entries.delete(sessionID)
    },
    /** The conversation now belongs to another folder, whose own plugin goes on with its panel. */
    moved(sessionID: string) {
      const entry = entries.get(sessionID)
      if (entry) quiet(entry)
      entries.delete(sessionID)
    },
    /** A window has opened or changed: tell it at once instead of at the next beat. */
    refresh() {
      for (const [sessionID, entry] of entries) if (running(entry.turn)) void show(sessionID, entry)
    },
    close() {
      for (const entry of entries.values()) quiet(entry)
      entries.clear()
    },
  }
}

function failed(receipt: unknown) {
  return (
    typeof receipt === "object" && receipt !== null && "status" in receipt &&
    receipt.status !== undefined && receipt.status !== "SUCCEEDED"
  )
}
