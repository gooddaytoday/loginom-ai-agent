import path from "node:path"
import { spawn } from "node:child_process"
import { closeSync, createReadStream, writeSync } from "node:fs"
import { readFile, rename, rm, writeFile } from "node:fs/promises"
import { constants } from "node:os"
import { Readable } from "node:stream"

// The one-use command capsule is private transport, never diagnostic evidence.
// Unlink it before dispatch; setup credentials remain exclusively on stdin.
const directory = process.argv[2]!
const admitted = JSON.parse(await readFile(path.join(directory, "command.json"), "utf8")) as { cmd: string[]; cwd: string; nonce: string; sandbox?: boolean; terminal?: boolean }
await rm(path.join(directory, "command.json"))
let state = { nonce: admitted.nonce, pid: process.pid, ready: false, cli_pid: null as number | null,
  exit_code: null as number | null, error: null as string | null,
  sandbox_started: false, sandbox_pid: null as number | null, sandbox_exit_code: null as number | null, sandbox_error: null as string | null }
let writing = Promise.resolve()
const record = (update: Partial<typeof state>) => {
  state = { ...state, ...update }
  const text = JSON.stringify(state)
  writing = writing.then(async () => {
    await writeFile(path.join(directory, "state.tmp"), text, { mode: 0o600 })
    await rename(path.join(directory, "state.tmp"), path.join(directory, "state.json"))
  })
  return writing
}
const { dlopen, ptr } = await import("bun:ffi")
const library = dlopen("libc.so.6", { prctl: { args: ["i32", "u64", "u64", "u64", "u64"], returns: "i32" } })
if (library.symbols.prctl(36, 1, 0, 0, 0) !== 0) {
  await record({ error: "SUBREAPER_UNAVAILABLE", exit_code: 2 })
  process.exit(2)
}
library.close()
process.on("SIGINT", () => {})
// Keep the kernel ancestry boundary until the supervisor finishes scans.
setInterval(() => {}, 1000)
const terminal = admitted.terminal ? openTerminal() : undefined
const child = spawn(admitted.cmd[0]!, admitted.cmd.slice(1), { cwd: admitted.cwd, env: process.env,
  stdio: admitted.sandbox ? [...(terminal?.stdio ?? [0, 1, 2]), "pipe"] : terminal?.stdio ?? "inherit" })
if (terminal) {
  closeSync(terminal.slave)
  child.once("exit", () => { process.stdin.pause() })
}
if (admitted.sandbox) {
  const status = child.stdio[3]
  if (!(status instanceof Readable)) throw Error("SANDBOX_STATUS_UNAVAILABLE")
  let pending = ""
  status.on("data", (data: Buffer) => {
    pending += data.toString("utf8")
    const lines = pending.split("\n")
    pending = lines.pop()!
    for (const line of lines.filter((line) => line.trim())) {
      try {
        const value = JSON.parse(line) as Record<string, unknown>
        if (Number.isSafeInteger(value["child-pid"]) && Number(value["child-pid"]) > 0)
          void record({ sandbox_started: true, sandbox_pid: Number(value["child-pid"]) })
        else if (Number.isSafeInteger(value["exit-code"]) && state.sandbox_started)
          void record({ sandbox_exit_code: Number(value["exit-code"]) })
        else void record({ sandbox_error: "SANDBOX_STATUS_INVALID" })
      } catch { void record({ sandbox_error: "SANDBOX_STATUS_INVALID" }) }
    }
  })
  status.once("error", () => { void record({ sandbox_error: "SANDBOX_STATUS_UNAVAILABLE" }) })
  status.once("end", () => { if (pending.trim()) void record({ sandbox_error: "SANDBOX_STATUS_INVALID" }) })
}
child.once("spawn", () => { void record({ ready: true, cli_pid: child.pid! }) })
child.once("error", () => { void record({ error: "CLI_LAUNCH_FAILED", exit_code: 2 }).then(() => process.exit(2)) })
child.once(admitted.sandbox ? "close" : "exit", (code, signal) => { void record({ cli_pid: child.pid!,
  exit_code: code ?? (signal ? 128 + constants.signals[signal] : -1) }) })


function openTerminal() {
  const size = new Uint16Array([40, 140, 0, 0])
  const master = new Int32Array(1)
  const slave = new Int32Array(1)
  const pty = dlopen("libc.so.6", { openpty: { args: ["ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" } })
  try {
    if (pty.symbols.openpty(ptr(master), ptr(slave), null, null, ptr(size)) !== 0)
      throw Error("CLI_TERMINAL_UNAVAILABLE")
  } finally { pty.close() }
  const masterFd = master[0]!, slaveFd = slave[0]!
  const output = createReadStream("", { fd: masterFd })
  output.on("error", (error: NodeJS.ErrnoException) => {
    // When the slave closes, Linux reports the end of PTY output as EIO.
    if (error.code !== "EIO") void record({ error: "CLI_TERMINAL_READ_FAILED" })
  })
  output.pipe(process.stdout, { end: false })
  process.stdin.on("data", (chunk: Buffer) => {
    try { writeSync(masterFd, chunk) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EIO") void record({ error: "CLI_TERMINAL_INPUT_FAILED" })
    }
  })
  return { slave: slaveFd, stdio: [slaveFd, slaveFd, slaveFd] }
}
