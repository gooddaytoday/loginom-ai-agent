import { spawn } from "node:child_process"
import { access, readFile } from "node:fs/promises"
import net from "node:net"
import path from "node:path"
import { Cause, Data, Duration, Effect, Schema, Semaphore } from "effect"
import type { Handoff } from "@opencode/schema/persistent-pty"

const ProtocolVersion = 8
const MaxFrameBytes = 8 * 1024 * 1024

const Lifecycle = Schema.Union([
  Schema.Struct({ status: Schema.Literal("running") }),
  Schema.Struct({
    status: Schema.Literal("exited"),
    exit_code: Schema.NullOr(Schema.Number),
    signal: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({ status: Schema.Literal("failed"), message: Schema.String }),
])

const PtyInfo = Schema.Struct({
  title: Schema.String,
  user_title: Schema.NullOr(Schema.String),
  foreground_process: Schema.NullOr(Schema.String),
  cols: Schema.Number,
  rows: Schema.Number,
})

export const Metadata = Schema.Record(Schema.String, Schema.Unknown)
export type Metadata = typeof Metadata.Type

const PipeInfo = Schema.Struct({
  output_path: Schema.String,
  output_lines: Schema.Number,
  output_error: Schema.optional(Schema.NullOr(Schema.String)),
  metadata: Metadata,
})

export const ProcessInfo = Schema.Struct({
  id: Schema.Number,
  mode: Schema.Literals(["pty", "pipe"]),
  pid: Schema.NullOr(Schema.Number),
  command: Schema.Array(Schema.String),
  cwd: Schema.String,
  group_id: Schema.String,
  lifecycle: Lifecycle,
  output_head: Schema.Number,
  output_tail: Schema.Number,
  started_at: Schema.Number,
  exited_at: Schema.optional(Schema.NullOr(Schema.Number)),
  pty: Schema.optional(Schema.NullOr(PtyInfo)),
  pipe: Schema.optional(Schema.NullOr(PipeInfo)),
})
export type ProcessInfo = typeof ProcessInfo.Type

export type Signal = "SIGTERM" | "SIGINT" | "SIGKILL"

const Registration = Schema.Struct({
  instance_id: Schema.String,
  pid: Schema.Number,
  protocol: Schema.Number,
  socket: Schema.String,
  token: Schema.String,
  features: Schema.Array(Schema.String),
})
type Registration = typeof Registration.Type

export const WireResponse = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("pong"),
    instance_id: Schema.String,
    pid: Schema.Number,
    protocol: Schema.Number,
    features: Schema.Array(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("created"), process: ProcessInfo }),
  Schema.Struct({ type: Schema.Literal("processes"), processes: Schema.Array(ProcessInfo) }),
  Schema.Struct({ type: Schema.Literal("process"), process: ProcessInfo }),
  Schema.Struct({ type: Schema.Literal("ok") }),
  Schema.Struct({ type: Schema.Literal("owned") }),
  Schema.Struct({ type: Schema.Literal("handoff"), ticket: Schema.String, expires_at: Schema.Number }),
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    process: ProcessInfo,
    text: Schema.String,
    checkpoint_base64: Schema.String,
    cursor_x: Schema.Number,
    cursor_y: Schema.Number,
  }),
  Schema.Struct({
    type: Schema.Literal("rows"),
    process: ProcessInfo,
    lines: Schema.Array(Schema.String),
    cursor_x: Schema.Number,
    cursor_y: Schema.Number,
  }),
  Schema.Struct({
    type: Schema.Literal("attached"),
    process: ProcessInfo,
    role: Schema.Literals(["controller", "observer"]),
    generation: Schema.Number,
    requested_offset: Schema.Number,
    available_offset: Schema.Number,
    end_offset: Schema.Number,
    truncated: Schema.Boolean,
    replay_base64: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("resized"),
    cols: Schema.Number,
    rows: Schema.Number,
    generation: Schema.Number,
    checkpoint_base64: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("exited"),
    exit_code: Schema.NullOr(Schema.Number),
    signal: Schema.optional(Schema.NullOr(Schema.String)),
    final_offset: Schema.Number,
    // Pipe processes only.
    output_lines: Schema.optional(Schema.Number),
    output_error: Schema.optional(Schema.NullOr(Schema.String)),
    exited_at: Schema.Number,
  }),
  Schema.Struct({
    type: Schema.Literal("controller_changed"),
    attachment_id: Schema.NullOr(Schema.String),
    generation: Schema.Number,
  }),
  Schema.Struct({ type: Schema.Literal("title_changed"), title: Schema.String }),
  Schema.Struct({ type: Schema.Literal("foreground_process_changed"), process: Schema.NullOr(Schema.String) }),
  Schema.Struct({ type: Schema.Literal("error"), message: Schema.String }),
])
export type WireResponse = typeof WireResponse.Type
export type Exited = Extract<WireResponse, { type: "exited" }>

