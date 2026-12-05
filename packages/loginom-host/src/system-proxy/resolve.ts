import { hostname } from "node:os"
import { WINDOWS_POWERSHELL_TIMEOUT_MS } from "../windows-powershell"

import { proxyHostPort } from "./address"
import { translateBypass } from "./bypass"
import { appliedResult, explicitProxy, systemProxyDisabled } from "./environment"
import { parseGnomeSettings } from "./gnome"
import { parseKdeSettings } from "./kde"
import { parseMacosSettings } from "./macos"
import { loadPacScript, parseChromiumResolution, proxyFromPacScript } from "./pac"
import { readSystemProxy, type SystemProxySnapshot } from "./readers"
import {
  directResult,
  emptySettings,
  failedResult,
  MODEL_PROXY_URLS,
  type BypassDialect,
  type SystemProxyNotice,
  type SystemProxyResult,
  type SystemProxySettings,
} from "./types"
import { parseWindowsSettings } from "./windows"

export type ChromiumResolution = { url: string; resolution: string }

export type ProxyProbe = (url: string, signal?: AbortSignal) => Promise<"http" | "other" | "closed" | "timeout">

export const CHROMIUM_PROXY_TIMEOUT_MS = 3000

export type ProxyStage = "read" | "chromium" | "probe"

type StartStage = (stage: ProxyStage) => () => void

export type ResolveSystemProxyInput = {
  platform?: NodeJS.Platform
  enabled?: boolean
  environment?: NodeJS.ProcessEnv
  hostname?: string
  deadlineMs?: number
  signal?: AbortSignal
  windows?: unknown
  macos?: string
  gnome?: string
  kde?: string
  pacScript?: string
  chromium?: ChromiumResolution[] | ((url: string) => Promise<string>)
  chromiumTimeoutMs?: number
  urls?: string[]
  probe?: ProxyProbe
  read?: () => Promise<SystemProxySnapshot | undefined>
}

export async function resolveSystemProxy(
  input: ResolveSystemProxyInput = {},
  startStage?: StartStage,
): Promise<SystemProxyResult> {
  try {
    return await resolveSystemProxyUnsafe(input, startStage)
  } catch {
    return failedResult("internal")
  }
}

