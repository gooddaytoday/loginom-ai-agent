import { expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, readdir, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { browserProfileRoot, ownBrowserProfile, retireBrowserProfile } from "../src/browser-profile"

const fixture = async (run: (directory: string) => Promise<void>) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "loginom-browser-profile-")))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
const gone = (path: string) => expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" })

test("Windows profile root must carry a drive letter", () => {
  expect(browserProfileRoot(["\\Temp", "C:\\Users\\u\\Temp", "D:\\Temp"], "win32")).toBe("C:\\Users\\u\\Temp")
  expect(browserProfileRoot([undefined, "relative", "C:/Temp"], "win32")).toBe("C:/Temp")
  expect(browserProfileRoot(["\\Temp", "\\\\server\\share\\Temp", "Temp"], "win32")).toBeUndefined()
  expect(browserProfileRoot(["relative", "/tmp"], "linux")).toBe("/tmp")
})

test("Host creates the profile atomically under the real root and removes only that tree", () =>
  fixture(async (directory) => {
    const root = join(directory, "temp")
    await mkdir(root)
    await symlink(root, join(directory, "alias"), process.platform === "win32" ? "junction" : "dir")
    const profile = await ownBrowserProfile(join(directory, "alias"))
    expect(profile.root).toBe(root)
    expect(dirname(profile.path)).toBe(root)
    expect(basename(profile.path)).toStartWith("lb")
    expect(await readdir(profile.path)).toEqual([])
    await mkdir(join(profile.path, "Default", "Cache"), { recursive: true })
    await writeFile(join(profile.path, "Default", "Cache", "data"), "x")
    await writeFile(join(root, "neighbour"), "kept")
    expect(await retireBrowserProfile(profile)).toBe(true)
    await gone(profile.path)
    expect(await readdir(root)).toEqual(["neighbour"])
    // Runtime removes its own profile on a healthy close.
    const removed = await ownBrowserProfile(root)
    await rm(removed.path, { recursive: true })
    expect(await retireBrowserProfile(removed)).toBe(true)
  }))

test("a replaced root, a linked profile or a different directory is never removed", () =>
  fixture(async (directory) => {
    const link = process.platform === "win32" ? "junction" : "dir"
    for (const mode of ["root-link", "root-moved", "profile-link", "profile-replaced"]) {
      const root = join(directory, mode)
      const victim = join(directory, mode + "-victim")
      await mkdir(root)
      const profile = await ownBrowserProfile(root)
      const name = basename(profile.path)
      await mkdir(join(victim, name), { recursive: true })
      await writeFile(join(victim, name, "sentinel"), "user data")
      if (mode === "root-link" || mode === "root-moved") await rename(root, root + "-moved")
      if (mode === "root-link") await symlink(victim, root, link)
      if (mode === "profile-link") {
        await rm(profile.path, { recursive: true })
        await symlink(join(victim, name), profile.path, link)
      }
      if (mode === "profile-replaced") {
        // ext4 may reuse the inode at once; its birth time is only jiffy-precise.
        await Bun.sleep(20)
        await rm(profile.path, { recursive: true })
        await mkdir(profile.path)
        await writeFile(join(profile.path, "sentinel"), "user data")
      }
      expect({ mode, retired: await retireBrowserProfile(profile) }).toEqual({ mode, retired: false })
      expect(await Bun.file(join(victim, name, "sentinel")).text()).toBe("user data")
      if (mode === "profile-replaced") expect(await Bun.file(join(profile.path, "sentinel")).text()).toBe("user data")
      if (mode.startsWith("root-")) expect((await stat(join(root + "-moved", name))).isDirectory()).toBe(true)
    }
  }))

// Windows keeps the real Chromium-style lock case in process.test.ts. Root ignores
// permission bits, so it uses the immutable attribute instead.
test.skipIf(process.platform === "win32")("a profile that stays locked is refused within the removal budget", () =>
  fixture(async (directory) => {
    const profile = await ownBrowserProfile(directory)
    const locked = join(profile.path, "Default")
    await mkdir(locked)
    await writeFile(join(locked, "Cookies"), "x")
    const root = process.getuid?.() === 0
    const lock = (on: boolean) => root
      ? Bun.spawn(["chattr", on ? "+i" : "-i", join(locked, "Cookies")]).exited
      : chmod(locked, on ? 0o500 : 0o700).then(() => 0)
    expect(await lock(true)).toBe(0)
    try {
      const started = performance.now()
      expect(await retireBrowserProfile(profile, 1_500)).toBe(false)
      expect(performance.now() - started).toBeLessThan(3_000)
      expect(await Bun.file(join(locked, "Cookies")).text()).toBe("x")
    } finally {
      await lock(false)
    }
    expect(await retireBrowserProfile(profile)).toBe(true)
    await gone(profile.path)
  }))