export type Role = "controller" | "observer"

export type StreamEvent =
  | { readonly type: "output"; readonly start: number; readonly end: number; readonly data: Uint8Array }
  | {
      readonly type: "resized"
      readonly cols: number
      readonly rows: number
      readonly generation: number
      readonly checkpoint: Uint8Array
    }
  | { readonly type: "exited"; readonly exitCode?: number; readonly finalOffset: number }
  | { readonly type: "controller_changed"; readonly attachmentID?: string; readonly generation: number }
  | { readonly type: "title_changed"; readonly title: string }
  | { readonly type: "foreground_process_changed"; readonly process: string | null }

export type SubscribeInput = {
  readonly cursor: number
  readonly attachmentID: string
  readonly role: Role
  readonly takeover?: boolean
  readonly onEvent: (event: StreamEvent) => void
  readonly onEnd: () => void
}

export type DaemonAttachment = {
  readonly terminal: ProcessInfo
  readonly role: Role
  readonly generation: number
  readonly replay: {
    readonly requestedOffset: number
    readonly availableOffset: number
    readonly endOffset: number
    readonly truncated: boolean
    readonly data: Uint8Array
  }
  readonly activate: () => void
  readonly detach: () => void
}

/**
 * `connect`, `spawn`, `registration` and `protocol` mean the daemon could not be reached or started and the
 * request never ran. `response` means the request was sent but its reply was lost. `request` is the daemon's
 * own `error` reply.
 */
export class DaemonError extends Data.TaggedError("PersistentPty.DaemonError")<{
  readonly kind: "connect" | "response" | "registration" | "protocol" | "spawn" | "request" | "policy"
  readonly message: string
  readonly pid?: number
}> {}

const admit = (allowed: Effect.Effect<boolean> | undefined) =>
  allowed?.pipe(
    Effect.flatMap((ok) => ok ? Effect.void : Effect.fail(new DaemonError({ kind: "policy", message: "Terminal disabled" }))),
  ) ?? Effect.void

export interface DaemonTransport {
  readonly inheritedTerminalIDs: readonly number[]
  readonly request: (value: object, start?: boolean, allowed?: Effect.Effect<boolean>) => Effect.Effect<WireResponse, DaemonError>
  readonly requestIfRunning: (value: object) => Effect.Effect<WireResponse | undefined, DaemonError>
  /** Waits on its own connection, with no timeout, until the pipe process exits. Never starts the daemon. */
  readonly wait: (id: number) => Effect.Effect<Exited, DaemonError>
  readonly shutdown: Effect.Effect<WireResponse | undefined, DaemonError>
  readonly handoff: Effect.Effect<Handoff | null, DaemonError>
  readonly subscribe: (id: number, input: SubscribeInput) => Effect.Effect<DaemonAttachment, DaemonError>
}