async function resolveSystemProxyUnsafe(input: ResolveSystemProxyInput, startStage?: StartStage): Promise<SystemProxyResult> {
  if (input.signal?.aborted) return failedResult("timeout")
  const platform = input.platform ?? process.platform
  const environment = input.environment ?? {}
  if (systemProxyDisabled(environment, input.enabled))
    return { state: "off", summary: { source: "none", noProxy: "", skipped: [] }, notices: [] }
  const explicit = explicitProxy(environment)
  if (explicit?.kind === "socks")
    return {
      state: "environment",
      summary: { source: "environment", noProxy: environment.NO_PROXY ?? "", skipped: [] },
      notices: [{ code: "environment-socks" }],
    }
  if (explicit)
    return {
      state: "environment",
      summary: {
        source: "environment",
        http: proxyHostPort(explicit.value.startsWith("http") ? explicit.value : `http://${explicit.value}`),
        noProxy: environment.NO_PROXY ?? environment.no_proxy ?? "",
        skipped: [],
      },
      notices: [],
    }

  const measure = async <T>(stage: ProxyStage, work: () => Promise<T>) => {
    const finish = startStage?.(stage)
    try {
      return await work()
    } finally {
      finish?.()
    }
  }
  const loaded = await measure("read", () => loadSettings(input))
  if (input.signal?.aborted) return failedResult("timeout")
  if (loaded.ok === false) return failedResult(loaded.code)
  if (loaded.settings?.invalid && !input.chromium) return failedResult("internal")
  const settings = settingsFor(loaded.settings, input)
  if (!settings) return directResult()
  const downloaded =
    !input.chromium && !input.pacScript && !settings.http && !settings.https && settings.pacUrl
      ? await loadPacScript(settings.pacUrl, input.signal)
      : undefined
  const pacScript = input.pacScript || downloaded
  const pac = pacScript ? proxyFromPacScript(pacScript) : undefined
  if (pac?.http) {
    settings.http = pac.http
    settings.https = pac.http
    settings.mode = "manual"
  } else if (pac?.socks && !settings.http && !settings.https) settings.socks = pac.socks
  else if (pac?.ambiguous && !settings.http && !settings.https) settings.issues.push({ code: "automatic-unsupported" })

  const chromium = await (input.chromium ? measure("chromium", () => chromiumView(input)) : chromiumView(input))
  if (input.signal?.aborted) return failedResult("timeout")
  if (chromium.failed) settings.issues.push({ code: "internal" })
  if (chromium.timedOut && !settings.http && !settings.https) settings.issues.push({ code: "timeout" })
  const directHosts = chromium.directHosts
  if (chromium.merged.length) settings.issues.push({ code: "routes-merged", detail: chromium.merged.join(",") })
  if (!settings.socks && chromium.socks) settings.socks = chromium.socks
  if (chromium.http || chromium.https) {
    if (chromium.http) settings.http = chromium.http
    if (chromium.https) settings.https = chromium.https
    else if (chromium.http && !settings.https) settings.https = chromium.http
    settings.mode = "manual"
  }

  if (!settings.http && !settings.https && settings.socks) {
    const probe = input.probe
    const mixed = probe ? await measure("probe", () => probeSafe(probe, settings.socks, input.signal)) : "other"
    if (input.signal?.aborted) return failedResult("timeout")
    if (mixed === "http") {
      settings.http = settings.socks
      settings.https = settings.socks
    } else
      return {
        state: "direct",
        summary: { source: settings.source, noProxy: "", skipped: [] },
        notices: dedupe([...settings.issues, { code: "socks-only", detail: proxyHostPort(settings.socks) }]),
      }
  }

  if (!settings.http && !settings.https) {
    const notices = [...settings.issues]
    const windowsDefault = settings.source === "windows" && settings.automatic && !settings.pacUrl
    if (
      !windowsDefault &&
      !chromium.resolvedDirect &&
      (settings.automatic || settings.mode === "pac" || settings.pacUrl) &&
      !notices.some((notice) => notice.code === "automatic-unsupported")
    )
      notices.push({ code: "automatic-unsupported" })
    if (windowsDefault && !notices.some((notice) => notice.code === "timeout")) return directResult()
    if (notices.length === 0) return directResult()
    const blocking = notices.some((notice) => notice.code === "internal" || notice.code === "timeout")
    if (blocking)
      notices.splice(
        0,
        notices.length,
        ...notices.filter((notice) => notice.code === "internal" || notice.code === "timeout"),
      )
    return {
      state: blocking ? "failed" : "direct",
      summary: { source: settings.source, noProxy: "", skipped: [] },
      notices: dedupe(notices),
    }
  }

  const name = machineName(environment, input.hostname)
  const extra = [...directHosts]
  if (settings.simpleHostnames) extra.push("<local>")
  const bypass = settings.reversedExceptions ? [] : settings.bypass
  const translated = translateBypass(bypass, settings.dialect, name, extra)
  const notices: SystemProxyNotice[] = [...settings.issues]
  if (settings.reversedExceptions) notices.push({ code: "approximated", detail: "reversed" })
  if (translated.skipped.length) notices.push({ code: "rules-skipped", detail: translated.skipped.join(",") })
  if (translated.approximated.length) notices.push({ code: "approximated", detail: translated.approximated.join(",") })
  if (settings.authRequired) notices.push({ code: "auth-required" })
  if (input.probe) {
    const probe = input.probe
    const routes = [...new Set([settings.http, settings.https].filter(Boolean))]
    const statuses = await measure("probe", () => Promise.all(routes.map((route) => probeSafe(probe, route, input.signal))))
    if (input.signal?.aborted) return failedResult("timeout")
    const closed = routes.find((_, index) => statuses[index] === "closed" || statuses[index] === "timeout")
    if (closed) notices.push({ code: "unreachable", detail: proxyHostPort(closed) })
  }
  // Node завершает процесс с ERR_PROXY_INVALID_CONFIG, если URL прокси не разбирается.
  if (!runtimeAccepts(settings.http) || !runtimeAccepts(settings.https)) return failedResult("internal")
  const source = chromium.http || chromium.https ? "chromium" : settings.source
  return appliedResult({
    platform,
    environment,
    source,
    http: settings.http,
    https: settings.https,
    noProxy: translated.rules,
    skipped: translated.skipped,
    notices: dedupe(notices),
  })
}

