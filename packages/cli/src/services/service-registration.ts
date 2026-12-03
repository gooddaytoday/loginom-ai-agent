export * as ServiceRegistration from "./service-registration"

import { isRegisteredServiceAlive, Service, serviceProcessStart, withRegistrationLock, type Info } from "@opencode/client/effect/service"
import { Flock } from "@opencode/util/flock"
import { createServer, isIP } from "node:net"
import path from "node:path"
import { Effect, Exit, FileSystem, Option, Schedule, Schema, Scope } from "effect"
import { HttpServer } from "effect/http"
import { NetAddress } from "effect/net"
import { LOGINOM_AI_AGENT_VERSION } from "../version"

const infoJson = Schema.fromJsonString(Service.Info)
const encodeInfo = Schema.encodeEffect(infoJson)
const decodeInfo = Schema.decodeUnknownEffect(infoJson)

// Separate from the registration write lock, which onListen takes while this lease is held.
export const lockStartup = Effect.fnUntraced(function* (file: string) {
  const scope = yield* Scope.fork(yield* Scope.Scope)
  const fileName = path.basename(file)
  const name = process.platform === "win32" ? fileName.toLowerCase() : fileName
  yield* Effect.acquireRelease(
    Effect.tryPromise(() =>
      Flock.acquire(`service-startup:${name}`, {
        dir: path.dirname(file),
        timeoutMs: 65_000,
        baseDelayMs: 10,
        maxDelayMs: 100,
      }),
    ),
    (lock) => Effect.promise(() => lock.release()),
  ).pipe(Effect.provideService(Scope.Scope, scope))
  return Scope.close(scope, Exit.void)
})

const liveOwner = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(file).pipe(
    Effect.catchIf((error) => error.reason._tag === "NotFound", () => Effect.succeed(undefined)),
  )
  if (text === undefined) return
  const info = yield* decodeInfo(text).pipe(Effect.option)
  if (Option.isNone(info) || !(yield* Effect.promise(() => isRegisteredServiceAlive(info.value)))) return
  return { info: info.value, text }
})

export class Occupied extends Error {
  constructor(owner: Info) {
    super(`Managed service PID ${owner.pid} still owns its registration`)
  }
}

const occupied = (owner: Info) => Effect.fail(new Occupied(owner))

// Verify the old address before this process can bind it. Publication checks the same registration under the lock.
export const prepareStartup = Effect.fnUntraced(function* (file: string) {
  const observed = yield* liveOwner(file)
  if (!observed) return
  if (observed.info.processStart !== undefined) return yield* occupied(observed.info)

  return yield* withRegistrationLock(
    file,
    Effect.gen(function* () {
      const owner = yield* liveOwner(file)
      if (!owner) return
      if (owner.info.processStart !== undefined || !(yield* Effect.promise(() => legacyAddressVacant(owner.info.url))))
        return yield* occupied(owner.info)

      return owner.text
    }),
  )
})

function legacyAddressVacant(address: string) {
  const url = URL.parse(address)
  if (url?.protocol !== "http:") return Promise.resolve(false)
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1")
  if (!isIP(host)) return Promise.resolve(false)

  return new Promise<boolean>((resolve) => {
    const server = createServer((connection) => connection.destroy())
    server.once("error", () => resolve(false))
    server.listen({ host, port: Number(url.port || "80"), exclusive: true }, () =>
      server.close((error) => resolve(error === undefined)),
    )
  })
}

export const register = Effect.fnUntraced(function* (options: {
  readonly address: NetAddress.SocketAddress
  readonly password: string
  readonly id: string
  readonly file: string
  readonly vacantLegacyRegistration?: string
  readonly shutdown: Effect.Effect<void>
}) {
  const fs = yield* FileSystem.FileSystem
  const temp = options.file + "." + options.id + ".tmp"
  yield* fs.makeDirectory(path.dirname(options.file), { recursive: true })
  const info = {
    id: options.id,
    version: LOGINOM_AI_AGENT_VERSION,
    url: HttpServer.formatAddress(options.address),
    pid: process.pid,
    processStart: yield* Effect.promise(() => serviceProcessStart(process.pid)),
    password: options.password,
  }
  const encoded = yield* encodeInfo(info)
  const current = fs.readFileString(options.file).pipe(Effect.flatMap(decodeInfo))
  const owns = (found: Info) =>
    found.id === info.id &&
    found.version === info.version &&
    found.url === info.url &&
    found.pid === info.pid &&
    found.processStart === info.processStart &&
    found.password === info.password
  yield* withRegistrationLock(
    options.file,
    Effect.gen(function* () {
      const owner = yield* liveOwner(options.file)
      if (owner && owner.text !== options.vacantLegacyRegistration) return yield* occupied(owner.info)
      yield* fs.writeFileString(temp, encoded, { mode: 0o600 })
      // Windows rename can fail with EPERM while a contender or test polls the registration file.
      yield* fs.rename(temp, options.file).pipe(Effect.retry({ times: 20, schedule: Schedule.spaced("10 millis") }))
    }),
  )
  yield* current.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("managed service registration check failed; shutting down", {
        cause,
        serviceID: options.id,
        servicePID: process.pid,
        registration: options.file,
      }).pipe(Effect.andThen(Effect.failCause(cause))),
    ),
    Effect.tap((found) =>
      owns(found)
        ? Effect.void
        : Effect.logWarning("managed service registration replaced; shutting down", {
            serviceID: options.id,
            servicePID: process.pid,
            registration: options.file,
            observedServiceID: found.id,
            observedServicePID: found.pid,
            observedVersion: found.version,
            observedURL: found.url,
          }),
    ),
    Effect.filterOrFail(owns),
    Effect.repeat(Schedule.spaced("5 seconds")),
    Effect.ignore,
    Effect.andThen(options.shutdown),
    Effect.forkScoped,
  )
  return withRegistrationLock(
    options.file,
    current.pipe(Effect.flatMap((found) => (owns(found) ? fs.remove(options.file) : Effect.void))),
  ).pipe(Effect.ignore)
})
