export * as UpdateNotifier from "./update-notifier"

import { addAbortListener } from "node:events"
import { isDeepStrictEqual } from "node:util"
import fs from "node:fs/promises"
import path from "node:path"
import { policyPath } from "@loginom-ai-agent/loginom-host/admin-policy"
import { Product } from "@loginom-ai-agent/product"
import { policyFeedTargetAllowed, resolveUpdateSettings } from "@loginom-ai-agent/product/update-policy"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { verifyUpdateSignature } from "@loginom-ai-agent/product/update-signature"
import { LOGINOM_AI_AGENT_VERSION } from "./version"
import { NetworkMode } from "./network-mode"

export { policyPath }

// Loginom AI Agent (B2.7d): the CLI announces signed updates from the machine feed or the build's product feed.
// Nothing here may import `@opencode/util/global`: the entry calls this right after applying the profile.

const day = 24 * 60 * 60 * 1000

// Runs alongside the command and ends with the process. Optional dependencies let tests use real signed HTTP responses
// without global mocks.
export async function notify(input: {
  data: string
  config: string
  signal?: AbortSignal
  feed?: string
  current?: string
  env?: NodeJS.ProcessEnv
  isTTY?: boolean
  platform?: NodeJS.Platform
  arch?: string
  policy?: MachinePolicy.Result
  policyFile?: string
  publicKeys?: readonly string[]
  now?: number
  timeout?: number
  write?: (text: string) => void
  request?: (url: URL, init: RequestInit) => Promise<Response>
}) {
  const env = input.env ?? process.env
  const feed = input.feed ?? Product.updateFeed
  if (
    !(input.isTTY ?? process.stderr.isTTY) ||
    input.signal?.aborted ||
    env.LOGINOM_AI_AGENT_NO_UPDATE_NOTIFIER === "1" ||
    [
      "CI",
      "CONTINUOUS_INTEGRATION",
      "BUILD_NUMBER",
      "RUN_ID",
      "GITHUB_ACTIONS",
      "GITLAB_CI",
      "TF_BUILD",
      "TEAMCITY_VERSION",
      "JENKINS_URL",
    ].some((name) => !!env[name] && !["0", "false"].includes(env[name]!.toLowerCase()))
  )
    return

  const controller = new AbortController()
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(input.timeout ?? 2500),
    ...(input.signal ? [input.signal] : []),
  ])
  let attempt: { marker: string; now: number; signal: AbortSignal; changed: Error } | undefined
  try {
    const current = input.current ?? LOGINOM_AI_AGENT_VERSION
    if (!releaseVersion(current)) return
    const platform = input.platform ?? process.platform
    const policyFile = input.policyFile ?? policyPath(platform, env)
    const profileSettings = path.join(input.config, "updates.json")
    const readSource = async () => {
      const snapshot = input.policy ?? (input.policyFile
        ? await fs.readFile(policyFile, { encoding: "utf8", signal }).then(
          (text) => MachinePolicy.parse(text, policyFile),
          (error: unknown): MachinePolicy.Result => ({
            file: policyFile,
            ...(error instanceof Error && "code" in error && error.code === "ENOENT"
              ? { kind: "absent" }
              : { kind: "invalid", reason: "read" }),
          }),
        )
        : await MachinePolicy.read(signal))
      if (snapshot.kind === "invalid") return
      const policy = snapshot.kind === "valid" ? snapshot.fields : {}
      const network = await NetworkMode.read(input.config, { kind: "absent", file: snapshot.file })
      if (policy.updates === "off" || policy.network === "intranet" || network === "intranet") return
      const config = await readSettings(profileSettings, signal)
      const preference = policy.channel ?? config.channel ?? "stable"
      if (preference !== "stable" && preference !== "unstable") return
      return resolveUpdateSettings({ network, policy, feed, preference }).source
    }

    const source = await readSource()
    if (!source) return
    const base = source.feed

    const marker = path.join(input.data, "update-notifier.json")
    const previous = await readSettings(marker, signal).catch(() => ({ checkedAt: undefined }))
    const now = input.now ?? Date.now()
    if (typeof previous.checkedAt === "number" && now - previous.checkedAt < day) return

    const changed = Error("LOGINOM_UPDATE_SOURCES_CHANGED")
    using watch = NetworkMode.watchChanges(async () => isDeepStrictEqual(await readSource(), source), signal, changed)
    await watch.check()
    attempt = { marker, now, signal: watch.signal, changed }

    // Bun fetch uses the same HTTP(S)_PROXY / NO_PROXY environment as the rest of the CLI.
    const policyBase = source.kind === "policy" ? source.base : undefined
    const read = (file: string, limit: number) => readFeed(new URL(file, base), watch, limit, policyBase, input.request)
    const bytes = await read("cli.json", 64 * 1024)
    const signature = await read("cli.json.sig", 1024)
    await watch.check()
    if (!verifyUpdateSignature(bytes, signature.toString("utf8"), input.publicKeys)) return

    const manifest: unknown = JSON.parse(bytes.toString("utf8"))
    if (!record(manifest) || !releaseVersion(manifest.version) || !releaseVersion(manifest.minSupportedVersion)) return
    if (Bun.semver.order(manifest.minSupportedVersion, manifest.version) > 0) return
    if (Bun.semver.order(manifest.version, current) <= 0) return
    if (!record(manifest.downloads)) return
    const download = manifest.downloads[`${platform}-${input.arch ?? process.arch}`]
    if (
      !record(download) ||
      typeof download.url !== "string" ||
      /[\x00-\x1f\x7f-\x9f]/.test(download.url) ||
      typeof download.sha256 !== "string" ||
      !/^[a-fA-F0-9]{64}$/.test(download.sha256)
    )
      return
    const url = new URL(download.url, base)
    if (url.protocol !== "https:" || url.username || url.password) return
    if (source.kind === "policy" && !policyFeedTargetAllowed(url, source.base)) return
    signal.throwIfAborted()
    const warning =
      Bun.semver.order(current, manifest.minSupportedVersion) < 0
        ? "Текущая версия CLI больше не поддерживается сервером. Обновите CLI. "
        : ""
    await watch.check()
    const line = `${warning}Доступно обновление CLI до версии ${manifest.version}. Скачать: ${url.href}\n`
    if (input.write) return input.write(line)
    // The CLI ends its streams before it exits; a notice that comes after that is dropped.
    if (!process.stderr.writableEnded) process.stderr.write(line)
  } catch {
    // Network, signature, policy, and storage failures never affect the command or its output.
  } finally {
    // Genuine transport failures are throttled. A revoked source can be checked again after the policy is restored.
    if (attempt && attempt.signal.reason !== attempt.changed)
      await fs.writeFile(attempt.marker, JSON.stringify({ checkedAt: attempt.now }), { mode: 0o600 }).catch(() => undefined)
    controller.abort()
  }
}