export const makeDaemonTransport = Effect.fn("PersistentPty.makeDaemonTransport")(function* (
  root: string,
  initialID: string,
  binary: () => Promise<string> = () => Promise.resolve(process.env.LOGINOM_AI_AGENT_PTY_BIN || "loginom-ai-agent-pty"),
  inherited?: Handoff & { readonly listTerminals?: boolean },
) {
  const startup = Semaphore.makeUnsafe(1)
  // Each daemon owns the runtime directory `<root>/<id>`.
  let id = initialID
  let registration: Registration | undefined
  let owner: Awaited<ReturnType<typeof openOwner>> | undefined
  let closed = false
  // Set once a daemon we spawned turned out to speak another protocol.
  let incompatible: DaemonError | undefined
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true
      owner?.socket.destroy()
    }),
  )

  const claim = (current: Registration, ticket?: string) =>
    Effect.tryPromise({
      try: async (signal) => {
        const connection = await openOwner(current, ticket, signal)
        if (closed || signal.aborted) {
          connection.socket.destroy()
          throw new Error("PTY owner scope is closed")
        }
        owner = connection
        registration = current
        connection.socket.once("close", () => {
          if (owner !== connection) return
          owner = undefined
          registration = undefined
        })
      },
      catch: (cause) => failure("connect", cause),
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.seconds(5),
        orElse: () => Effect.fail(new DaemonError({ kind: "connect", message: "PTY ownership claim timed out" })),
      }),
    )

  const discover = Effect.fn("PersistentPty.daemon.discover")(function* (directory = path.join(root, id)) {
    const value = yield* Effect.tryPromise({
      try: () => readFile(path.join(directory, "service.json"), "utf8"),
      catch: (cause) => failure("connect", cause),
    })
    const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Registration))(value).pipe(
      Effect.mapError((cause) => failure("protocol", cause)),
    )
    if (decoded.protocol !== ProtocolVersion)
      return yield* Effect.fail(
        new DaemonError({
          kind: "protocol",
          message: `opencode-pty protocol mismatch: daemon=${decoded.protocol}, client=${ProtocolVersion}`,
          pid: decoded.pid,
        }),
      )
    const response = yield* oneShot(decoded, { op: "ping" })
    if (
      response.type !== "pong" ||
      response.instance_id !== decoded.instance_id ||
      response.pid !== decoded.pid ||
      response.protocol !== ProtocolVersion
    )
      return yield* Effect.fail(new DaemonError({ kind: "protocol", message: "opencode-pty registration mismatch" }))
    return decoded
  })

  const spawnDaemon = Effect.fn("PersistentPty.daemon.spawn")(function* (allowed?: Effect.Effect<boolean>) {
    const executable = yield* Effect.tryPromise({ try: binary, catch: (cause) => failure("spawn", cause) })
    yield* admit(allowed)
    const child = yield* Effect.tryPromise({
      try: () =>
        new Promise<ReturnType<typeof spawn>>((resolve, reject) => {
          const child = spawn(executable, ["daemon", "--runtime-dir", root, "--name", id], {
            detached: true,
            windowsHide: true,
            stdio: "ignore",
          })
          child.once("spawn", () => {
            child.unref()
            resolve(child)
          })
          child.once("error", reject)
        }),
      catch: (cause) => failure("spawn", cause),
    })
    return yield* Effect.gen(function* () {
      const deadline = Date.now() + 5_000
      let last: DaemonError | undefined
      while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
        const found = yield* discover().pipe(
          Effect.map((value) => ({ value })),
          Effect.catch((error) => {
            // The binary we just started speaks another protocol: waiting longer cannot help.
            if (error.kind === "protocol" && error.pid !== undefined && error.pid === child.pid) {
              incompatible = error
              return Effect.fail(error)
            }
            last = error
            return Effect.succeed(undefined)
          }),
        )
        if (found) {
          yield* claim(found.value)
          return found.value
        }
        yield* Effect.sleep(50)
      }
      return yield* Effect.fail(
        last ?? new DaemonError({ kind: "connect", message: "opencode-pty did not become ready" }),
      )
    }).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          child.kill("SIGTERM")
        }),
      ),
    )
  })

  // An unreachable daemon, or one left by another release, can still hold this directory's lock, so retry once in a
  // fresh directory. A binary that cannot be spawned, or that speaks another protocol, fails the same way again.
  const start = (allowed?: Effect.Effect<boolean>) =>
    spawnDaemon(allowed).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          if (error.kind === "spawn" || error.kind === "policy" || error === incompatible) return yield* Effect.fail(error)
          yield* Effect.logWarning("Starting opencode-pty in a fresh runtime directory", { cause: error.message })
          abandon()
          return yield* spawnDaemon(allowed)
        }),
      ),
    )

  const abandon = () => {
    owner?.socket.destroy()
    owner = undefined
    registration = undefined
    id = crypto.randomUUID()
  }

  const connect = Effect.fn("PersistentPty.daemon.connect")(function* (shouldStart: boolean, allowed?: Effect.Effect<boolean>) {
    if (closed) return yield* Effect.fail(new DaemonError({ kind: "connect", message: "PTY owner scope is closed" }))
    if (registration) return registration
    return yield* startup.withPermit(
      Effect.gen(function* () {
        if (registration) return registration
        const found = yield* discover().pipe(
          Effect.catch((error) => {
            // Starting the same incompatible binary again would only fail again.
            if (shouldStart && error.kind === "connect") return incompatible ? Effect.fail(incompatible) : start(allowed)
            return Effect.fail(error)
          }),
        )
        if (!owner) yield* claim(found)
        registration = found
        return found
      }),
    )
  })

  // Runs against the live registration and forgets it when the daemon rejects it as stale.
  const withRegistration = <A>(
    shouldStart: boolean,
    run: (current: Registration) => Effect.Effect<A, DaemonError>,
    allowed?: Effect.Effect<boolean>,
  ) =>
    Effect.gen(function* () {
      const current = yield* connect(shouldStart, allowed)
      return yield* run(current).pipe(
        Effect.catch((error) => {
          if (error.kind === "registration" && registration === current) registration = undefined
          return Effect.fail(error)
        }),
      )
    })

  const request = Effect.fn("PersistentPty.daemon.request")(function* (
    value: object,
    shouldStart = false,
    allowed?: Effect.Effect<boolean>,
  ) {
    const attempt = withRegistration(shouldStart, (current) => oneShot(current, value, allowed), allowed)
    return yield* attempt.pipe(
      Effect.catch((error) => {
        if (error.kind === "registration") return attempt
        if (error.kind !== "connect") return Effect.fail(error)
        registration = undefined
        return shouldStart ? attempt : Effect.fail(error)
      }),
    )
  })

  const requestIfRunning = (value: object) =>
    request(value).pipe(
      Effect.catch((error) => (error.kind === "connect" ? Effect.succeed(undefined) : Effect.fail(error))),
    )

  const wait = Effect.fn("PersistentPty.daemon.wait")(function* (processID: number) {
    const attempt = withRegistration(false, (current) =>
      Effect.tryPromise({
        try: (signal) => waitPromise(current, processID, signal),
        catch: (cause) => (cause instanceof DaemonError ? cause : failure("connect", cause)),
      }),
    )
    return yield* attempt.pipe(Effect.catch((error) => (error.kind === "registration" ? attempt : Effect.fail(error))))
  })

  const shutdown = Effect.gen(function* () {
    const response = yield* requestIfRunning({ op: "shutdown" })
    registration = undefined
    if (!response) return undefined
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const running = yield* discover().pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
      if (!running) return response
      yield* Effect.sleep(50)
    }
    return yield* Effect.fail(new DaemonError({ kind: "connect", message: "opencode-pty did not stop" }))
  })

  const handoff = startup.withPermit(
    Effect.gen(function* () {
      const current = owner
      const registered = registration
      if (!current || !registered) return null
      const response = yield* Effect.tryPromise({
        try: (signal) => current.exchange({ op: "prepare_handoff" }, signal),
        catch: (cause) => failure("response", cause),
      }).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(5),
          orElse: () =>
            Effect.fail(new DaemonError({ kind: "response", message: "PTY handoff preparation timed out" })),
        }),
      )
      if (response.type !== "handoff")
        return yield* Effect.fail(new DaemonError({ kind: "protocol", message: "Expected PTY handoff ticket" }))
      return {
        directory: path.join(root, id),
        instanceID: registered.instance_id,
        ticket: response.ticket,
        expiresAt: response.expires_at,
      }
    }),
  )

  const subscribe = Effect.fn("PersistentPty.daemon.subscribe")(function* (terminalID: number, input: SubscribeInput) {
    const attempt = withRegistration(false, (current) =>
      Effect.tryPromise({
        try: () => subscribePromise(current, terminalID, input),
        catch: (cause) => (cause instanceof DaemonError ? cause : failure("connect", cause)),
      }),
    )
    return yield* attempt.pipe(Effect.catch((error) => (error.kind === "registration" ? attempt : Effect.fail(error))))
  })

  // A replacement must own its inherited daemon before the server becomes ready.
  let inheritedTerminalIDs: readonly number[] = []
  if (inherited) {
    let found: Registration | undefined
    const adopted = yield* Effect.gen(function* () {
      if (inherited.expiresAt <= Date.now())
        return yield* Effect.fail(new DaemonError({ kind: "registration", message: "PTY restart handoff expired" }))
      id = path.basename(inherited.directory)
      found = yield* discover(inherited.directory)
      if (found.instance_id !== inherited.instanceID)
        return yield* Effect.fail(new DaemonError({ kind: "registration", message: "PTY restart daemon changed" }))
      yield* claim(found, inherited.ticket)
      return found
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          if (Cause.hasInterruptsOnly(cause)) return yield* Effect.failCause(cause)
          yield* Effect.logWarning("Discarding PTY restart handoff; persistent terminals will start fresh", {
            cause: Cause.pretty(cause),
          })
          if (found) yield* oneShot(found, { op: "shutdown" }).pipe(Effect.ignore)
          abandon()
        }),
      ),
    )
    if (adopted && inherited.listTerminals) {
      inheritedTerminalIDs = yield* oneShot(adopted, { op: "list", mode: "pty" }).pipe(
        Effect.flatMap((response) =>
          response.type === "processes"
            ? Effect.succeed(response.processes.map(({ id }) => id))
            : Effect.fail(new DaemonError({ kind: "protocol", message: "Expected inherited PTY list" })),
        ),
        Effect.catch((error) =>
          Effect.gen(function* () {
            yield* Effect.logWarning("Discarding inherited daemon whose PTYs could not be listed", {
              cause: error.message,
            })
            // Claiming consumed the handoff ticket, so closing the owner socket stops this daemon.
            abandon()
            const file = path.join(inherited.directory, "service.json")
            const cleanedUp = Effect.tryPromise({
              try: () =>
                access(file).then(
                  () => false,
                  (cause: unknown) => {
                    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return true
                    throw cause
                  },
                ),
              catch: (cause) => failure("connect", cause),
            })
            // The daemon removes its registration after shutting down its processes.
            yield* Effect.gen(function* () {
              while (!(yield* cleanedUp)) yield* Effect.sleep(50)
            }).pipe(
              Effect.timeoutOrElse({
                duration: Duration.seconds(6),
                orElse: () =>
                  Effect.fail(new DaemonError({ kind: "connect", message: "Inherited PTY daemon did not stop" })),
              }),
            )
            return []
          }),
        ),
      )
    }
  }

  return { inheritedTerminalIDs, request, requestIfRunning, wait, shutdown, handoff, subscribe } satisfies DaemonTransport
})

