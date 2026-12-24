import { afterEach, describe, expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { MachinePolicy } from "../src/policy"

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})
const temporary = async () => {
  const root = await mkdtemp(path.join(tmpdir(), "loginom-policy-"))
  roots.push(root)
  return root
}
const trusted = async () => true

test("the administrator's file keeps its place on the three systems", () => {
  expect(MachinePolicy.filePath("linux", {})).toBe("/etc/loginom-ai-agent/policy.json")
  expect(MachinePolicy.filePath("darwin", {})).toBe("/Library/Application Support/Loginom AI Agent/policy.json")
  expect(MachinePolicy.filePath("win32", { ProgramData: "D:\\Data" })).toBe("D:\\Data\\Loginom AI Agent\\policy.json")
})

test("the closed contour, its addresses and the update fields are read together", () => {
  expect(
    MachinePolicy.parse(
      JSON.stringify({
        network: "closed",
        allowed: ["https://Loginom.example:443/", "http://model.example:8000", "http://192.0.2.10"],
        updates: "off",
        channel: "unstable",
        feedUrl: "https://updates.example/feed",
      }),
    ),
  ).toEqual({
    network: "closed",
    allowed: ["https://loginom.example", "http://model.example:8000", "http://192.0.2.10"],
    updates: "off",
    channel: "unstable",
    feedUrl: "https://updates.example/feed",
  })
  expect(MachinePolicy.parse('\uFEFF{"network":"online"}')).toEqual({ network: "online" })
  expect(MachinePolicy.parse('{"network":"device"}')).toEqual({ network: "device" })
  expect(MachinePolicy.parse("{}")).toEqual({})
})

test("the administrator's Loginom and models keep their paths, and their servers are allowed without a second entry", () => {
  const fields = MachinePolicy.parse(
    JSON.stringify({
      network: "closed",
      loginom: "https://Loginom.example/app/",
      models: [{ address: "http://model.example:8000/v1/", ids: ["qwen3-32b", "qwen3-32b"] }],
      allowed: ["https://chatgpt.example"],
    }),
  )
  expect(fields).toEqual({
    network: "closed",
    loginom: "https://loginom.example/app/",
    models: [{ address: "http://model.example:8000/v1", ids: ["qwen3-32b"] }],
    allowed: ["https://chatgpt.example"],
  })
  expect(MachinePolicy.origins(fields)).toEqual([
    "https://loginom.example",
    "http://model.example:8000",
    "https://chatgpt.example",
  ])
})

test.each<[string, MachinePolicy.Issue]>([
  ["{", "syntax"],
  ["null", "document"],
  ["[]", "document"],
  ['{"network":"closed","allowedDestinations":[]}', "unknown"],
  ['{"network":"intranet"}', "network"],
  ['{"allowed":["https://loginom.example"]}', "network"],
  ['{"network":"closed","allowed":"https://loginom.example"}', "allowed"],
  ['{"network":"closed","allowed":["loginom.example"]}', "allowed"],
  ['{"network":"closed","allowed":["https://loginom.example/app"]}', "allowed"],
  ['{"network":"closed","allowed":["https://user:pass@loginom.example"]}', "allowed"],
  ['{"network":"closed","allowed":["https://*.example"]}', "allowed"],
  ['{"network":"closed","allowed":["ftp://loginom.example"]}', "allowed"],
  ['{"network":"closed","allowed":["https://x.example$(id)"]}', "allowed"],
  ['{"network":"online","loginom":"https://loginom.example"}', "network"],
  ['{"models":[]}', "network"],
  ['{"network":"closed","loginom":"https://user:pass@loginom.example/app/"}', "loginom"],
  ['{"network":"closed","loginom":"https://loginom.example/app/?token=1"}', "loginom"],
  ['{"network":"closed","models":[{"address":"http://model.example/v1"}]}', "models"],
  ['{"network":"closed","models":[{"address":"http://model.example/v1","ids":[]}]}', "models"],
  ['{"network":"closed","models":[{"address":"http://model.example/{env:KEY}","ids":["m"]}]}', "models"],
  ['{"network":"closed","models":[{"address":"http://model.example/v1","ids":["{env:KEY}"]}]}', "models"],
  ['{"network":"closed","models":[{"address":"http://model.example/v1","ids":["m"],"key":"secret"}]}', "models"],
  ['{"network":"closed","models":{"address":"http://model.example/v1"}}', "models"],
  ['{"updates":false}', "updates"],
  ['{"channel":"beta"}', "channel"],
  ['{"feedUrl":"http://updates.example"}', "feedUrl"],
])("an unusable file names its fault: %s", async (text, issue) => {
  const file = path.join(await temporary(), "policy.json")
  await writeFile(file, text)
  expect(await MachinePolicy.read({ file, trusted })).toEqual({ state: "invalid", file, issue })
})

test("a missing file is no policy; a folder or a link in its place is a fault", async () => {
  const root = await temporary()
  const file = path.join(root, "folder", "policy.json")
  expect(await MachinePolicy.read({ file })).toEqual({ state: "absent", file })
  await mkdir(file, { recursive: true })
  expect(await MachinePolicy.read({ file, trusted })).toEqual({ state: "invalid", file, issue: "unreadable" })
  if (process.platform === "win32") return
  const target = path.join(root, "target.json")
  const link = path.join(root, "policy.json")
  await writeFile(target, "{}")
  await symlink(target, link)
  expect(await MachinePolicy.read({ file: link, trusted })).toEqual({ state: "invalid", file: link, issue: "unreadable" })
})

