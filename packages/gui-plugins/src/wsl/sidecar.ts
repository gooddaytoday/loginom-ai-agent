import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createServer } from "node:net"
import { Predicate } from "effect"
import { ServerUsername } from "@opencode/schema/server-username"
import type { MainContext } from "@opencode/plugin/gui/main"
import { type WslCommandLine, type WslRuntime, shellEscape, wslArgs } from "./runtime"

export type WslSidecar = {
  /**
   * Asks the server to stop and resolves once it exited; rejects while it still runs after the stop budget. The first
   * request sends SIGTERM, every later one SIGKILL.
   */
  stop: () => Promise<void>
  /** Ends the launcher without waiting, when nobody is left to ask for a stop again and it outlived a SIGKILL. */
  kill: () => void
  onExit: (cb: (code: number | null, signal: NodeJS.Signals | null) => void) => void
  url: string
  password: string
}

export async function spawnWslSidecar(
  distro: string,
  opts: {
    runtime: WslRuntime
    t: MainContext["t"]
    packaged: boolean
    /** Aborts the start: CLI discovery, health polling, and the server process, which has exited when this rejects. */
    signal: AbortSignal
    onLine?: (line: WslCommandLine) => void
    healthTimeoutMs?: number
    /** How long a stop waits for the server to exit. The standalone CLI tears down within 10 s of SIGTERM. */
    stopTimeoutMs?: number
    /** Variables the server must not inherit from the distro's environment. */
    unset?: readonly string[]
  },
): Promise<WslSidecar> {
  const t = opts.t
  const unset = opts.unset ?? []

  // The names go into the server's shell script as they are.
  if (!unset.every((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))
    throw new Error(`Only variable names can be unset: ${unset.join(", ")}`)

  const opencode = await opts.runtime.resolveCli(distro, { signal: opts.signal })

  if (!opencode) throw new Error(t("error.opencodeNotInstalled", { distro }))

  const port = await allocatePort(t)
  opts.signal.throwIfAborted()
  const password = randomUUID()

  const script = [
    "set -euo pipefail",
    'cd "$HOME" || cd /',
    'PATH=$(awk -v RS=: -v ORS=: \'$0 !~ /^\\/mnt\\//\' <<<"$PATH" | sed "s/:$//")',
    "export PATH",
    "export WSLENV=",
    "export LOGINOM_AI_AGENT_EXPERIMENTAL_DISABLE_FILEWATCHER=true",
    "export LOGINOM_AI_AGENT_CLIENT=desktop",
    'export XDG_STATE_HOME="$HOME/.local/state"',
    ...(unset.length ? [`unset ${unset.join(" ")}`] : []),
    'IFS= read -r LOGINOM_AI_AGENT_SERVER_PASSWORD',
    'export LOGINOM_AI_AGENT_SERVER_PASSWORD',
    // Keep stdin for stop requests: killing wsl.exe alone cannot confirm the Linux process has exited. The first request
    // sends SIGTERM and every later one SIGKILL. The end of stdin, as when Desktop exits during a stop, sends SIGTERM
    // only if no request did, and leaves the CLI 15 s for its teardown (10 s) before SIGKILL.
    'exec 3<&0',
    `${shellEscape(opencode)} --log-level ${opts.packaged ? "warn" : "info"} serve --hostname 0.0.0.0 --port ${port} </dev/null 3<&- &`,
    'server=$!',
    '(',
    '  signal=TERM',
    '  while IFS= read -r _; do kill -"$signal" "$server" 2>/dev/null || true; signal=KILL; done',
    '  [ "$signal" = KILL ] || kill -TERM "$server" 2>/dev/null || true',
    '  sleep 15 </dev/null >/dev/null 2>&1',
    '  kill -KILL "$server" 2>/dev/null || true',
    ') <&3 &',
    'reader=$!',
    `trap 'kill "$reader" 2>/dev/null || true' EXIT`,
    'wait "$server"',
  ].join("\n")

  const child = spawn("wsl", wslArgs(["bash", "-c", script], distro), {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  })

  // The launcher may exit before a write finishes; the exit handler below observes that failure.
  child.stdin.on("error", () => undefined)
  child.stdin.write(password + "\n")

  const recentOutput: string[] = []

  const emit = (line: WslCommandLine) => {
    if (!line.text.trim()) return
    recentOutput.push(`[${line.stream}] ${line.text}`)

    if (recentOutput.length > 12) recentOutput.shift()
    opts.onLine?.(line)
  }

  forwardLines(child.stdout, "stdout", emit)
  forwardLines(child.stderr, "stderr", emit)

  const exit = new Promise<never>((_, reject) => {
    child.once("error", reject)
    child.once("exit", (code, signal) =>
      reject(
        new Error(
          t("error.serverExitedBeforeHealthy", {
            code: code ?? "null",
            signal: signal ?? "null",
            output: recentOutput.length ? `\n${recentOutput.join("\n")}` : "",
          }),
        ),
      ),
    )
  })

  const aborted = Promise.withResolvers<never>()
  const abort = () => aborted.reject(opts.signal.reason)
  opts.signal.addEventListener("abort", abort, { once: true })
  const url = `http://127.0.0.1:${port}`
  const startup = new AbortController()
  const health = pollWslHealth(() => checkHealth(url, password), startup.signal)
  const timeoutMs = opts.healthTimeoutMs ?? 30_000
  const stopTimeoutMs = opts.stopTimeoutMs ?? 15_000

  const halt = () =>
    stop(child, stopTimeoutMs, () => new Error(t("error.stopTimeout", { distro, timeout: stopTimeoutMs / 1000 })))

  // The closed stdin still leaves the server SIGKILL inside Linux if it has not exited yet.
  const abandon = () => {
    child.stdin.end()
    child.kill()
  }

  let timeout: ReturnType<typeof setTimeout>

  const timedOut = new Promise<never>(
    (_, reject) =>
      (timeout = setTimeout(
        () => reject(new Error(t("error.healthTimeout", { distro, timeout: timeoutMs }))),
        timeoutMs,
      )),
  )

  await Promise.race([health, exit, timedOut, aborted.promise])
    .catch(async (error) => {
      // Nobody can ask this stop again: a second request kills the server, and only a launcher that outlives that too
      // is ended from here.
      await halt()
        .catch(() => halt())
        .catch(abandon)
      throw error
    })
    .finally(() => {
      clearTimeout(timeout)
      startup.abort()
      opts.signal.removeEventListener("abort", abort)
    })

  return {
    stop: halt,
    kill: abandon,
    onExit: (cb) => child.once("exit", cb),
    url,
    password,
  }
}

function stop(child: ChildProcess & { stdin: NodeJS.WritableStream }, timeoutMs: number, timedOut: () => Error) {
  // A process that never started or already exited has nothing to wait for.
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()

  return new Promise<void>((resolve, reject) => {
    const exited = () => {
      clearTimeout(timer)
      resolve()
    }

    const timer = setTimeout(() => {
      child.off("exit", exited)
      reject(timedOut())
    }, timeoutMs)

    child.once("exit", exited)
    child.stdin.write("stop\n")
  })
}

async function checkHealth(url: string, password: string) {
  const auth = Buffer.from(`${ServerUsername.fallback}:${password}`).toString("base64")

  return fetch(new URL("/api/info", url), {
    method: "GET",
    headers: { authorization: `Basic ${auth}` },
    signal: AbortSignal.timeout(3000),
  }).then(
    (res) => res.ok,
    () => false,
  )
}

async function pollWslHealth(check: () => Promise<boolean>, signal: AbortSignal) {
  while (!signal.aborted) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

function allocatePort(t: MainContext["t"]) {
  return new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()

      // A TCP server reports its address as an object; a string is a pipe or socket path.
      if (!address || Predicate.isString(address)) {
        server.close()
        reject(new Error(t("error.failedPort")))

        return
      }

      server.close(() => resolve(address.port))
    })
  })
}

function forwardLines(
  stream: NodeJS.ReadableStream,
  source: WslCommandLine["stream"],
  onLine: (line: WslCommandLine) => void,
) {
  let pending = ""
  stream.setEncoding("utf8")
  stream.on("data", (chunk: string) => {
    pending += chunk
    const lines = pending.split(/\r?\n/g)
    pending = lines.pop() ?? ""
    lines.forEach((text) => onLine({ stream: source, text }))
  })
  stream.on("end", () => {
    if (pending) onLine({ stream: source, text: pending })
  })
}