async function readSettings(file: string, signal: AbortSignal) {
  const text = await fs.readFile(file, { encoding: "utf8", signal }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "{}"
    throw error
  })
  const value: unknown = JSON.parse(text)
  if (!record(value)) throw new Error("Invalid update settings")
  return value
}

async function readFeed(
  url: URL,
  watch: Pick<ReturnType<typeof NetworkMode.watchChanges>, "signal" | "check">,
  limit: number,
  policyBase: string | undefined,
  request: (url: URL, init: RequestInit) => Promise<Response> = fetch,
) {
  const { signal } = watch
  const init: RequestInit = { signal, redirect: policyBase ? "manual" : "error", headers: { "Cache-Control": "no-cache" } }
  await watch.check()
  let response = await request(url, init)
  for (let redirects = 0; policyBase && [301, 302, 303, 307, 308].includes(response.status); redirects++) {
    const location = response.headers.get("location")
    const target = location && URL.parse(location, url)
    await response.body?.cancel()
    if (!target || redirects >= 5 || !policyFeedTargetAllowed(target, policyBase))
      throw new Error("Update feed redirect rejected")

    await watch.check()
    url = target
    response = await request(url, init)
  }
  if (!response.ok || !response.body) throw new Error("Update feed unavailable")
  const chunks: Uint8Array[] = []
  const state = { size: 0 }
  const reader = response.body.getReader()
  const cancel = addAbortListener(signal, () => void reader.cancel().catch(() => undefined))
  try {
    signal.throwIfAborted()
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      state.size += chunk.value.length
      if (state.size > limit) throw new Error("Update feed too large")
      chunks.push(chunk.value)
    }
  } finally {
    cancel[Symbol.dispose]()
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  signal.throwIfAborted()
  return Buffer.concat(chunks)
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

// A release `X.Y.Z` whose parts are exact integers, as `semver.valid` required in 0.4.
function releaseVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value) &&
    value.split(".").every((part) => Number.isSafeInteger(Number(part)))
  )
}