test.skipIf(process.platform === "win32")("a file the employee can write is refused, whatever it says", async () => {
  const root = await temporary()
  const file = path.join(root, "agent", "policy.json")
  const owner = process.getuid!()
  await mkdir(path.dirname(file))
  await writeFile(file, '{"network":"online"}')
  const allowed = () => MachinePolicy.administratorOnly(file, owner, root)
  await chmod(root, 0o755)
  await chmod(path.dirname(file), 0o755)
  await chmod(file, 0o644)
  expect(await allowed()).toBe(true)
  await chmod(file, 0o666)
  expect(await allowed()).toBe(false)
  await chmod(file, 0o644)
  await chmod(path.dirname(file), 0o777)
  expect(await allowed()).toBe(false)
  await chmod(path.dirname(file), 0o755)
  await chmod(root, 0o775)
  expect(await allowed()).toBe(false)
  expect(await MachinePolicy.administratorOnly(file, owner + 1, root)).toBe(false)
  // The default check asks for the system administrator's own file.
  if (owner !== 0) expect(await MachinePolicy.read({ file })).toEqual({ state: "invalid", file, issue: "permissions" })
})

describe("the check of access rights on Windows", () => {
  const counted = (answer: () => Promise<boolean>) => {
    const calls: string[] = []
    return { calls, check: (file: string) => (calls.push(file), answer()) }
  }

  test("runs once for one state of the file and again when the file changes", async () => {
    const file = path.join(await temporary(), "policy.json")
    await writeFile(file, "{}")
    const { calls, check } = counted(async () => true)
    const trusted = MachinePolicy.remember(check)
    expect(await Promise.all([trusted(file), trusted(file)])).toEqual([true, true])
    expect(await trusted(file)).toBe(true)
    expect(calls).toHaveLength(1)
    await writeFile(file, '{"updates":"off"}')
    expect(await trusted(file)).toBe(true)
    expect(calls).toHaveLength(2)
  })

  test("a check that cannot run is not started for every request, only after a pause or a change", async () => {
    const file = path.join(await temporary(), "policy.json")
    await writeFile(file, "{}")
    const { calls, check } = counted(async () => Promise.reject(new Error("PowerShell is forbidden")))
    const trusted = MachinePolicy.remember(check, 150)
    const read = () => MachinePolicy.read({ file, trusted })
    for (let index = 0; index < 5; index++)
      expect(await read()).toEqual({ state: "invalid", file, issue: "unchecked" })
    expect(calls).toHaveLength(1)
    await writeFile(file, '{"updates":"off"}')
    await read()
    expect(calls).toHaveLength(2)
    await Bun.sleep(200)
    await read()
    expect(calls).toHaveLength(3)
  })

  test("a caller that gives up neither waits nor spoils the answer for the others", async () => {
    const file = path.join(await temporary(), "policy.json")
    await writeFile(file, "{}")
    const answer = Promise.withResolvers<boolean>()
    const { calls, check } = counted(() => answer.promise)
    const trusted = MachinePolicy.remember(check)
    const controller = new AbortController()
    const impatient = MachinePolicy.read({ file, trusted, signal: controller.signal })
    const patient = MachinePolicy.read({ file, trusted })
    await Bun.sleep(20)
    controller.abort(new Error("stopped"))
    await expect(impatient).rejects.toThrow("stopped")
    answer.resolve(true)
    expect(await patient).toEqual({ state: "present", file, fields: {} })
    expect(calls).toHaveLength(1)
  })
})

test.each([
  ["%SystemDrive%\\ProgramData", "REG_EXPAND_SZ", "C:\\ProgramData"],
  ["%systemdrive%\\ProgramData", "REG_EXPAND_SZ", "C:\\ProgramData"],
  ["D:\\Общие данные\\ProgramData", "REG_SZ", "D:\\Общие данные\\ProgramData"],
  ["%Elsewhere%\\ProgramData", "REG_EXPAND_SZ", undefined],
  ["ProgramData", "REG_SZ", undefined],
])("the system's own record of ProgramData is read from the registry: %s", (value, kind, expected) => {
  const key = "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList"
  expect(MachinePolicy.registryProgramData(`\r\n${key}\r\n    ProgramData    ${kind}    ${value}\r\n\r\n`, "C:")).toBe(
    expected,
  )
  expect(MachinePolicy.registryProgramData("", "C:")).toBeUndefined()
})

test("a check whose own program is missing closes the network instead of hiding the file", async () => {
  const file = path.join(await temporary(), "policy.json")
  await writeFile(file, '{"network":"closed"}')
  const error = Object.assign(new Error("spawn powershell.exe ENOENT"), { code: "ENOENT" })
  expect(await MachinePolicy.read({ file, trusted: () => Promise.reject(error) })).toEqual({
    state: "invalid",
    file,
    issue: "unchecked",
  })
})
