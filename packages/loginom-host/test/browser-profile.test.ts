import { expect, spyOn, test } from "bun:test"
import type { BigIntStats, PathLike, StatOptions, Stats } from "node:fs"
import fs from "node:fs/promises"
import { chmod, mkdir, mkdtemp, readdir, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { ownBrowserProfile, retireBrowserProfile } from "../src/browser-profile"

const fixture = async (run: (directory: string) => Promise<void>) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "loginom-browser-profile-")))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
const gone = (path: string) => expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" })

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
    const sibling = join(directory, "sibling")
    await mkdir(sibling)
    await writeFile(join(sibling, "sentinel"), "kept")
    await symlink(sibling, join(profile.path, "link"), process.platform === "win32" ? "junction" : "dir")
    await writeFile(join(root, "neighbour"), "kept")
    expect(await retireBrowserProfile(profile)).toBe(true)
    await gone(profile.path)
    expect(await readdir(root)).toEqual(["neighbour"])
    expect(await Bun.file(join(sibling, "sentinel")).text()).toBe("kept")
    // An already absent profile under the same root also confirms retirement.
    const removed = await ownBrowserProfile(root)
    await rm(removed.path, { recursive: true })
    expect(await retireBrowserProfile(removed)).toBe(true)
  }))

test("a replaced root, a linked profile or a different directory is never removed", () =>
  fixture(async (directory) => {
    const link = process.platform === "win32" ? "junction" : "dir"
    for (const mode of ["root-link", "root-moved", "root-replaced", "profile-link", "profile-replaced"]) {
      const root = join(directory, mode)
      const victim = join(directory, mode + "-victim")
      await mkdir(root)
      const profile = await ownBrowserProfile(root)
      const name = basename(profile.path)
      await mkdir(join(victim, name), { recursive: true })
      await writeFile(join(victim, name, "sentinel"), "user data")
      if (mode.startsWith("root-")) await rename(root, root + "-moved")
      if (mode === "root-link") await symlink(victim, root, link)
      if (mode === "root-replaced") {
        await mkdir(root)
        await rename(join(root + "-moved", name), profile.path)
        await writeFile(join(profile.path, "sentinel"), "user data")
      }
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
      if (mode.endsWith("-replaced")) expect(await Bun.file(join(profile.path, "sentinel")).text()).toBe("user data")
      if (mode === "root-link" || mode === "root-moved") expect((await stat(join(root + "-moved", name))).isDirectory()).toBe(true)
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
      expect(await retireBrowserProfile(profile, performance.now() + 1_500)).toBeUndefined()
      expect(performance.now() - started).toBeLessThan(3_000)
      expect(await Bun.file(join(locked, "Cookies")).text()).toBe("x")
    } finally {
      await lock(false)
    }
    expect(await retireBrowserProfile(profile)).toBe(true)
    await gone(profile.path)
  }))

test.each(["lstat", "realpath", "readdir"] as const)("a stalled %s expires without deleting the profile later", (method) =>
  fixture(async (directory) => {
    const profile = await ownBrowserProfile(directory)
    const cookie = join(profile.path, "Cookies")
    await writeFile(cookie, "owned")
    const release = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const resumed = Promise.withResolvers<void>()
    const reads: {
      lstat(path: PathLike, options?: StatOptions): Promise<Stats | BigIntStats>
      realpath(path: PathLike): Promise<string>
      readdir(path: PathLike): Promise<string[]>
    } = fs
    const original = { lstat: reads.lstat, realpath: reads.realpath, readdir: reads.readdir }
    const pause = async <T>(path: PathLike, read: () => Promise<T>) => {
      if (path !== profile.path) return read()
      started.resolve()
      await release.promise
      try {
        return await read()
      } finally {
        resumed.resolve()
      }
    }
    const stalled = method === "lstat"
      ? spyOn(reads, "lstat").mockImplementation((path, options) => pause(path, () => original.lstat(path, options)))
      : method === "realpath"
        ? spyOn(reads, "realpath").mockImplementation((path) => pause(path, () => original.realpath(path)))
        : spyOn(reads, "readdir").mockImplementation((path) => pause(path, () => original.readdir(path)))
    try {
      const retiring = retireBrowserProfile(profile, performance.now() + 500)
      await started.promise
      expect(await retiring).toBeUndefined()
      expect(await Bun.file(cookie).text()).toBe("owned")
    } finally {
      stalled.mockRestore()
      release.resolve()
      await resumed.promise
    }
    await Bun.sleep(20)
    expect(await Bun.file(cookie).text()).toBe("owned")
  }))

test("failed profile validation removes only the empty directory just created", () =>
  fixture(async (directory) => {
    const original = fs.realpath
    const reads: { realpath(path: PathLike): Promise<string> } = fs
    const failed = spyOn(reads, "realpath").mockImplementation((path) =>
      typeof path === "string" && basename(path).startsWith("lb")
        ? Promise.reject(new Error("Cannot resolve the new profile"))
        : original(path))
    try {
      await expect(ownBrowserProfile(directory)).rejects.toThrow("Cannot resolve the new profile")
      expect(await readdir(directory)).toEqual([])
    } finally {
      failed.mockRestore()
    }
  }))
