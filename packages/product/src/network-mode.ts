export * as NetworkMode from "./network-mode"

import fs from "node:fs/promises"
import path from "node:path"
import { parse, type ParseError } from "jsonc-parser"

// Loginom AI Agent (B2.8, U4): the product's network mode is the `network` key of its global config, the file the
// settings write (`<config>/loginom-ai-agent.json(c)`, in a CLI profile its `config`), so it reaches the server without
// Desktop's environment. A project's `.loginom-ai-agent` or an environment variable cannot change it. "online"
// («Интернет», В-32) is the default; "device" («Только этот компьютер») makes no request off loopback. Any other value,
// or a file that does not parse, reads as "device" (В-33). The retired "organization" value is ignored.
// "intranet" restricts downloads to a feed explicitly approved in the machine policy.
export type Mode = "online" | "intranet" | "device"

export async function read(config: string): Promise<Mode> {
  // Core merges both global files, the later over the earlier.
  const values = await Promise.all(
    ["loginom-ai-agent.json", "loginom-ai-agent.jsonc"].map((name) =>
      fs.readFile(path.join(config, name), "utf8").then(decode, (error: unknown) =>
        error instanceof Error && "code" in error && error.code === "ENOENT" ? undefined : "device",
      ),
    ),
  )
  return values.findLast((value) => value !== undefined) ?? "online"
}

function decode(text: string): Mode | undefined {
  const errors: ParseError[] = []
  const input: unknown = parse(text, errors, { allowTrailingComma: true })
  if (errors.length || typeof input !== "object" || input === null || Array.isArray(input)) return "device"
  if (!("network" in input)) return undefined
  if (input.network === "organization") return undefined
  if (input.network === "online" || input.network === "intranet") return input.network

  return "device"
}

/** Observe effective settings while a network operation is in flight, including atomic file replacement. */
export function watchChanges(isCurrent: () => Promise<boolean>, parent: AbortSignal, reason: Error) {
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, parent])
  const check = async () => {
    signal.throwIfAborted()
    if (!(await isCurrent().catch(() => false))) controller.abort(reason)
    signal.throwIfAborted()
  }

  // The paths themselves can change with the service profile. Re-read the resolver rather than holding a file handle.
  let timer: ReturnType<typeof setTimeout>
  const schedule = () => {
    if (!signal.aborted) timer = setTimeout(() => void check().then(schedule, () => undefined), 200)
  }
  schedule()

  return {
    signal,
    check,
    [Symbol.dispose]() {
      clearTimeout(timer)
      controller.abort()
    },
  }
}
