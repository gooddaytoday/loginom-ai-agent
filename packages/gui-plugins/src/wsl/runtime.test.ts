import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { createWslRuntime, WslNetworkBlockedError, wslArgs } from "./runtime"
import { createWslWindowsDownloads } from "./windows-downloads"
import { nativeWeb } from "./runtime.fixture"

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

const payload = "approved local file"
const digest = createHash("sha256").update(payload).digest("hex")
const catalogPath = "/microsoft/WSL/master/distributions/DistributionInfo.json"
const releasePath = "/repos/microsoft/WSL/releases/latest"
const installerPath = "/microsoft/WSL/releases/download/2.5.0/wsl.2.5.0.0.x64.msi"
const distroPath = "/debian.wsl"

async function windowsFixture(stall?: string) {
  const root = await mkdtemp(join(tmpdir(), "wsl-windows-test-"))
  const stage = join(root, "stage")
  const calls = join(root, "calls")
  const reached = Promise.withResolvers<void>()
  const disconnected = Promise.withResolvers<void>()
  const paths: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      paths.push(path)
      if (path === stall) {
        request.signal.addEventListener("abort", () => disconnected.resolve(), { once: true })
        return new nativeWeb.Response(
          new ReadableStream({
            start(body) {
              body.enqueue(new TextEncoder().encode("partial"))
              reached.resolve()
            },
          }),
        )
      }
      if (path === catalogPath)
        return nativeWeb.Response.json({
          ModernDistributions: {
            Debian: [
              {
                Name: "Debian",
                FriendlyName: "Debian",
                Amd64Url: {
                  Url: "https://vendor.invalid" + distroPath,
                  Sha256: "0x" + digest.toUpperCase(),
                },
              },
              {
                Name: "Invalid",
                FriendlyName: "Invalid",
                Amd64Url: { Url: "https://vendor.invalid/invalid.wsl", Sha256: "0x00" },
              },
            ],
          },
          Distributions: [
            {
              Name: "OracleLinux",
              FriendlyName: "Oracle Linux",
              Amd64PackageUrl: "https://vendor.invalid/oracle.appx",
              Arm64PackageUrl: null,
            },
          ],
        })
      if (path === releasePath)
        return nativeWeb.Response.json({
          assets: [
            {
              name: "wsl.2.5.0.0.x64.msi",
              browser_download_url: "https://github.com" + installerPath,
              digest: "sha256:" + digest,
            },
          ],
        })
      if (path === distroPath || path === installerPath) return new nativeWeb.Response(payload)
      return new nativeWeb.Response(null, { status: 404 })
    },
  })
  const originalPath = process.env.PATH
  const originalTemp = process.env.TMPDIR
  await mkdir(stage)
  for (const command of ["wsl", "powershell.exe"]) {
    await writeFile(join(root, command), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${calls}"\n`, { mode: 0o700 })
  }
  process.env.PATH = root + delimiter + originalPath
  process.env.TMPDIR = stage
  let mode = "online"

  const runtime = createWslRuntime((key) => key, {
    discover: () => "",
    allowWindowsDownloads: async () => {
      if (mode === "invalid") throw Error("invalid policy")
      return mode === "online"
    },
    windowsDownloads: createWslWindowsDownloads(
      (url, signal) => {
        const request = new nativeWeb.AbortController()
        signal.throwIfAborted()
        signal.addEventListener("abort", () => request.abort(signal.reason), { once: true })
        return Bun.fetch(new URL(url.pathname, server.url), { signal: request.signal })
      },
      async () => "x64",
    ),
  })
  return {
    root,
    stage,
    calls,
    paths,
    runtime,
    reached: reached.promise,
    disconnected: disconnected.promise,
    mode: (value: string) => {
      mode = value
    },
    async [Symbol.asyncDispose]() {
      if (originalPath === undefined) delete process.env.PATH
      else process.env.PATH = originalPath
      if (originalTemp === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = originalTemp
      await server.stop(true)
      await rm(root, { force: true, recursive: true })
    },
  }
}

test.skipIf(process.platform === "win32")(
  "closed policies leave local WSL discovery available and block external requests",
  async () => {
    await using f = await windowsFixture()
    for (const mode of ["device", "invalid"]) {
      f.mode(mode)
      expect(await f.runtime.listInstalled()).toEqual([])
      await expect(f.runtime.listOnline()).rejects.toBeInstanceOf(WslNetworkBlockedError)
      await expect(f.runtime.installRuntimeElevated()).rejects.toBeInstanceOf(WslNetworkBlockedError)
      await expect(f.runtime.installDistro("Debian")).rejects.toBeInstanceOf(WslNetworkBlockedError)
    }
    expect(f.paths).toEqual([])
    expect((await readFile(f.calls, "utf8")).trim().split("\n")).toEqual(["--list --verbose", "--list --verbose"])
  },
)

test.skipIf(process.platform === "win32")("lists valid modern and x64-only legacy catalog entries", async () => {
  await using f = await windowsFixture()
  expect(await f.runtime.listOnline()).toEqual([
    { name: "Debian", label: "Debian" },
    { name: "OracleLinux", label: "Oracle Linux" },
  ])
  expect(f.paths).toEqual([catalogPath])
})

for (const [label, path, requests] of [
  ["catalog", catalogPath, [catalogPath]],
  ["runtime", installerPath, [releasePath, installerPath]],
  ["distro", distroPath, [catalogPath, distroPath]],
] as const) {
  test.skipIf(process.platform === "win32")(
    `tightening policy during Windows WSL ${label} stops the body before handoff`,
    async () => {
      await using f = await windowsFixture(path)
      const opts = { timeoutMs: 3000 }
      const pending =
        label === "catalog"
          ? f.runtime.listOnline(opts)
          : label === "runtime"
            ? f.runtime.installRuntimeElevated(opts)
            : f.runtime.installDistro("Debian", opts)
      await Promise.race([
        f.reached,
        pending.then(() => {
          throw Error("Download unexpectedly completed")
        }),
      ])
      f.mode("device")
      await expect(pending).rejects.toBeInstanceOf(WslNetworkBlockedError)
      await f.disconnected
      expect(f.paths).toEqual([...requests])
      expect(await Bun.file(f.calls).exists()).toBe(false)
      expect(await readdir(f.stage)).toEqual([])
    },
  )
}

test.skipIf(process.platform === "win32")(
  "Windows receives a complete local distro image and can finish after policy changes",
  async () => {
    await using f = await windowsFixture()
    const finish = join(f.root, "finish")
    await writeFile(
      join(f.root, "wsl"),
      `#!/bin/sh
[ "$1" = --install ] && [ "$2" = --from-file ] && [ "$4" = --name ] && [ "$5" = Debian ] && [ "$6" = --no-launch ] || exit 1
cat "$3" > "${f.calls}"
while [ ! -f "${finish}" ]; do sleep .05; done
`,
      { mode: 0o700 },
    )
    const pending = f.runtime.installDistro("Debian", { timeoutMs: 3000 })
    try {
      const deadline = AbortSignal.timeout(2000)
      while (!(await Bun.file(f.calls).exists())) {
        deadline.throwIfAborted()
        await Bun.sleep(10)
      }
      f.mode("device")
      await Bun.sleep(300)
      await writeFile(finish, "")
      await pending
    } finally {
      await writeFile(finish, "")
      await pending.catch(() => undefined)
    }
    expect(await readFile(f.calls, "utf8")).toBe(payload)
    expect(f.paths).toEqual([catalogPath, distroPath])
    expect(await readdir(f.stage)).toEqual([])
  },
)

test.skipIf(process.platform === "win32")("hands the MSI and digest to the elevated Windows installer", async () => {
  await using f = await windowsFixture()
  const fixture = join(f.root, "installer.ts")
  await writeFile(
    fixture,
    `
    import { readFile, writeFile } from "node:fs/promises";
    const outer = Buffer.from(process.argv.at(-1), "base64").toString("utf16le");
    const command = outer.match(/'-EncodedCommand','([^']+)'/)[1];
    const inner = Buffer.from(command, "base64").toString("utf16le");
    if (!outer.includes("-Verb RunAs") || !inner.includes("Get-AuthenticodeSignature") ||
        !inner.includes("-LimitAccess") || !inner.includes("msiexec.exe")) process.exit(1);
    const source = inner.match(/\\$source = '([^']+)'/)[1];
    const hash = inner.match(/\\$expectedHash = '([^']+)'/)[1];
    await writeFile(${JSON.stringify(f.calls)}, JSON.stringify({ bytes: await readFile(source, "utf8"), hash, script: inner }));
  `,
  )
  await writeFile(join(f.root, "powershell.exe"), `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, {
    mode: 0o700,
  })
  expect(await f.runtime.installRuntimeElevated()).toBe(false)
  const handoff = await Bun.file(f.calls).json()
  expect(handoff.bytes).toBe(payload)
  expect(handoff.hash).toBe(digest)
  // The downloaded path is only a copy source. Validation and installation share the protected path.
  expect(handoff.script).toMatch(/\[IO\.Directory\]::CreateDirectory\(\$stagePath, \$directorySecurity\)/)
  expect(handoff.script).toContain("$security.SetOwner($administrators)")
  expect(handoff.script).toMatch(/\[IO\.FileStream\]::new\(\$file, 'CreateNew', [^\n]+, \$fileSecurity\)/)
  expect(handoff.script).toContain("Get-FileHash -LiteralPath $file")
  expect(handoff.script).toContain("Get-AuthenticodeSignature -LiteralPath $file")
  expect(handoff.script).toContain(`@('/i', ('"' + $file + '"'), '/passive','/norestart')`)
  expect(f.paths).toEqual([releasePath, installerPath])
  expect(await readdir(f.stage)).toEqual([])
})
