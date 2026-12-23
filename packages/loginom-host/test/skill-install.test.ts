import { expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, realpath, rename, rm, stat, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { Flock } from "../../core/src/util/flock"
import { prepareLocalSkill } from "../src/skill-install/index"

const columns = "---\nname: columns\ndescription: Checks columns.\n---\n"
const lock = <T>(name: string, control: string, run: () => Promise<T>) =>
  Flock.withLock("skill-install:" + name, run, { dir: control })

test("publication copies the prepared tree and survives moving the original", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "loginom-install-"))
  try {
    const source = join(root, "columns")
    const home = join(root, "home")
    await mkdir(home)
    await Bun.write(join(source, "SKILL.md"), [
      "---", "name: columns", "description: Checks columns.", "compatibility: Node 24",
      "allowed-tools: Read", "---", "[Resource](references/example.bin)", "",
    ].join("\n"))
    const bytes = new Uint8Array([0, 10, 255])
    await Bun.write(join(source, "references/example.bin"), bytes)
    const script = join(source, "scripts/columns.sh")
    await Bun.write(script, "#!/bin/sh\n")
    if (process.platform !== "win32") await chmod(script, 0o755)
    await Bun.write(join(source, ".git/config"), "excluded")
    const installed = join(home, ".agents/skills/columns")
    const admitted = new Set<string>()
    const candidate = await prepareLocalSkill(source, home, (paths) => {
      paths.forEach((path) => admitted.add(path))
      return Promise.resolve()
    }, { lock })
    try {
      expect(candidate.path).toBe(installed)
      expect(candidate.warnings).toEqual([
        "Declared environment requirements: Node 24",
        "Declared tools (permissions unchanged): Read",
      ])
      expect(admitted.has(join(source, "references/example.bin"))).toBe(true)
      expect(await Bun.file(join(installed, "SKILL.md")).exists()).toBe(false)
      await rename(source, join(root, "moved"))
      expect(await candidate.publish(undefined)).toBe("installed")
      expect(new Uint8Array(await Bun.file(join(installed, "references/example.bin")).arrayBuffer())).toEqual(bytes)
      expect(await Bun.file(join(installed, ".git/config")).exists()).toBe(false)
      if (process.platform !== "win32") expect((await stat(join(installed, "scripts/columns.sh"))).mode & 0o111).toBe(0o111)
    } finally {
      await candidate.dispose()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("local preparation blocks a second skill and linked files outside the source", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-install-scope-"))
  try {
    const source = join(root, "columns")
    const home = join(root, "home")
    await mkdir(home)
    const header = "---\nname: columns\ndescription: Checks columns.\n---\n"
    await Bun.write(join(source, "SKILL.md"), header)
    const nested = join(source, "example", "SKILL.md")
    await Bun.write(nested, header.replace("name: columns", "name: example"))
    const prepare = () => prepareLocalSkill(source, home, async () => {}, { lock })
    await expect(prepare()).rejects.toThrow("SKILL.md, example/SKILL.md")
    await rm(nested)
    const lowercase = join(source, "example", "skill.md")
    await Bun.write(lowercase, header.replace("name: columns", "name: example"))
    await expect(prepare()).rejects.toThrow("SKILL.md, example/skill.md")
    await rm(lowercase)
    if (process.platform !== "win32") {
      await Bun.write(join(root, "outside.txt"), "outside resource")
      await symlink("../outside.txt", join(source, "outside.txt"))
      await expect(prepare()).rejects.toThrow("Link leaves the portable skill folder")
    }
    expect(await Bun.file(join(home, ".agents/skills/columns/SKILL.md")).exists()).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("replacement never claims a directory containing a different skill", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "loginom-install-replace-owner-"))
  try {
    const source = join(root, "columns")
    const home = join(root, "home")
    const directory = join(home, ".agents/skills/columns")
    const existing = join(directory, "SKILL.md")
    const nested = join(directory, "sales/SKILL.md")
    const sales = columns.replace("name: columns", "name: sales")
    await Bun.write(join(source, "SKILL.md"), columns + "New version")
    const prepare = async () => {
      const candidate = await prepareLocalSkill(source, home, async () => {}, { lock })
      await candidate.dispose()
    }

    await Bun.write(nested, sales)
    await expect(prepare()).rejects.toThrow("The destination is not a standalone copy of columns")
    expect(await Bun.file(nested).text()).toBe(sales)

    await Bun.write(existing, sales)
    await rm(join(directory, "sales"), { recursive: true })
    await expect(prepare()).rejects.toThrow("The destination is not a standalone copy of columns")
    expect(await Bun.file(existing).text()).toBe(sales)

    await Bun.write(existing, columns)
    const candidate = await prepareLocalSkill(source, home, async () => {}, {
      lock,
      async move(from, to) {
        if (from === directory) await Bun.write(nested, sales)
        await rename(from, to)
      },
    })
    try {
      await expect(candidate.publish(candidate.previous)).rejects.toThrow("sales/SKILL.md")
      expect(await Bun.file(existing).text()).toBe(columns)
      expect(await Bun.file(nested).text()).toBe(sales)
    } finally {
      await candidate.dispose()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test.skipIf(process.platform === "win32")("an unreadable installed directory is authorized before its entries are resolved", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "loginom-install-root-access-"))
  try {
    const source = join(root, "columns")
    const home = join(root, "home")
    const installed = join(home, ".agents/skills/columns")
    await mkdir(installed, { recursive: true })
    await Bun.write(join(source, "SKILL.md"), "---\nname: columns\ndescription: Checks columns.\n---\n")
    await symlink("missing-private-resource", join(installed, "unreadable-entry"))
    await expect(prepareLocalSkill(source, home, async () => {}, {
      lock,
      async authorizeInstalled(path, resources) {
        expect(path).toBe(installed)
        expect(resources).toEqual([installed])
        throw Error("installed root access refused")
      },
    })).rejects.toThrow("installed root access refused")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test.skipIf(process.platform === "win32")("a resource disappearing during installed access reports a changed copy", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "loginom-install-resource-moved-"))
  try {
    const source = join(root, "columns")
    const home = join(root, "home")
    const installed = join(home, ".agents/skills/columns")
    const resource = join(installed, "resource.csv")
    await Bun.write(join(source, "SKILL.md"), columns + "New")
    await Bun.write(join(installed, "SKILL.md"), columns + "Old")
    await Bun.write(resource, "id")
    await symlink("resource.csv", join(installed, "alias.csv"))

    await expect(prepareLocalSkill(source, home, async () => {}, {
      lock,
      async authorizeInstalled(_path, resources) {
        if (resources.length === 1 && resources[0] === installed)
          await rename(resource, join(root, "moved"))
      },
    })).rejects.toThrow("The installed skill changed while checking read access")
    expect(await Bun.file(join(installed, "SKILL.md")).text()).toBe(columns + "Old")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("concurrent replacement candidates get consent for the installed revision", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-replace-race-"))
  try {
    const source = join(root, "columns")
    const home = join(root, "home")
    await mkdir(home)
    await Bun.write(join(source, "SKILL.md"), "---\nname: columns\ndescription: Checks columns.\n---\n")
    const asset = join(source, "references/value.md")
    await Bun.write(asset, "original")
    const first = await prepareLocalSkill(source, home, async () => {}, { lock })
    await first.publish(undefined)
    await first.dispose()
    await Bun.write(asset, "first revision")
    const winner = await prepareLocalSkill(source, home, async () => {}, { lock })
    await Bun.write(asset, "second revision")
    const other = await prepareLocalSkill(source, home, async () => {}, { lock })
    const [a, b] = await Promise.all([winner.publish(winner.previous), other.publish(other.previous)])
    const published = a === "installed" ? winner : other
    const stale = a === "installed" ? other : winner
    const previousValue = a === "installed" ? "first revision" : "second revision"
    const requestedValue = a === "installed" ? "second revision" : "first revision"
    const disputed = a === "installed" ? b : a
    expect([a, b].filter((item) => item === "installed")).toHaveLength(1)
    expect(disputed).toMatchObject({ previous: { digest: published.digest } })
    const installedResource = join(other.path, "references/value.md")
    expect(await Bun.file(installedResource).text()).toBe(previousValue)
    if (typeof disputed === "string") throw Error("The stale approval unexpectedly published")
    expect(await stale.publish(disputed.previous)).toBe("installed")
    expect(await Bun.file(installedResource).text()).toBe(requestedValue)
    await Promise.all([winner.dispose(), other.dispose()])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("publication failure restores the previous tree and a later attempt recovers an interrupted move", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-replace-recover-"))
  try {
    const source = join(root, "columns")
    const home = join(root, "home")
    await mkdir(home)
    await Bun.write(join(source, "SKILL.md"), "---\nname: columns\ndescription: Checks columns.\n---\n")
    const asset = join(source, "references/value.md")
    await Bun.write(asset, "previous")
    const first = await prepareLocalSkill(source, home, async () => {}, { lock })
    expect(await first.publish(undefined)).toBe("installed")
    await first.dispose()
    await Bun.write(asset, "candidate")
    const resource = join(first.path, "references/value.md")

    const abandoned = await prepareLocalSkill(source, home, async () => {}, {
      lock,
      async move(from, to) {
        await rename(from, to)
        if (basename(String(to)) === "next") throw Error("interrupted before saving predecessor")
      },
    })
    await expect(abandoned.publish(abandoned.previous)).rejects.toThrow("interrupted before saving predecessor")
    await abandoned.dispose()
    expect(await Bun.file(resource).text()).toBe("previous")

    const failed = await prepareLocalSkill(source, home, async () => {}, {
      lock,
      async move(from, to) {
        if (basename(String(from)) === "next" && to === first.path) throw Error("injected publication failure")
        await rename(from, to)
      },
    })
    await expect(failed.publish(failed.previous)).rejects.toThrow("injected publication failure")
    expect(await Bun.file(resource).text()).toBe("previous")
    await failed.dispose()

    const interrupted = await prepareLocalSkill(source, home, async () => {}, {
      lock,
      async move(from, to) {
        await rename(from, to)
        if (from === first.path) throw Error("interrupted after saving predecessor")
      },
    })
    await expect(interrupted.publish(interrupted.previous)).rejects.toThrow("interrupted after saving predecessor")
    expect(await Bun.file(resource).exists()).toBe(false)
    await interrupted.dispose()
    const recovered = await prepareLocalSkill(source, home, async () => {}, { lock })
    expect(await Bun.file(resource).text()).toBe("previous")
    expect(recovered.previous?.digest).toBe(first.digest)
    expect(await recovered.publish(recovered.previous)).toBe("installed")
    expect(await Bun.file(resource).text()).toBe("candidate")
    await recovered.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("replacement reauthorizes new resources before comparing the installed revision", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-install-read-race-"))
  try {
    const source = join(root, "columns")
    const home = join(root, "home")
    const local = join(source, "SKILL.md")
    await Bun.write(local, columns)
    await mkdir(home)
    const first = await prepareLocalSkill(source, home, async () => {}, { lock })
    await first.publish(undefined)
    await first.dispose()
    await Bun.write(local, columns + "Replacement")
    const added = join(first.path, "references/addition.md")
    const reads: string[][] = []
    let addedOnce = false
    const candidate = await prepareLocalSkill(source, home, async () => {}, {
      lock: (name, control, run) => lock(name, control, async () => {
        if (!addedOnce) {
          addedOnce = true
          await Bun.write(added, "New installed resource")
        }
        return run()
      }),
      async authorizeInstalled(_path, paths) { reads.push(paths) },
    })
    try {
      expect(reads.at(0)).toEqual([first.path])
      expect(reads.at(-1)?.includes(added)).toBe(true)
      expect(candidate.previous?.digest).not.toBe(first.digest)
      expect(await candidate.publish(first)).toEqual({ previous: candidate.previous })
      expect(await Bun.file(added).text()).toBe("New installed resource")
    } finally {
      await candidate.dispose()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("a retry cleans a predecessor only when it recognizes the published revision", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-install-published-"))
  try {
    const source = join(root, "columns")
    const home = join(root, "home")
    const local = join(source, "SKILL.md")
    const prepare = () => prepareLocalSkill(source, home, async () => {}, { lock })
    await Bun.write(local, columns + "Old copy")
    await mkdir(home)
    const first = await prepare()
    await first.publish(undefined)
    await first.dispose()

    const published = columns + "New copy"
    await Bun.write(local, published)
    const installed = join(first.path, "SKILL.md")
    let backup: string | undefined
    const candidate = await prepareLocalSkill(source, home, async () => {}, {
      lock,
      async move(from, to) {
        await rename(from, to)
        if (to === first.path) throw Error("interrupted after publishing")
        if (from === first.path) backup = String(to)
      },
    })
    await expect(candidate.publish(candidate.previous)).rejects.toThrow("interrupted after publishing")
    await candidate.dispose()
    expect(await Bun.file(installed).text()).toBe(published)
    if (!backup) throw Error("Expected the previous skill copy")
    const replacement = dirname(backup)
    const legacy = join(dirname(replacement), candidate.digest)
    await rename(backup, legacy)
    await rm(replacement, { recursive: true })
    backup = legacy

    await Bun.write(installed, columns + "Edited externally")
    await expect(prepare()).rejects.toThrow("the saved versions were kept")
    expect(await Bun.file(installed).text()).toBe(columns + "Edited externally")
    if (!backup) throw Error("Expected the previous skill copy")
    expect(await Bun.file(join(backup, "SKILL.md")).text()).toBe(columns + "Old copy")

    await Bun.write(installed, published)
    const nested = join(backup, "sales", "SKILL.md")
    const sales = columns.replace("name: columns", "name: sales")
    await Bun.write(nested, sales)
    const prepareWithoutBackupAccess = async () => {
      const prepared = await prepareLocalSkill(source, home, async () => {}, {
        lock,
        async authorizeInstalled(_path, resources) {
          if (resources.includes(join(first.path, "sales", "SKILL.md"))) throw Error("backup read denied")
        },
      })
      await prepared.dispose()
    }
    await expect(prepareWithoutBackupAccess()).rejects.toThrow("backup read denied")
    await expect(prepare()).rejects.toThrow("sales/SKILL.md")
    expect(await Bun.file(nested).text()).toBe(sales)
    expect(await Bun.file(installed).text()).toBe(published)

    const detached = join(root, "detached")
    await rename(first.path, detached)
    await expect(prepare()).rejects.toThrow("the saved versions were kept")
    expect(await Bun.file(nested).text()).toBe(sales)
    expect(await Bun.file(installed).exists()).toBe(false)
    await rename(detached, first.path)
    await rm(dirname(nested), { recursive: true })

    const retry = await prepare()
    try {
      expect(await retry.publish(retry.previous)).toBe("already-installed")
      await expect(stat(backup)).rejects.toMatchObject({ code: "ENOENT" })
    } finally {
      await retry.dispose()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

for (const failure of ["rename", "remove"] as const) test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  `a published skill is never rolled back if backup cleanup fails on ${failure}`,
  async () => {
    const root = await mkdtemp(join(tmpdir(), "loginom-install-cleanup-"))
    try {
      const source = join(root, "columns")
      const home = join(root, "home")
      const local = join(source, "SKILL.md")
      const prepare = () => prepareLocalSkill(source, home, async () => {}, { lock })
      await mkdir(home)
      await Bun.write(local, columns + "Old copy")
      const first = await prepare()
      await first.publish(undefined)
      await first.dispose()

      await Bun.write(local, columns + "New copy")
      let backup: string | undefined
      let readonly: string | undefined
      let leftover: string | undefined
      const candidate = await prepareLocalSkill(source, home, async () => {}, {
        lock,
        async move(from, to) {
          await rename(from, to)
          if (from === first.path) backup = String(to)
          if (to === first.path && backup && failure === "rename") {
            leftover = backup
            readonly = dirname(backup)
            await chmod(readonly, 0o500)
          }
          if (basename(String(to)) === "retired" && failure === "remove") {
            leftover = readonly = String(to)
            await chmod(readonly, 0o500)
          }
        },
      })
      try {
        expect(await candidate.publish(candidate.previous)).toBe("installed")
        expect(await Bun.file(join(first.path, "SKILL.md")).text()).toBe(columns + "New copy")
        expect(leftover).toBeDefined()
        expect(await stat(leftover!).then((info) => info.isDirectory())).toBe(true)
        const same = await prepare()
        try {
          expect(await same.publish(same.previous)).toBe("already-installed")
        } finally {
          await same.dispose()
        }
      } finally {
        if (readonly) await chmod(readonly, 0o700)
        await candidate.dispose()
      }
      await rm(first.path, { recursive: true })
      const retry = await prepare()
      try {
        expect(retry.previous).toBeUndefined()
        await expect(stat(leftover!)).rejects.toMatchObject({ code: "ENOENT" })
        expect(await Bun.file(join(first.path, "SKILL.md")).exists()).toBe(false)
        expect(await retry.publish(retry.previous)).toBe("installed")
        expect(await Bun.file(join(first.path, "SKILL.md")).text()).toBe(columns + "New copy")
      } finally {
        await retry.dispose()
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

test("rechecks the moved predecessor before replacing it", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "loginom-install-predecessor-edit-"))
  try {
    const source = join(root, "columns")
    const home = join(root, "home")
    const local = join(source, "SKILL.md")
    await mkdir(home)
    await Bun.write(local, columns + "Original")
    const first = await prepareLocalSkill(source, home, async () => {}, { lock })
    expect(await first.publish(undefined)).toBe("installed")
    await first.dispose()

    const installed = join(first.path, "SKILL.md")
    await Bun.write(local, columns + "Candidate")
    let edited = false
    const candidate = await prepareLocalSkill(source, home, async () => {}, {
      lock,
      async move(from, to) {
        if (from === first.path && !edited) {
          edited = true
          await Bun.write(installed, columns + "User edit")
        }
        await rename(from, to)
      },
    })
    try {
      const retry = await candidate.publish(candidate.previous)
      expect(typeof retry).toBe("object")
      if (typeof retry === "string") throw Error("Expected replacement to request fresh consent")
      expect(retry.previous?.digest).not.toBe(first.digest)
      expect(retry.previous?.paths).toContain(installed)
      expect(await Bun.file(installed).text()).toBe(columns + "User edit")
      expect(await candidate.publish(retry.previous)).toBe("installed")
      expect(await Bun.file(installed).text()).toBe(columns + "Candidate")
    } finally {
      await candidate.dispose()
    }

    await Bun.write(local, columns + "Candidate v2")
    let matched = false
    const same = await prepareLocalSkill(source, home, async () => {}, {
      lock,
      async move(from, to) {
        if (from === first.path && !matched) {
          matched = true
          await Bun.write(installed, columns + "Candidate v2")
        }
        await rename(from, to)
      },
    })
    try {
      expect(await same.publish(same.previous)).toBe("already-installed")
      expect(await Bun.file(installed).text()).toBe(columns + "Candidate v2")
    } finally {
      await same.dispose()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("rejects reinstalling directly from the installed skill directory", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "loginom-install-self-"))
  try {
    const home = join(root, "home")
    const installed = join(home, ".agents/skills/columns")
    await Bun.write(join(installed, "SKILL.md"), columns + "In place")
    await Bun.write(join(installed, ".git/HEAD"), "ref: refs/heads/main\n")
    await Bun.write(join(installed, ".git/config"), "[core]\nrepositoryformatversion = 0\n")

    await expect(prepareLocalSkill(installed, home, async () => {}, { lock }))
      .rejects.toThrow("The source folder is already the skill installation directory")
    expect(await Bun.file(join(installed, ".git/HEAD")).text()).toBe("ref: refs/heads/main\n")
    expect(await Bun.file(join(installed, ".git/config")).text()).toBe("[core]\nrepositoryformatversion = 0\n")

    if (process.platform !== "win32") {
      const link = join(root, "columns-link")
      await symlink(installed, link)
      await expect(prepareLocalSkill(link, home, async () => {}, { lock }))
        .rejects.toThrow("The source folder is already the skill installation directory")
      expect(await Bun.file(join(installed, ".git/HEAD")).text()).toBe("ref: refs/heads/main\n")
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