function settingsFor(settings: SystemProxySettings | undefined, input: ResolveSystemProxyInput) {
  if (settings?.invalid) {
    if (!input.chromium) return undefined
    const blank = blankSettings(input)
    blank.issues.push({ code: "internal" })
    return blank
  }
  if (settings) return settings
  if (!input.chromium) return undefined
  return blankSettings(input)
}

function blankSettings(input: ResolveSystemProxyInput) {
  const source = preferredSource(input.platform ?? process.platform, input.environment ?? {})
  const dialect: BypassDialect =
    source === "windows" ? "windows" : source === "macos" ? "macos" : source === "kde" ? "kde" : "gnome"
  return emptySettings(source, dialect)
}

async function loadSettings(
  input: ResolveSystemProxyInput,
): Promise<{ ok: true; settings?: SystemProxySettings } | { ok: false; code: "read-failed" | "timeout" }> {
  const injected = injectedSettings(input)
  if (injected) return { ok: true, settings: injected }
  if (input.read) return loadRead(input.read, input)
  const read = await deadline(
    readSystemProxy({ platform: input.platform, environment: input.environment, timeoutMs: input.deadlineMs, signal: input.signal }),
    input.deadlineMs ?? ((input.platform ?? process.platform) === "win32" ? WINDOWS_POWERSHELL_TIMEOUT_MS : 8000),
    input.signal,
  )
  if (read.ok === false) return { ok: false, code: read.reason === "timeout" ? "timeout" : "read-failed" }
  if (!read.value.ok) return { ok: false, code: read.value.code }
  return { ok: true, settings: snapshotSettings(read.value.snapshot, input) }
}

async function loadRead(read: () => Promise<SystemProxySnapshot | undefined>, input: ResolveSystemProxyInput) {
  let reading: Promise<SystemProxySnapshot | undefined>
  try {
    reading = Promise.resolve(read())
  } catch {
    return { ok: false as const, code: "read-failed" as const }
  }
  const waited = await deadline(reading, input.deadlineMs ?? ((input.platform ?? process.platform) === "win32" ? WINDOWS_POWERSHELL_TIMEOUT_MS : 8000), input.signal)
  if (waited.ok === false)
    return { ok: false as const, code: waited.reason === "timeout" ? ("timeout" as const) : ("read-failed" as const) }
  if (!waited.value) return { ok: true as const }
  return { ok: true as const, settings: snapshotSettings(waited.value, input) }
}

function injectedSettings(input: ResolveSystemProxyInput) {
  const parsed = [
    input.windows !== undefined ? parseWindowsSettings(input.windows) : undefined,
    input.macos !== undefined ? parseMacosSettings(input.macos) : undefined,
    input.gnome !== undefined ? parseGnomeSettings(input.gnome) : undefined,
    input.kde !== undefined ? parseKdeSettings(input.kde) : undefined,
  ].filter((settings): settings is SystemProxySettings => settings !== undefined)
  if (!parsed.length) return undefined
  const preferred = preferredSource(input.platform ?? process.platform, input.environment ?? {})
  return parsed.find((settings) => settings.source === preferred) ?? parsed[0]
}

function snapshotSettings(snapshot: SystemProxySnapshot, input: ResolveSystemProxyInput) {
  return injectedSettings({
    ...input,
    windows: snapshot.windows,
    macos: snapshot.macos,
    gnome: snapshot.gnome,
    kde: snapshot.kde,
    pacScript: input.pacScript,
  })
}