async function openOwner(registration: Registration, ticket: string | undefined, signal: AbortSignal) {
  const socket = net.createConnection({ path: registration.socket })
  const frames = decoder(socket)
  const abort = () => socket.destroy()
  signal.addEventListener("abort", abort, { once: true })
  const exchange = async (request: object, signal: AbortSignal) => {
    if (signal.aborted) throw new Error("PTY ownership request interrupted")
    signal.addEventListener("abort", abort, { once: true })
    try {
      socket.write(encode({ token: registration.token, request }))
      const frame = await frames.next()
      if (frame.done) throw new Error("PTY daemon closed its ownership connection")
      const response = decode(frame.value)
      if (response.type === "error") throw new Error(response.message)
      return response
    } finally {
      signal.removeEventListener("abort", abort)
    }
  }
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve)
      socket.once("error", reject)
      socket.once("close", () => reject(new Error("PTY ownership connection closed")))
    })
    const response = await exchange({ op: "own", instance_id: registration.instance_id, ticket }, signal)
    if (response.type !== "owned") throw new Error("PTY daemon does not support server ownership")
    socket.unref()
    return { socket, exchange }
  } catch (error) {
    socket.destroy()
    throw error
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

const oneShot = Effect.fn("PersistentPty.daemon.oneShot")(function* (
  registration: Registration,
  request: object,
  allowed?: Effect.Effect<boolean>,
) {
  const payload = yield* Effect.try({
    try: () => encode({ token: registration.token, request }),
    catch: (cause) => failure("protocol", cause),
  })
  let dispatched = false
  return yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: (signal) =>
        new Promise<net.Socket>((resolve, reject) => {
          const socket = net.createConnection({ path: registration.socket, signal })
          socket.once("connect", () => resolve(socket))
          socket.once("error", reject)
        }),
      catch: (cause) => failure("connect", cause),
    }),
    (socket) =>
      Effect.gen(function* () {
        // The socket and any reconnection must already be ready before admitting this frame.
        yield* admit(allowed)
        yield* Effect.try({
          try: () => {
            dispatched = true
            socket.write(payload)
          },
          catch: (cause) => failure("response", cause),
        })
        const first = yield* Effect.tryPromise({
          try: async (signal) => {
            const frames = decoder(socket)
            const abort = () => socket.destroy()
            signal.addEventListener("abort", abort, { once: true })
            try {
              const frame = await frames.next()
              if (frame.done) throw new Error("opencode-pty closed without response")
              return frame.value
            } finally {
              signal.removeEventListener("abort", abort)
            }
          },
          catch: (cause) => failure("response", cause),
        })
        const response = yield* Effect.try({
          try: () => decode(first),
          catch: (cause) => failure("response", cause),
        })
        if (response.type === "error") return yield* Effect.fail(responseError(response.message))
        return response
      }),
    (socket) => Effect.sync(() => socket.destroy()),
  ).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(5),
      orElse: () =>
        Effect.fail(
          new DaemonError({
            kind: dispatched ? "response" : "connect",
            message: "opencode-pty request timed out",
          }),
        ),
    }),
  )
})

