export * as CliProfile from "./profile"

import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { Product, productChannel } from "@loginom-ai-agent/product"
import { cliProfile, cliProfileService, profilePaths } from "@loginom-ai-agent/product/cli-profile"
import { Effect, Option, Schema } from "effect"
import { LOGINOM_AI_AGENT_CHANNEL } from "./version"
import { protectWindowsProfile } from "./profile-windows"

// Loginom AI Agent (B2.7c, G2): profiles of the product CLI, as in 0.4 (`a080f7725c:packages/opencode/src/cli/profile.ts`).
// The product CLI entry (`loginom-cli.ts`) applies a profile before the CLI loads: its data, config, state and cache live
// in the profile root, and it has its own service. The server of the profile holds its writer latch. Nothing here may
// import `@opencode/util/global`: it fixes its paths on import, after `apply`.

// The product channel of this build, read as `util/src/global.ts` reads it.
const channel = productChannel(LOGINOM_AI_AGENT_CHANNEL === "latest" ? "prod" : LOGINOM_AI_AGENT_CHANNEL)

const decodeMarker = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      format: Schema.Literal("loginom-cli"),
      version: Schema.Literal(1),
      channel: Schema.Literal(channel),
    }),
  ),
)
const pid = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 0x7fffffff }))
const decodeOwner = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ pid, nonce: Schema.String, service: Schema.Boolean })),
)
const LegacyOwner = Schema.Struct({
  format: Schema.Literal("loginom-cli-writer"),
  version: Schema.Literal(1),
  pid,
  nonce: Schema.String,
  start: Schema.Number,
  host: Schema.String,
  platform: Schema.String,
  machine: Schema.optionalKey(Schema.NonEmptyString),
  linux: Schema.optionalKey(
    Schema.Struct({
      boot: Schema.String.check(Schema.isPattern(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)),
      namespace: Schema.NonEmptyString,
      ticks: Schema.String.check(Schema.isPattern(/^\d+$/)),
    }),
  ),
})
const decodeLegacyOwner = Schema.decodeUnknownOption(Schema.fromJsonString(LegacyOwner))

/**
 * Applies the CLI profile to this process and to every process it starts: the absolute `LOGINOM_AI_AGENT_CLI_PROFILE`,
 * or the default profile of the channel. Fails with a `PROFILE_*` code when the root cannot be a profile.
 */
export function apply(env: NodeJS.ProcessEnv = process.env) {
  const paths = open(cliProfile({ channel, root: env.LOGINOM_AI_AGENT_CLI_PROFILE, env }).root)
  const service = cliProfileService(paths.root, channel)
  // A CLI started from a Desktop terminal or a service's tool inherits their settings (B1.3a). Each one is replaced, not
  // kept when present, so it can neither redirect the profile's writes, nor supply its configuration, nor pick its service.
  delete env.LOGINOM_AI_AGENT_AUTH_CONTENT
  delete env.LOGINOM_AI_AGENT_CONFIG
  delete env.LOGINOM_AI_AGENT_CONFIG_CONTENT
  Object.assign(env, {
    LOGINOM_AI_AGENT_CLI_ROOT: paths.root,
    LOGINOM_AI_AGENT_CONFIG_DIR: paths.config,
    LOGINOM_AI_AGENT_DB: path.join(paths.data, Product.database),
    LOGINOM_AI_AGENT_SERVICE_IDENTITY: service.identity,
    LOGINOM_AI_AGENT_SERVICE_PORT: String(service.port),
  })
  return paths
}

/** The profile of this process: applied here or by the process that started it. */
export function current() {
  const root = process.env.LOGINOM_AI_AGENT_CLI_ROOT
  return root ? profilePaths(root) : undefined
}

/**
 * Holds the writer latch of the profile for the server's scope. A service that finds the profile's service starting in
 * another process leaves, as it does when it finds it listening (`"incumbent"`), and its client waits for that service.
 * Any other second writer fails with `PROFILE_BUSY` and exit code 3, as a second CLI process did in 0.4 (design §10).
 */