async function deadline<T>(work: Promise<T>, timeoutMs: number, signal?: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  try {
    return await Promise.race([
      work.then(
        (value) => ({ ok: true as const, value }),
        () => ({ ok: false as const, reason: "error" as const }),
      ),
      new Promise<{ ok: false; reason: "timeout" }>((resolve) => {
        abort = () => resolve({ ok: false, reason: "timeout" })
        timer = setTimeout(abort, timeoutMs)
        if (signal?.aborted) abort()
        else signal?.addEventListener("abort", abort, { once: true })
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    if (abort) signal?.removeEventListener("abort", abort)
  }
}

async function chromiumView(input: ResolveSystemProxyInput) {
  const empty = {
    directHosts: [] as string[],
    http: "",
    https: "",
    socks: "",
    merged: [] as string[],
    resolvedDirect: false,
    failed: false,
    timedOut: false,
  }
  if (!input.chromium) return empty
  try {
    const rows = Array.isArray(input.chromium) ? input.chromium : await chromiumRows(input)
    if (!rows) return { ...empty, timedOut: true }
    const routes = rows.map((row) => ({ url: row.url, proxy: parseChromiumResolution(row.resolution) }))
    const directHosts: string[] = []
    let http = ""
    let https = ""
    let socks = ""
    let sawProxy = false
    for (const row of routes) {
      if (row.proxy.direct) {
        const host = hostOf(row.url)
        if (host) directHosts.push(host)
        continue
      }
      if (row.proxy.http || row.proxy.socks) sawProxy = true
      const secure = !row.url.startsWith("http://")
      if (row.proxy.http && !secure && !http) http = row.proxy.http
      if (row.proxy.http && secure && !https) https = row.proxy.http
      if (row.proxy.socks && !socks) socks = row.proxy.socks
    }
    // HTTP имеет приоритет даже после SOCKS; сравниваем с выбранными маршрутами после всего обхода.
    const merged = routes.flatMap((row) => {
      const address = row.proxy.http || row.proxy.socks
      if (!address) return []
      const chosen = row.url.startsWith("http://") ? http : https || http
      if (address === (chosen || (!http && !https ? socks : ""))) return []
      const host = hostOf(row.url)
      return host ? [host] : []
    })
    return {
      directHosts: sawProxy ? directHosts : [],
      http,
      https,
      socks,
      merged,
      resolvedDirect: directHosts.length > 0 && !sawProxy,
      failed: false,
      timedOut: false,
    }
  } catch {
    return {
      directHosts: [] as string[],
      http: "",
      https: "",
      socks: "",
      merged: [] as string[],
      resolvedDirect: false,
      failed: true,
      timedOut: false,
    }
  }
}

async function chromiumRows(input: ResolveSystemProxyInput) {
  const resolveProxy = input.chromium as (url: string) => Promise<string>
  const waited = await deadline(
    Promise.all(
      (input.urls ?? MODEL_PROXY_URLS).map(async (url) => ({
        url,
        resolution: await resolveProxy(url),
      })),
    ),
    input.chromiumTimeoutMs ?? CHROMIUM_PROXY_TIMEOUT_MS,
    input.signal,
  )
  if (waited.ok === false) return undefined
  return waited.value
}

async function probeSafe(probe: ProxyProbe, url: string, signal?: AbortSignal) {
  try {
    return await probe(url, signal)
  } catch {
    return "other" as const
  }
}

function machineName(environment: NodeJS.ProcessEnv, explicit?: string) {
  const value = explicit || environment.COMPUTERNAME || environment.HOSTNAME || safeHostname()
  if (!value || !/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i.test(value)) return ""
  return value
}

function safeHostname() {
  try {
    return hostname()
  } catch {
    return ""
  }
}

function runtimeAccepts(url: string) {
  if (!url) return true
  if (!URL.canParse(url)) return false
  const parsed = new URL(url)
  return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname !== ""
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname
  } catch {
    return ""
  }
}

function preferredSource(platform: NodeJS.Platform, environment: NodeJS.ProcessEnv) {
  if (platform === "win32") return "windows"
  if (platform === "darwin") return "macos"
  const desktop = (environment.XDG_CURRENT_DESKTOP ?? "").toLowerCase()
  if (desktop.includes("kde")) return "kde"
  return "gnome"
}

function dedupe(notices: SystemProxyNotice[]) {
  const seen = new Set<string>()
  return notices.filter((notice) => {
    if (seen.has(notice.code)) return false
    seen.add(notice.code)
    return true
  })
}
