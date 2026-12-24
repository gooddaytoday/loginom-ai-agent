import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { applyPolicyLock, savePolicyCopy, type PolicyLockHost, type PolicyLockInput, type PolicyLockResult } from "./lock"

type Command = { file: string; args: readonly string[]; env?: Record<string, string> }

type Exit = { code: number; stderr?: string }

const contour: PolicyLockInput = { mode: "closed", allowed: ["https://loginom.example", "http://model.example:8000"] }

const closed = { network: "closed", allowed: ["https://loginom.example", "http://model.example:8000"] }

const company = {
  mode: "closed",
  loginom: "https://loginom.example/app/",
  models: [{ address: "http://model.example:8000/v1", ids: ["qwen3-32b"] }],
  allowed: ["https://chatgpt.example"],
} as const satisfies PolicyLockInput

const connected = {
  network: "closed",
  loginom: "https://loginom.example/app/",
  models: [{ address: "http://model.example:8000/v1", ids: ["qwen3-32b"] }],
  allowed: ["https://chatgpt.example"],
}

/** A computer with one policy file. An accepted system prompt writes what the command carries; `exit` answers instead. */
function computer(options: {
  platform: NodeJS.Platform
  text?: string
  untrusted?: boolean
  exit?: Exit | "missing"
  /** The write reports success but the file does not change. */
  lost?: boolean
}) {
  const commands: Command[] = []
  const file = MachinePolicy.filePath(options.platform, {})
  let text = options.text
  let untrusted = options.untrusted === true

  const read = async (): Promise<MachinePolicy.Result> => {
    if (text === undefined) return { state: "absent", file }

    if (untrusted) return { state: "invalid", file, issue: "permissions" }

    try {
      return { state: "present", file, fields: MachinePolicy.parse(text) }
    } catch (error) {
      if (!(error instanceof MachinePolicy.PolicyError)) throw error

      return { state: "invalid", file, issue: error.issue }
    }
  }

  const host: PolicyLockHost = {
    platform: options.platform,
    read,
    text: async () => {
      if (text === undefined) throw Error("missing")

      return text
    },
    run: async (command) => {
      commands.push(command)

      if (options.exit === "missing") return undefined

      if (options.exit) return { stderr: "", ...options.exit }

      if (!options.lost) {
        text = payload(options.platform, command)
        untrusted = false
      }

      return { code: 0, stderr: "" }
    },
  }

  return { host, commands, file, text: () => text }
}

const utf16 = (value: string) => Buffer.from(value, "base64").toString("utf16le")

/** What the elevated part would write, taken from the command the way each system passes it. */
function payload(platform: NodeJS.Platform, command: Command) {
  const encoded =
    platform === "win32"
      ? /FromBase64String\('([A-Za-z0-9+/=]+)'\)/.exec(utf16(command.env?.LOGINOM_POLICY_COMMAND ?? ""))?.[1]
      : command.args.find((arg) => /^[A-Za-z0-9+/]+=*$/.test(arg) && arg.startsWith("ew"))

  return Buffer.from(encoded ?? "", "base64").toString("utf8")
}

const systems = ["win32", "darwin", "linux"] as const

