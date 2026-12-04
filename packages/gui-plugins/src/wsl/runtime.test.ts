import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { createWslRuntime, WslNetworkBlockedError, wslArgs } from "./runtime"

test("wslArgs bypasses the distro default shell", () => {
  expect(wslArgs(["sh", "-lc", 'printf "%s\\n" "$HOME"'], "Debian")).toEqual([
    "-d",
    "Debian",
    "--exec",
    "sh",
    "-lc",
    'printf "%s\\n" "$HOME"',
  ])
  expect(wslArgs(["bash", "-se"], "Debian", "root")).toEqual([
    "-d",
    "Debian",
    "--user",
    "root",
    "--exec",
    "bash",
    "-se",
  ])
})

// Exercise the real wsl.exe argv path: with `--`, WSL routes the command line through the distro's
// default shell, which expands `$cli` to "" before `sh` runs the script (#48640).
const runtime = createWslRuntime((key) => key)

const distro =
  process.platform === "win32" && (await runtime.probeRuntime()).available
    ? (await runtime.listInstalled().catch(() => [])).find((item) => item.isDefault)?.name
    : undefined

// A cold WSL VM takes several seconds to answer.
test.skipIf(!distro)(
  "inline scripts keep their own variable expansion inside WSL",
  async () => {
    const result = await runtime.runWslSh(['cli="from-script"', 'printf "%s\\n" "$cli"'].join("\n"), distro)
    expect(result.code).toBe(0)
    expect(result.stdout.trim()).toBe("from-script")
  },
  30_000,
)

test.skipIf(process.platform === "win32")("closed policies leave local WSL commands available and prevent Windows downloads", async () => {
  const root = await mkdtemp(join(tmpdir(), "wsl-contour-"))
  const calls = join(root, "calls")
  const path = process.env.PATH

  try {
    for (const command of ["wsl", "wsl.exe", "powershell.exe"])
      await writeFile(join(root, command), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${calls}"\n`, { mode: 0o700 })

    process.env.PATH = root + delimiter + path

    let mode = "online"

    const runtime = createWslRuntime((key) => key, {
      discover: () => "",
      allowWindowsDownloads: async () => {
        if (mode === "invalid") throw Error("invalid policy")

        return mode === "online"
      },
    })

    await runtime.listOnline()

    for (const closed of ["device", "intranet", "invalid"]) {
      mode = closed
      await runtime.listInstalled()
      await expect(runtime.listOnline()).rejects.toBeInstanceOf(WslNetworkBlockedError)
      await expect(runtime.installRuntimeElevated()).rejects.toBeInstanceOf(WslNetworkBlockedError)
      await expect(runtime.installDistro("Debian")).rejects.toBeInstanceOf(WslNetworkBlockedError)
    }

    expect((await readFile(calls, "utf8")).trim().split("\n")).toEqual([
      "--list --online",
      "--list --verbose",
      "--list --verbose",
      "--list --verbose",
    ])
  } finally {
    if (path === undefined) delete process.env.PATH
    else process.env.PATH = path
    await rm(root, { force: true, recursive: true })
  }
})