export const hold = Effect.fnUntraced(function* (root: string, service: boolean) {
  return yield* Effect.acquireRelease(
    Effect.tryPromise({ try: () => take(root, service), catch: (error) => error }),
    (latch) =>
      Effect.tryPromise(() => latch.release()).pipe(
        Effect.catch((cause) => Effect.logWarning("failed to release the CLI profile writer latch", { cause })),
      ),
  ).pipe(
    Effect.as("held" as const),
    Effect.catchIf(
      (error) => error instanceof Busy && service && error.owner?.service === true,
      () => Effect.succeed("incumbent" as const),
    ),
    // The CLI keeps this code when the server fails (`index.ts`), and a client keeps its private server's.
    Effect.tapError((error) =>
      Effect.sync(() => {
        if (error instanceof Busy) process.exitCode = 3
      }),
    ),
  )
})

export class Busy extends Error {
  constructor(
    readonly root: string,
    readonly owner?: { readonly pid: number; readonly service?: boolean; readonly host?: string },
    detail?: string,
  ) {
    const process = owner ? ` (pid ${owner.pid}${owner.host ? ` on ${owner.host}, 0.4.x writer` : ""})` : ""
    const state = owner || !detail ? `is open in another process${process}` : "is locked"
    super(`PROFILE_BUSY: the CLI profile ${root} ${state}${detail ? `. ${detail}` : ""}`)
  }
}

/**
 * Takes the profile's writer latch, shared with the 0.4 CLI. A 0.4.x latch can be reclaimed on Linux after checking
 * the owner's machine and process identity and confirming that its run has finished (design §6.3).
 */
export async function take(root: string, service: boolean, retry = true): Promise<{ release(): Promise<void> }> {
  const lock = path.join(root, ".writer")
  const ownerFile = path.join(lock, "owner")
  const nonce = randomUUID()
  const next = JSON.stringify({ pid: process.pid, nonce, service })
  if (await fsp.mkdir(lock, { mode: 0o700 }).then(() => true, existing)) {
    await fsp.writeFile(ownerFile, next, { flag: "wx", mode: 0o600 })
    return { release: () => release(lock, nonce) }
  }
  const manual = `confirm that no process is using this profile before removing ${lock} and retrying.`
  const text = await fsp.readFile(ownerFile, "utf8").catch((error: unknown) => {
    if (code(error) === "ENOENT") return undefined
    throw new Busy(root, undefined, `The writer latch owner cannot be read. First ${manual}`)
  })
  if (text === undefined)
    throw new Busy(root, undefined, `The writer latch has no owner file. Wait for any startup to finish, or ${manual}`)
  const owner = Option.getOrUndefined(Option.orElse(decodeOwner(text), () => decodeLegacyOwner(text)))
  if (!retry || !owner) throw new Busy(root, owner)
  if ("host" in owner) {
    const problem = await legacyRecoveryProblem(root, owner).catch(() => "The 0.4.x processes could not be checked.")
    if (problem) throw new Busy(root, owner, `${problem} Stop remaining processes, then retry. If needed, ${manual}`)
    // The 0.4 CLI uses the same exclusive claim while replacing its owner.
    const claim = path.join(lock, "takeover")
    await fsp.writeFile(claim, next, { flag: "wx", mode: 0o600 }).catch((error: unknown) => {
      if (code(error) !== "EEXIST" && code(error) !== "ENOENT") throw error
      throw new Busy(root, owner, `The writer latch is being taken over. Wait and retry. If needed, ${manual}`)
    })
    try {
      if ((await fsp.readFile(ownerFile, "utf8")) !== text) throw new Busy(root, owner)
      await fsp.rename(claim, ownerFile)
    } catch (error) {
      await fsp.unlink(claim)
      throw error
    }
    return { release: () => release(lock, nonce) }
  }
  if (!gone(owner.pid)) throw new Busy(root, owner)
  await clear(lock, text, root)
  return take(root, service, false)
}

