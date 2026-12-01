// Loginom AI Agent (B4.13, decision В-97 п. 4): Desktop 0.4 kept the Loginom connection in `<userData>/loginom/connection`
// with Electron's safeStorage (plaintext on Linux, DPAPI on Windows, the Keychain on macOS). OpenCode 2 runs the Host in
// Desktop's service, in `<data>/loginom` of the service's profile (B2.3), and the Host there knows one codec,
// `cliCredentials`. Before the service starts, the main process moves the active 0.4 connection there once, as a new
// generation. On Windows and macOS the 0.4 store is only read: 0.4 after a rollback finds it as it left it. On Linux 0.4
// kept the password as plaintext: once the service's connection is sealed in Secret Service and opens with its key, the
// 0.4 records keep only their metadata (SEC-01, owner 30.11), and 0.4 after a rollback asks for the password again.
export * as CredentialMigration from "./credential-migration"

import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { cliCredentials } from "@loginom-ai-agent/loginom-host/connection/cli-credentials"
import { connectionStore } from "@loginom-ai-agent/loginom-host/connection/connection-store"
import { credentials } from "@loginom-ai-agent/loginom-host/connection/credentials"
import { Option, Schema } from "effect"
import { serviceData } from "../service/service-identity"

export type Outcome =
  | { readonly state: "none" | "current" | "reset" }
  | { readonly state: "moved"; readonly generation: number }
  | { readonly state: "failed"; readonly step: "read" | "write" | "erase"; readonly reason: string }

const completed = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ state: Schema.Literal("complete") })),
)

const sealedRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ secrets: Schema.Struct({ protection: Schema.Literal("secret-service") }) })),
)

/**
 * Moves the 0.4 connection of `userData` into the store of Desktop's service and says what happened, without a secret:
 * `none` — 0.4 has no connection; `current` — the service already has one, moved before or saved in OpenCode 2;
 * `reset` — 0.4.0 would have removed it; `moved` — the new generation; `failed` — the step and a code, `erase` when the
 * service has the connection but the 0.4 password on Linux stays until a later start. Never rejects.
 * `protection` is Electron's safeStorage, `resources` the application's Loginom resources, which the service's Host
 * also gets: the Keychain helper of `cliCredentials` lives there.
 */
export async function migrate(input: {
  platform: NodeJS.Platform
  protection: Parameters<typeof credentials>[1]
  userData: string
  resources: string
}): Promise<Outcome> {
  const source = path.join(input.userData, "loginom", "connection")
  const root = path.join(serviceData(), "loginom")
  const target = path.join(root, "connection")

  // Files, not stores: a store creates its directories, and reading or writing a record may ask safeStorage, DPAPI or
  // the Keychain. A start with nothing to move touches neither store.
  if (!(await exists(path.join(source, "connection.json")))) return { state: "none" }

  const from = connectionStore(source, credentials(input.platform, input.protection))

  // The codec of Desktop's service Host (SEC-01): on Linux it seals the record with the Host's Secret Service key
  // before the first write, and without Secret Service nothing with the secrets reaches the service's profile.
  // Built where it is used: an unsupported platform must fail as a step, not reject.
  const service = () =>
    connectionStore(target, cliCredentials(input.platform, { root, resources: input.resources, desktop: true }))

  // A move done before, perhaps cut short before the 0.4 password was erased, or a connection saved in OpenCode 2.
  if ((await exists(path.join(target, "connection.json"))) || (await exists(path.join(target, "pending.json"))))
    return erase(input.platform, target, from, service, { state: "current" })

  const read = await Promise.all([from.read(), from.latestGeneration(), migrated(source)]).catch((error: Error) =>
    failed("read", error),
  )

  if ("state" in read) return read
  const [active, latest, marked] = read

  if (!active) return { state: "none" }

  // The service's store is new, and its own `initialize` marks it migrated to 0.4.0 before the first generation, so the
  // Host keeps a connection to any stand. 0.4.0 removed a connection to a stand other than app.loginom.ai from a profile
  // it had not marked yet (`initialize` in loginom-host/src/connection/connection-store.ts); such a connection does not
  // move.
  if (!marked && (!URL.canParse(active.url) || new URL(active.url).hostname !== "app.loginom.ai"))
    return { state: "reset" }

  const moved = await Promise.resolve()
    .then(async () => {
      const to = service()
      // Newer than every 0.4 generation and than a generation an interrupted move left unactivated.
      const generation = Math.max(latest, active.generation, await to.latestGeneration()) + 1
      await to.stage({ ...active, generation })
      await to.activate(generation)

      return { state: "moved" as const, generation }
    })
    .catch((error: Error) => failed("write", error))

  if (moved.state === "failed") return moved

  return erase(input.platform, target, from, service, moved)
}

// Linux only, and only once the service's active record is sealed with Secret Service and its key opens it: a service
// record still in plaintext is sealed by its Host when it starts, and the next start erases. A failure leaves 0.4 as is.
async function erase(
  platform: NodeJS.Platform,
  target: string,
  from: ReturnType<typeof connectionStore>,
  service: () => ReturnType<typeof connectionStore>,
  done: Outcome,
): Promise<Outcome> {
  if (platform !== "linux") return done

  // Once nothing is left to erase, no start asks Secret Service again. Linux 0.4 records read without it.
  if (!(await from.holdsSecrets().catch(() => true))) return done
  const text = await readFile(path.join(target, "connection.json"), "utf8").catch(() => "")

  if (Option.isNone(sealedRecord(text))) return done

  return Promise.resolve()
    .then(() => service().read())
    // The service's file may have gone between the two reads; without a record it opened, 0.4 keeps the password.
    .then((active) => {
      if (!active) throw Error("LOGINOM_STORE_INVALID")
    })
    .then(() => from.eraseSecrets())
    .then(
      () => done,
      (error: Error) => failed("erase", error),
    )
}

function exists(file: string) {
  return stat(file).then(
    () => true,
    () => false,
  )
}

async function migrated(directory: string) {
  const text = await readFile(path.join(directory, "v040-migration.json"), "utf8").catch(() => "")

  return Option.isSome(completed(text))
}

// Only a code reaches the outcome and the log: a message can quote what it failed on, such as decrypted JSON.
function failed(step: "read" | "write" | "erase", error: Error) {
  const reason =
    error instanceof Error && /^LOGINOM_[A-Z_]+$/.test(error.message)
      ? error.message
      : step === "read"
        ? "LOGINOM_STORE_READ_FAILED"
        : "LOGINOM_STORE_WRITE_FAILED"

  return { state: "failed" as const, step, reason }
}