async function subscribePromise(
  registration: Registration,
  id: number,
  input: SubscribeInput,
): Promise<DaemonAttachment> {
  const socket = net.createConnection(registration.socket)
  const frames = decoder(socket)
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve)
      socket.once("error", reject)
    })
    socket.write(
      encode({
        token: registration.token,
        request: {
          op: "subscribe",
          id,
          offset: input.cursor,
          attachment_id: input.attachmentID,
          role: input.role,
          takeover: input.takeover ?? false,
        },
      }),
    )
    const initial = await frames.next()
    if (initial.done) throw new Error("opencode-pty closed before attachment")
    const response = decode(initial.value)
    if (response.type === "error") throw responseError(response.message)
    if (response.type !== "attached") throw new Error(`unexpected opencode-pty response: ${response.type}`)
    let detached = false
    const pump = async () => {
      try {
        for await (const frame of frames) {
          if (frame[0] === 0) {
            if (frame.length < 17) throw new Error("invalid opencode-pty output frame")
            input.onEvent({
              type: "output",
              start: Number(frame.readBigUInt64BE(1)),
              end: Number(frame.readBigUInt64BE(9)),
              data: frame.subarray(17),
            })
            continue
          }
          const event = decode(frame)
          if (event.type === "resized")
            input.onEvent({
              type: "resized",
              cols: event.cols,
              rows: event.rows,
              generation: event.generation,
              checkpoint: Buffer.from(event.checkpoint_base64, "base64"),
            })
          if (event.type === "controller_changed")
            input.onEvent({
              type: "controller_changed",
              attachmentID: event.attachment_id ?? undefined,
              generation: event.generation,
            })
          if (event.type === "title_changed") input.onEvent({ type: "title_changed", title: event.title })
          if (event.type === "foreground_process_changed")
            input.onEvent({ type: "foreground_process_changed", process: event.process })
          if (event.type === "exited") {
            input.onEvent({
              type: "exited",
              exitCode: event.exit_code ?? undefined,
              finalOffset: event.final_offset,
            })
            return
          }
        }
      } finally {
        if (!detached) input.onEnd()
      }
    }
    let activated = false
    return {
      terminal: response.process,
      role: response.role,
      generation: response.generation,
      replay: {
        requestedOffset: response.requested_offset,
        availableOffset: response.available_offset,
        endOffset: response.end_offset,
        truncated: response.truncated,
        data: Buffer.from(response.replay_base64, "base64"),
      },
      activate() {
        if (activated || detached) return
        activated = true
        void pump().catch(() => {})
      },
      detach() {
        if (detached) return
        detached = true
        socket.destroy()
      },
    }
  } catch (error) {
    socket.destroy()
    throw error
  }
}