describe.each(systems)("the administrator's lock on %s", (platform) => {
  test("writes the list in force and reports done once the file counts", async () => {
    const machine = computer({ platform })
    expect(await applyPolicyLock(contour, machine.host)).toEqual({ status: "done" })
    expect(JSON.parse(machine.text() ?? "")).toEqual(closed)
    expect(machine.commands).toHaveLength(1)
  })

  test("keeps the other fields when it locks and when it unlocks", async () => {
    const other = { updates: "off", channel: "unstable", feedUrl: "https://updates.example/feed" }
    const machine = computer({ platform, text: JSON.stringify({ network: "online", ...other }) })
    expect(await applyPolicyLock(contour, machine.host)).toEqual({ status: "done" })
    expect(JSON.parse(machine.text() ?? "")).toEqual({ ...closed, ...other })
    expect(await applyPolicyLock({ unlock: true }, machine.host)).toEqual({ status: "done" })
    expect(JSON.parse(machine.text() ?? "")).toEqual(other)
  })

  test("writes Loginom and the models with the list, and takes all of it back", async () => {
    const other = { updates: "off" }
    const machine = computer({ platform, text: JSON.stringify(other) })
    expect(await applyPolicyLock(company, machine.host)).toEqual({ status: "done" })
    expect(JSON.parse(machine.text() ?? "")).toEqual({ ...connected, ...other })
    expect(await applyPolicyLock(company, machine.host)).toEqual({ status: "done" })
    expect(machine.commands).toHaveLength(1)
    expect(await applyPolicyLock({ unlock: true }, machine.host)).toEqual({ status: "done" })
    expect(JSON.parse(machine.text() ?? "")).toEqual(other)
  })

  test("an empty list of more addresses says the same as none, so nobody is asked again", async () => {
    const { allowed: _, ...file } = connected
    const machine = computer({ platform, text: JSON.stringify(file) })
    expect(await applyPolicyLock({ ...company, allowed: [] }, machine.host)).toEqual({ status: "done" })
    expect(machine.commands).toEqual([])
  })

  test.each([
    { loginom: "https://user:pass@loginom.example/app/" },
    { models: [{ address: "http://model.example/v1", ids: [] }] },
    { models: [{ address: "http://model.example/{env:KEY}", ids: ["m"] }] },
  ])("connections the file would reject are not written: %j", async (wrong) => {
    const machine = computer({ platform })
    expect(await applyPolicyLock({ ...company, ...wrong }, machine.host)).toEqual({ status: "failed" })
    expect(machine.commands).toEqual([])
  })

  test("asks nobody when the file already says so", async () => {
    const machine = computer({ platform, text: JSON.stringify(closed) })
    expect(await applyPolicyLock(contour, machine.host)).toEqual({ status: "done" })
    const free = computer({ platform })
    expect(await applyPolicyLock({ unlock: true }, free.host)).toEqual({ status: "done" })
    expect([...machine.commands, ...free.commands]).toEqual([])
  })

  test("an address never reaches a command line unencoded", async () => {
    const machine = computer({ platform })
    const address = "https://loginom.example"
    expect(await applyPolicyLock({ mode: "closed", allowed: [address] }, machine.host)).toEqual({ status: "done" })
    const [command] = machine.commands
    const parts = [command.file, ...command.args, ...Object.values(command.env ?? {})]
    expect([...parts, ...parts.map(utf16)].join(" ")).not.toContain("loginom.example")
    expect(JSON.parse(machine.text() ?? "")).toEqual({ network: "closed", allowed: [address] })
  })

  test.each([
    "https://loginom.example/'; rm -rf / #",
    // A URL host may hold quotes, a dollar sign and parentheses.
    "https://loginom.example\"$(id)'",
    "https://*.example",
    "loginom.example",
  ])("a list the file would reject is not written: %s", async (address) => {
    const machine = computer({ platform })
    expect(await applyPolicyLock({ mode: "closed", allowed: [address] }, machine.host)).toEqual({ status: "failed" })
    expect(machine.commands).toEqual([])
  })

  test("a write that does not take effect is not done", async () => {
    const machine = computer({ platform, lost: true })
    expect(await applyPolicyLock(contour, machine.host)).toEqual({ status: "failed" })
  })
})

describe("a damaged file", () => {
  const platform = "linux"

  test("a fault in the network fields alone is repaired, the rest stays", async () => {
    for (const text of [
      '{"network":"intranet","updates":"off"}',
      '{"network":"closed","allowed":["x"],"updates":"off"}',
      '{"network":"closed","loginom":"x","models":[{}],"updates":"off"}',
    ]) {
      const machine = computer({ platform, text })
      expect(await applyPolicyLock({ unlock: true }, machine.host)).toEqual({ status: "done" })
      expect(JSON.parse(machine.text() ?? "")).toEqual({ updates: "off" })
    }
  })

  test.each([
    ["not JSON", "{", undefined],
    ["not an object", "[]", undefined],
    ["an unknown field", '{"network":"online","typo":1,"updates":"off"}', { updates: "off" }],
    ["a wrong update field", '{"updates":"never","channel":"stable"}', { channel: "stable" }],
  ])("%s is left alone: the administrator gets the path and a sound text", async (_, text, rest) => {
    const machine = computer({ platform, text })
    const result = await applyPolicyLock(contour, machine.host)
    expect(result).toMatchObject({ status: "manual", file: "/etc/loginom-ai-agent/policy.json" })
    expect(JSON.parse(result.status === "manual" ? result.text : "")).toEqual({ ...closed, ...rest })
    expect(machine.commands).toEqual([])
    expect(machine.text()).toBe(text)
  })

  test("fields from a file an employee could write are shown to the administrator, not adopted", async () => {
    const text = '{"network":"online","feedUrl":"https://planted.example/feed"}'
    const planted = computer({ platform, text, untrusted: true })
    expect(await applyPolicyLock(contour, planted.host)).toMatchObject({ status: "manual" })
    expect(planted.commands).toEqual([])
    // Nothing but the network in it: the lock replaces it whole.
    const plain = computer({ platform, text: '{"network":"online"}', untrusted: true })
    expect(await applyPolicyLock(contour, plain.host)).toEqual({ status: "done" })
  })
})

