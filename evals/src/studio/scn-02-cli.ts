import { Database } from "bun:sqlite"
import path from "node:path"
import { beginStudioObservation, openStudioDisplay, type WindowObservation } from "./scn-02-observer"
import { sameScenarioFixture, type GraphObservation } from "./scn-02"

type Display = Awaited<ReturnType<typeof openStudioDisplay>>
type Message = {
  id: string
  sessionID: string
  role: "user" | "assistant"
  parentID?: string
  finish?: string
  time?: { completed?: number }
  error?: unknown
  model?: { providerID: string; modelID: string; variant: string }
  providerID?: string
  modelID?: string
  variant?: string
}

export function inspectScenarioTurn(messages: Message[], turn: number, model: string, variant: string) {
  const [providerID, modelID] = model.split("/")
  if (new Set(messages.map(message => message.sessionID)).size > 1)
    throw Error("Studio observer: CLI changed chat during the case")
  const users = messages.filter(message => message.role === "user")
  if (users.length > turn) throw Error("Studio observer: unexpected CLI turn")
  if (users.some(message =>
    message.model?.providerID !== providerID || message.model?.modelID !== modelID || message.model?.variant !== variant))
    throw Error("Studio observer: CLI turn used different model settings")
  const assistant = messages.filter(message => message.role === "assistant")
  if (assistant.some(message => message.error ||
    message.providerID !== providerID || message.modelID !== modelID || message.variant !== variant))
    throw Error("Studio observer: CLI model failed or changed settings")
  return users.length === turn && assistant.some(message => message.parentID === users.at(-1)?.id &&
    message.time?.completed && message.finish === "stop")
}

type TuiResult = { exitCode: number }
type TuiInput<Result extends TuiResult> = {
  root: string; profile: string; model: string; variant: string; prompt: string; limitMs: number
  start: (display: Display, stdin: ReadableStream<Uint8Array>, stdout: WritableStream<Uint8Array>, signal: AbortSignal) => Promise<Result>
}

export async function runScenarioTui<Result extends TuiResult>(input: TuiInput<Result> & {
  fixture: GraphObservation
  onObservation: (snapshot: WindowObservation) => void
  matchesFixture?: (saved: GraphObservation, opened: GraphObservation) => boolean
}) {
  return runObservedTui(input, async display => {
    const witness = await beginStudioObservation(display)
    input.onObservation({ baseline: witness.baseline, graph: null, wizardOpened: false, nodeActivity: false })
    if (!(input.matchesFixture ?? sameScenarioFixture)(input.fixture, witness.baseline))
      throw Error("Studio observer: different scenario opened in CLI")
    return async () => {
      const result = await witness.finish()
      input.onObservation(result)
      return result
    }
  })
}

export async function runObservedTui<Result extends TuiResult, Observation>(
  input: TuiInput<Result>, begin: (display: Display) => Promise<() => Promise<Observation>>,
) {
  const display = await openStudioDisplay(input.root)
  const encoder = new TextEncoder()
  let stdin!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream({ start(controller) { stdin = controller } })
  let inputOpen = true
  const send = (text: string) => stdin.enqueue(encoder.encode(text))
  const closeInput = () => {
    if (!inputOpen) return
    inputOpen = false
    stdin.close()
  }
  const cancellation = new AbortController()
  const decoder = new TextDecoder()
  const stdout = new WritableStream<Uint8Array>({
    write(bytes) {
      const text = decoder.decode(bytes, { stream: true })
      if (inputOpen && text.includes("\u001b[6n")) send("\u001b[1;1R")
      if (inputOpen && text.includes("\u001b[c")) send("\u001b[?1;2c")
    },
  })
  let ending = false
  const running = input.start(display, stream, stdout, cancellation.signal).then(result => {
    ending = true
    return { result }
  }, (error: unknown) => {
    ending = true
    return { error }
  })
  let operationError: unknown
  let observation: { value: Observation } | undefined
  try {
    const databasePath = path.join(input.profile, "data", "loginom-ai-agent.db")
    const deadline = Date.now() + input.limitMs - 20_000
    const awaitTurn = async (turn: number) => {
      while (!ending && Date.now() < deadline) {
        const messages = readMessages(databasePath)
        if (messages && inspectScenarioTurn(messages, turn, input.model, input.variant)) return
        await Bun.sleep(200)
      }
      throw Error("Studio observer: CLI turn did not complete before readback")
    }
    await awaitTurn(1)
    const finish = await begin(display)
    send("\u001b[200~" + input.prompt + "\u001b[201~")
    await Bun.sleep(200)
    send("\r")
    await awaitTurn(2)
    observation = { value: await finish() }
    send("\u001b")
    await Bun.sleep(300)
    send("\u0004")
    closeInput()
  } catch (error) {
    operationError = error
    closeInput()
    cancellation.abort()
  }
  try {
    const result = await running
    if ("error" in result) throw result.error
    if (operationError) throw operationError
    if (!observation) throw Error("Studio observer: no final observation")
    return { observation: observation.value, cliExitCode: result.result.exitCode }
  } finally {
    await display.close()
  }
}

function readMessages(databasePath: string): Message[] | null {
  let db
  try {
    db = new Database(databasePath, { readonly: true })
    return db.query<{ id: string; session_id: string; data: string }, []>(
      "select id, session_id, data from message order by time_created, id").all()
      .map(row => ({ ...JSON.parse(row.data), id: row.id, sessionID: row.session_id }))
  } catch {
    return null
  } finally {
    db?.close()
  }
}

export function withScenarioTerminal(boundary: { cmd: string[]; env: Record<string, string> }, display: Display) {
  const cutoff = boundary.cmd.indexOf("--")
  if (cutoff < 0) throw Error("Studio observer: invalid sandbox command")
  const socket = "/tmp/.X11-unix/X" + display.number
  const auth = "/tmp/studio-display.xauth"
  return {
    ...boundary,
    cmd: [...boundary.cmd.slice(0, cutoff), "--dir", "/tmp/.X11-unix", "--ro-bind", socket, socket,
      "--ro-bind", display.auth, auth, ...boundary.cmd.slice(cutoff)],
    env: { ...boundary.env, DISPLAY: ":" + display.number, XAUTHORITY: auth, TERM: "xterm-256color" },
  }
}