// Moves the dead owner's file aside and removes the latch. Only the process that created `.writer` writes its owner, so
// a moved file that is not the dead one belongs to a process that took the latch meanwhile and is put back.
async function clear(lock: string, text: string, root: string) {
  const owner = path.join(lock, "owner")
  const moved = path.join(lock, `owner.${randomUUID()}`)
  if (!(await fsp.rename(owner, moved).then(() => true, missing))) return
  if ((await fsp.readFile(moved, "utf8")) !== text) {
    await fsp.rename(moved, owner)
    throw new Busy(root)
  }
  await fsp.rm(moved)
  await fsp.rmdir(lock).catch(() => undefined)
}

async function release(lock: string, nonce: string) {
  const owner = path.join(lock, "owner")
  if (Option.getOrUndefined(decodeOwner(await fsp.readFile(owner, "utf8")))?.nonce !== nonce)
    throw new Error("PROFILE_OWNER_CHANGED")
  await fsp.unlink(owner)
  await fsp.rmdir(lock)
}

async function legacyRecoveryProblem(root: string, owner: typeof LegacyOwner.Type) {
  const unverified = "The 0.4.x owner and its run cannot be verified on this machine."
  if (
    process.platform !== "linux" ||
    owner.platform !== process.platform ||
    owner.host !== os.hostname() ||
    !owner.machine ||
    !owner.linux
  )
    return unverified
  const machine =
    (await fsp.readFile("/etc/machine-id", "utf8").catch(() => "")).trim() ||
    (await fsp.readFile("/var/lib/dbus/machine-id", "utf8")).trim()
  const [boot, namespace, self] = await Promise.all([
    fsp.readFile("/proc/sys/kernel/random/boot_id", "utf8"),
    fsp.readlink("/proc/self/ns/pid"),
    fsp.readlink("/proc/self"),
  ])
  if (!boot.trim() || owner.machine !== machine || owner.linux.namespace !== namespace || self !== String(process.pid))
    return unverified
  const previous = await linuxProcess(owner.pid)
  if (previous?.ticks === owner.linux.ticks && owner.linux.boot === boot.trim() && !previous.exited)
    return "The 0.4.x owner is still running."
  const inside = (value: string) => value === root || value.startsWith(root + path.sep)
  for (const entry of await fsp.readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue
    const pid = Number(entry)
    if (pid === process.pid || pid <= 1) continue
    const proc = `/proc/${pid}`
    try {
      if ((await fsp.stat(proc)).uid !== process.getuid?.()) continue
      const stat = await linuxProcess(pid)
      if (!stat || stat.exited) continue
      const args = (await fsp.readFile(`${proc}/cmdline`, "utf8")).split("\0")
      const browser = args.find((arg) => arg.startsWith("--user-data-dir="))?.slice("--user-data-dir=".length)
      const runtime = args.slice(1).some((arg) => arg.endsWith("-entry.mjs") || path.basename(arg) === "node-host.mjs")
      if (browser && inside(browser)) return `A browser still uses the profile (pid ${pid}).`
      if (
        !runtime &&
        !browser &&
        !/^(?:chrome|chromium|chrome-headless-shell|headless_shell)$/.test(path.basename(args[0] ?? ""))
      )
        continue
      const [cwd, environment] = await Promise.all([
        fsp.readlink(`${proc}/cwd`),
        fsp.readFile(`${proc}/environ`, "utf8"),
      ])
      const directories = environment
        .split("\0")
        .map((arg) => /^(?:LOGINOM_AI_AGENT_CLI_ROOT|TMPDIR|TMP|TEMP)=(\/.*)$/.exec(arg)?.[1])
        .filter((directory) => directory !== undefined)
      if (browser && path.isAbsolute(browser)) directories.push(browser)
      if (inside(cwd) || directories.some(inside)) return `A process still uses the profile (pid ${pid}).`
      // The old CLI could give Node a symlink to its temporary directory.
      for (const directory of directories) {
        const resolved = await fsp.realpath(directory).catch((error: unknown) => {
          if (code(error) === "ENOENT") return undefined
          throw error
        })
        if (resolved && inside(resolved)) return `A process still uses the profile (pid ${pid}).`
      }
    } catch (error) {
      if (code(error) !== "ENOENT" && code(error) !== "ESRCH") throw error
      const current = await linuxProcess(pid)
      if (current && !current.exited) throw error
    }
  }
}