describe("the system prompt", () => {
  test.each<[string, NodeJS.Platform, Exit | "missing", PolicyLockResult["status"]]>([
    ["Windows: «Нет»", "win32", { code: 10 }, "cancelled"],
    ["Windows: elevation is forbidden", "win32", { code: 11 }, "manual"],
    ["Windows: the write failed", "win32", { code: 1 }, "failed"],
    ["Windows: no PowerShell", "win32", "missing", "manual"],
    ["macOS: cancelled", "darwin", { code: 1, stderr: "0:9: execution error: User canceled. (-128)" }, "cancelled"],
    ["macOS: cancelled, Russian", "darwin", { code: 1, stderr: "execution error: Отменено пользователем. (-128)" }, "cancelled"],
    ["macOS: wrong password", "darwin", { code: 1, stderr: "execution error: … (-60005)" }, "failed"],
    ["Linux: dismissed", "linux", { code: 126 }, "cancelled"],
    ["Linux: no pkexec", "linux", "missing", "manual"],
    [
      "Linux: no polkit agent",
      "linux",
      { code: 127, stderr: "Error executing command as another user: No authentication agent found." },
      "manual",
    ],
    ["Linux: no polkit service", "linux", { code: 127, stderr: "Error getting authority: …" }, "manual"],
    [
      "Linux: wrong password",
      "linux",
      { code: 127, stderr: "Error executing command as another user: Not authorized\n\nThis incident has been reported." },
      "failed",
    ],
    ["Linux: the write failed", "linux", { code: 1 }, "failed"],
  ])("%s", async (_, platform, exit, status) => {
    const before = '{"updates":"off"}'
    const machine = computer({ platform, text: before, exit })
    const result = await applyPolicyLock(contour, machine.host)
    expect(result.status).toBe(status)
    expect(machine.text()).toBe(before)

    if (result.status === "manual") {
      expect(result.file).toBe(machine.file)
      expect(MachinePolicy.parse(result.text)).toEqual({ network: "closed", allowed: [...contour.allowed], updates: "off" })
    }
  })

  test("Windows starts only its own PowerShell through UAC and chooses the folder itself", async () => {
    const machine = computer({ platform: "win32" })
    await applyPolicyLock(contour, machine.host)
    const [command] = machine.commands
    const outer = utf16(command.args.at(-1) ?? "")
    const inner = utf16(command.env?.LOGINOM_POLICY_COMMAND ?? "")
    expect(command.file).toEndWith("System32\\WindowsPowerShell\\v1.0\\powershell.exe")
    expect(outer).toContain("$info.Verb = 'runas'")
    expect(outer).toContain("$env:LOGINOM_POLICY_COMMAND")
    expect(inner).toContain("CommonApplicationData")
    expect(inner).toContain("'policy.json'")
    // The owner and the writers the reader accepts (`windowsAccessScript` of the product's policy).
    expect(inner).toContain("S-1-5-32-544")
    expect(inner).toContain("S-1-5-18")
  })

  test("Windows never writes into a folder or a file that somebody else prepared", async () => {
    const machine = computer({ platform: "win32" })
    await applyPolicyLock(contour, machine.host)
    const inner = utf16(machine.commands[0].env?.LOGINOM_POLICY_COMMAND ?? "")
    // The reader's own check decides, and a new folder has its access rights from its creation.
    expect(inner).toContain("function Test-Protection")
    expect(inner).toContain("[IO.Directory]::CreateDirectory($fresh, (New-Protection $true))")
    expect(inner).not.toContain("SetAccessControl($folder")
  })

  test("a list too long for a Windows command line is left to the administrator", async () => {
    const machine = computer({ platform: "win32" })
    const allowed = Array.from({ length: 2_000 }, (_, index) => `https://server-${index}.example:8443`)
    expect(await applyPolicyLock({ mode: "closed", allowed }, machine.host)).toMatchObject({ status: "manual" })
    expect(machine.commands).toEqual([])
  })

  test("model names count towards the length of the Windows command too", async () => {
    const machine = computer({ platform: "win32" })
    const ids = Array.from({ length: 1_000 }, (_, index) => `model-number-${index}`)
    const models = [{ address: "http://model.example:8000/v1", ids }]
    expect(await applyPolicyLock({ ...company, models }, machine.host)).toMatchObject({ status: "manual" })
    expect(machine.commands).toEqual([])
  })

  test("macOS and Linux run a constant script; the data are arguments", async () => {
    const [mac, linux] = await Promise.all(
      (["darwin", "linux"] as const).map(async (platform) => {
        const run = async (allowed: string[]) => {
          const machine = computer({ platform })
          await applyPolicyLock({ mode: "closed", allowed }, machine.host, { prompt: "Закрепить настройки сети" })

          return machine.commands[0]
        }

        const [first, second] = [await run(["https://a.example"]), await run(["https://b.example"])]
        const changed = first.args.filter((arg, index) => arg !== second.args[index])
        expect(changed).toHaveLength(1)
        expect(changed[0]).toMatch(/^[A-Za-z0-9+/]+=*$/)

        return first
      }),
    )

    expect(mac.file).toBe("/usr/bin/osascript")
    expect(mac.args.join("\n")).toContain("with administrator privileges")
    expect(mac.args).toContain("Закрепить настройки сети")
    expect(linux.file).toBe("pkexec")
    expect(linux.args[0]).toBe("--disable-internal-agent")
  })
})