async function waitPromise(registration: Registration, id: number, signal: AbortSignal): Promise<Exited> {
  const socket = net.createConnection({ path: registration.socket })
  const abort = () => socket.destroy()
  signal.addEventListener("abort", abort, { once: true })
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve)
      socket.once("error", reject)
    })
    socket.write(encode({ token: registration.token, request: { op: "wait", id } }))
    const frame = await decoder(socket).next()
    // The connection was open, so a missing reply means the daemon went away while the process ran.
    if (frame.done) throw failure("connect", "opencode-pty closed before the process exited")
    const response = decode(frame.value)
    if (response.type === "error") throw responseError(response.message)
    if (response.type !== "exited") throw failure("response", `unexpected opencode-pty response: ${response.type}`)
    return response
  } finally {
    signal.removeEventListener("abort", abort)
    socket.destroy()
  }
}

function encode(value: unknown) {
  const payload = Buffer.from(JSON.stringify(value))
  if (payload.length > MaxFrameBytes) throw new Error("opencode-pty frame too large")
  const output = Buffer.allocUnsafe(payload.length + 4)
  output.writeUInt32BE(payload.length)
  payload.copy(output, 4)
  return output
}

async function* decoder(socket: net.Socket) {
  let pending = Buffer.alloc(0)
  for await (const value of socket) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value)
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk])
    while (pending.length >= 4) {
      const length = pending.readUInt32BE(0)
      if (length > MaxFrameBytes) throw new Error("opencode-pty frame too large")
      if (pending.length < length + 4) break
      yield pending.subarray(4, length + 4)
      pending = pending.subarray(length + 4)
    }
  }
  if (pending.length !== 0) throw new Error("opencode-pty truncated frame")
}

const decodeWireResponse = Schema.decodeUnknownSync(Schema.fromJsonString(WireResponse))

function decode(payload: Uint8Array) {
  return decodeWireResponse(Buffer.from(payload).toString("utf8"))
}

function responseError(message: string) {
  return new DaemonError({ kind: message === "authentication failed" ? "registration" : "request", message })
}

function failure(kind: DaemonError["kind"], cause: unknown) {
  return new DaemonError({ kind, message: cause instanceof Error ? cause.message : String(cause) })
}