async function linuxProcess(pid: number) {
  const stat = await fsp.readFile(`/proc/${pid}/stat`, "utf8").catch((error: unknown) => {
    if (code(error) === "ENOENT" || code(error) === "ESRCH") return undefined
    throw error
  })
  if (stat === undefined) return
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
  const ticks = fields[19]
  if (!fields[0] || !ticks || !/^\d+$/.test(ticks)) throw new Error("PROFILE_OWNER_UNREADABLE")
  return { ticks, exited: fields[0] === "Z" || fields[0] === "X" }
}

function gone(pid: number) {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return code(error) === "ESRCH"
  }
}

function existing(error: unknown) {
  if (code(error) === "EEXIST") return false
  throw error
}

function missing(error: unknown) {
  if (code(error) === "ENOENT") return false
  throw error
}

function code(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined
}

// Opens the profile root without its writer latch, because the clients of the profile's service open it too. A Desktop
// directory is never a CLI profile, and unknown data is never adopted.
function open(root: string) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  const canonical = fs.realpathSync.native(root)
  const name = path.basename(canonical)
  if (
    Object.values(Product.channels).some((value) => value === name) ||
    [Product.slug, `${Product.slug}-dev`, `${Product.slug}-beta`].includes(name)
  )
    throw new Error("PROFILE_DESKTOP_ROOT")
  if (process.platform === "win32") protectWindowsProfile(canonical)
  owned(fs.statSync(canonical))
  admit(canonical)
  const paths = profilePaths(canonical)
  ;[paths.config, paths.data, paths.state, paths.cache, paths.tmp, paths.loginom].forEach((directory) => {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    const info = fs.lstatSync(directory)
    if (!info.isDirectory() || fs.realpathSync.native(directory) !== directory) throw new Error("PROFILE_PATH_INVALID")
    owned(info)
  })
  return paths
}

// A profile is private to its user, as in 0.4. On Windows the ACL check is `protectWindowsProfile`, run in `open`.
function owned(info: fs.Stats) {
  if (process.platform === "win32") return
  if ((process.getuid && info.uid !== process.getuid()) || (info.mode & 0o077) !== 0)
    throw new Error("PROFILE_PERMISSIONS_INVALID")
}

// A profile is an empty directory or one this CLI marked (`cli-profile.json` of 0.4). Clients of one service may open a
// new profile together: the marker is created exclusively, and whoever loses reads the winner's.
function admit(root: string) {
  const marker = path.join(root, "cli-profile.json")
  const entries = fs.readdirSync(root)
  if (!entries.includes("cli-profile.json")) {
    if (entries.some((name) => name !== ".writer")) throw new Error("PROFILE_FORMAT_INVALID")
    create(marker, JSON.stringify({ format: "loginom-cli", version: 1, channel }))
  }
  if (fs.lstatSync(marker).isSymbolicLink() || Option.isNone(decodeMarker(fs.readFileSync(marker, "utf8"))))
    throw new Error("PROFILE_FORMAT_INVALID")
}

function create(file: string, content: string) {
  try {
    fs.writeFileSync(file, content, { flag: "wx", mode: 0o600 })
  } catch (error) {
    existing(error)
  }
}