describe("a copy for other computers", () => {
  const copies = (answer: boolean | Error = true) => {
    const texts: string[] = []

    return {
      texts,
      save: async (text: string) => {
        texts.push(text)

        if (answer instanceof Error) throw answer

        return answer
      },
    }
  }

  test("is the text the lock would write here, and nothing changes on this computer", async () => {
    const before = '{"network":"online","updates":"off"}'
    const machine = computer({ platform: "win32", text: before })
    const copy = copies()
    expect(await savePolicyCopy(company, copy.save, machine.host)).toEqual({ status: "done" })
    expect(machine.commands).toEqual([])
    expect(machine.text()).toBe(before)
    await applyPolicyLock(company, machine.host)
    expect(copy.texts).toEqual([machine.text() ?? ""])
  })

  test("carries nothing from a file an employee could write", async () => {
    const text = '{"updates":"on","feedUrl":"https://planted.example/feed"}'
    const machine = computer({ platform: "linux", text, untrusted: true })
    const copy = copies()
    expect(await savePolicyCopy(company, copy.save, machine.host)).toEqual({ status: "done" })
    expect(JSON.parse(copy.texts[0] ?? "")).toEqual(connected)
  })

  test("a closed window is a refusal, a disk fault or a wrong address is a failure", async () => {
    const { host } = computer({ platform: "linux" })
    expect(await savePolicyCopy(company, copies(false).save, host)).toEqual({ status: "cancelled" })
    expect(await savePolicyCopy(company, copies(Error("disk full")).save, host)).toEqual({ status: "failed" })
    const copy = copies()
    expect(await savePolicyCopy({ ...company, loginom: "x" }, copy.save, host)).toEqual({ status: "failed" })
    expect(copy.texts).toEqual([])
  })
})

// The script runs as root of a user namespace, where `chown 0:0` works without an administrator.
const asRoot = process.getuid?.() === 0 ? [] : ["unshare", "-r"]

const namespaces =
  process.platform === "linux" && (asRoot.length === 0 || spawnSync("unshare", ["-r", "true"]).status === 0)

describe.skipIf(!namespaces).each(["sh", "bash"])("the script itself in %s", (shell) => {
  async function write(prepare: (root: string) => Promise<void>) {
    const root = await mkdtemp(join(tmpdir(), "loginom-lock-"))

    try {
      await prepare(root)
      const machine = computer({ platform: "linux" })
      await applyPolicyLock(contour, machine.host)
      const [, , , script, name, data] = machine.commands[0].args
      const [command, ...args] = [...asRoot, shell, "-c", script, name, data, join(root, "agent")]
      const { status } = spawnSync(command, args)

      const file = join(root, "agent", "policy.json")

      return {
        status,
        files: (await readdir(root, { recursive: true })).toSorted(),
        text: await readFile(file, "utf8").catch(() => undefined),
        mode: await stat(file).then(
          (entry) => entry.mode & 0o777,
          () => undefined,
        ),
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }

  test("writes the whole file for everyone to read", async () => {
    const result = await write(async () => undefined)
    expect(result).toMatchObject({ status: 0, files: ["agent", "agent/policy.json"], mode: 0o644 })
    expect(JSON.parse(result.text ?? "")).toEqual(closed)
  })

  test("does not write through a link in place of the folder", async () => {
    const result = await write(async (root) => {
      await mkdir(join(root, "elsewhere"))
      await symlink(join(root, "elsewhere"), join(root, "agent"))
    })

    expect(result.status).not.toBe(0)
    expect(result.files).toEqual(["agent", "elsewhere"])
  })

  test("does not write into a folder in place of the file", async () => {
    const result = await write(async (root) => {
      await mkdir(join(root, "agent", "policy.json"), { recursive: true })
    })

    expect(result.status).not.toBe(0)
    expect(result.files).toEqual(["agent", "agent/policy.json"])
  })
})
