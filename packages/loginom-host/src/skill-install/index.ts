import { randomUUID, createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm } from "node:fs/promises"
import { basename, isAbsolute, join, relative, sep, win32 } from "node:path"
import { isAdditionalSkillFile, readSkillHeader } from "../../../loginom-runtime/client/lib/bundled-skill-manifest.mjs"
import { validateSkillFolder } from "../bundled-skills"

const containsPath = (parent: string, child: string) => {
  const rel = relative(parent, child)
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))
}

const overlapsPath = (a: string, b: string) => {
  const left = process.platform === "win32" ? a.toLowerCase() : a
  const right = process.platform === "win32" ? b.toLowerCase() : b
  return containsPath(left, right) || containsPath(right, left)
}

const lookup = (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })

async function directory(path: string, create = false) {
  if (create) {
    await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error
    })
  }
  const info = await lookup(path)
  if (info && !info.isDirectory()) throw Error("Unsafe skill installation directory: " + path)
  return info
}

async function tree(root: string, signal?: AbortSignal, omitGit = false) {
  const entries = new Map<string, { absolute: string; canonical: string; link?: string; kind: "file" | "directory" | "link" }>()
  await visit(root)
  return entries

  async function visit(parent: string) {
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      signal?.throwIfAborted()
      if (omitGit && entry.name.toLowerCase() === ".git") continue
      const absolute = join(parent, entry.name)
      const name = relative(root, absolute).split(sep).join("/")
      if (!entry.isFile() && !entry.isDirectory() && !entry.isSymbolicLink())
        throw Error("Unsupported skill resource: " + name)
      if (entry.isDirectory()) {
        entries.set(name, { absolute, canonical: absolute, kind: "directory" })
        await visit(absolute)
        continue
      }
      const link = entry.isSymbolicLink() ? await readlink(absolute) : undefined
      const canonical = link === undefined ? absolute : await realpath(absolute)
      const target = relative(root, canonical)
      if (link !== undefined && (
        win32.isAbsolute(link) || isAbsolute(target) || target === ".." || target.startsWith(".." + sep) ||
        (omitGit && target.split(sep).some((part) => part.toLowerCase() === ".git"))
      )) throw Error("Link leaves the portable skill folder: " + name)
      entries.set(name, { absolute, canonical, link, kind: link === undefined ? "file" : "link" })
    }
  }
}

class InstalledPathsChanged extends Error {}

const readPaths = (root: string, entries: Awaited<ReturnType<typeof tree>>) =>
  [...new Set([root, ...[...entries.values()].flatMap((item) => [item.absolute, item.canonical])])]

async function revision(root: string, signal?: AbortSignal, checked?: Awaited<ReturnType<typeof tree>>) {
  const hash = createHash("sha256")
  const entries = checked ?? await tree(root, signal)
  for (const name of [...entries.keys()].sort()) {
    const resource = entries.get(name)!
    const mode = resource.kind === "file" ? (await lstat(resource.absolute)).mode & 0o111 : 0
    const bytes = createHash("sha256")
    if (resource.kind === "file") {
      for await (const chunk of createReadStream(resource.absolute, { signal })) bytes.update(chunk)
    }
    hash.update(JSON.stringify([name, resource.kind, mode, resource.link, bytes.digest("hex")]))
  }
  return { digest: hash.digest("hex"), paths: [root, ...[...entries.values()].map((entry) => entry.absolute)] }
}

export async function prepareLocalSkill(
  source: string,
  home: string,
  authorizeRead: (paths: string[]) => Promise<void>,
  options: {
    lock: <T>(name: string, control: string, run: () => Promise<T>) => Promise<T>
    signal?: AbortSignal
    move?: typeof rename
    authorizeInstalled?: (path: string, resources: string[]) => Promise<void>
    authorizeRecovery?: (path: string, resources: string[]) => Promise<void>
  },
) {
  const signal = options.signal
  const move = options.move ?? rename
  const root = await realpath(source)
  if (!(await lookup(join(root, "SKILL.md")))) throw Error("The source folder needs a root SKILL.md.")
  const entries = await tree(root, signal, true)
  const files = new Map([...entries.values()].map((entry) => [entry.absolute, entry.canonical]))
  await authorizeRead([...new Set([...files].flat())])
  signal?.throwIfAborted()

  const agents = join(await realpath(home), ".agents")
  await directory(agents, true)
  const skills = join(agents, "skills")
  const control = join(agents, ".loginom-skill-install")
  const controlInfo = await directory(control, true)
  const skillsInfo = await directory(skills)
  if (skillsInfo && skillsInfo.dev !== controlInfo?.dev)
    throw Error("Skill staging and installation must be on the same filesystem.")
  const stage = await mkdtemp(join(control, "draft-"))
  const draft = join(stage, basename(source))
  const dispose = () => rm(stage, { recursive: true, force: true })
  try {
    await cp(root, draft, {
      recursive: true,
      verbatimSymlinks: true,
      filter: async (path) => {
        signal?.throwIfAborted()
        if (path === root) return true
        if (basename(path).toLowerCase() === ".git") return false
        const canonical = files.get(path)
        if (!canonical || await realpath(path) !== canonical) throw Error("The source changed while creating the skill snapshot.")
        return true
      },
    })
    const validated = await validateSkillFolder(draft, { external: true })
    if (!validated.data || validated.errors.length) throw Error(validated.errors.map((item) => item.message).join("\n"))
    const name = validated.data.name
    const path = join(skills, name)
    if ((await directory(skills)) && (await directory(path))) {
      const destination = await realpath(path)
      if (overlapsPath(root, destination))
        throw Error("The source folder is already the skill installation directory: " + path)
    }
    const prepared = await revision(draft, signal)
    const key = name.normalize().toLowerCase()
    const recovery = join(control, "previous-" + createHash("sha256").update(key).digest("hex"))
    const replacement = join(recovery, "replacement")
    const next = join(replacement, "next")
    const predecessor = join(replacement, "previous")
    const retired = join(replacement, "retired")
    const locked = async <T>(run: () => Promise<T>) => {
      if (await realpath(control) !== control) throw Error("The installation directory changed.")
      return options.lock(key, control, run)
    }
    const admitted = new Set<string>()
    const restorable = new Set<string>()
    const installedPaths = (root: string, entries: Awaited<ReturnType<typeof tree>>) =>
      readPaths(root, entries).map((resource) => join(path, relative(root, resource)))
    const changed = () => new InstalledPathsChanged("The installed skill changed while checking read access. Retry the installation.")
    const readExisting = <T>(read: () => Promise<T>) =>
      read().catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") throw changed()
        throw error
      })
    const readInstalled = (root: string) => readExisting(async () => {
      if (!admitted.has(path)) throw changed()
      const entries = await tree(root, signal)
      if (installedPaths(root, entries).some((resource) => !admitted.has(resource))) throw changed()
      const skill = entries.get("SKILL.md")
      const nested = [...entries].flatMap(([path, item]) =>
        item.kind !== "directory" && isAdditionalSkillFile(path) ? [path] : [],
      )
      const metadata = skill && (await lstat(skill.canonical)).isFile()
        ? await readSkillHeader(await readFile(skill.canonical, { encoding: "utf8", signal }))
        : undefined
      if (metadata?.name !== name || nested.length)
        throw Error((root === path ? "The destination" : "The previous skill copy") +
          " is not a standalone copy of " + name + (nested.length ? ": " + nested.join(", ") : "."))
      return entries
    })
    const current = () => readExisting(async () => {
      if (!(await directory(skills))) return
      const other = (await readdir(skills)).find((entry) =>
        entry !== name && entry.normalize().toLowerCase() === name.normalize().toLowerCase(),
      )
      if (other) throw Error("Ambiguous skill installation path: " + other)
      if (!(await directory(path))) return
      return revision(path, signal, await readInstalled(path))
    })
    const findBackup = () => readExisting(async () => {
      if (!(await directory(recovery))) return
      const legacy = (await readdir(recovery)).filter((entry) => entry !== "replacement")
      const initialized = await directory(replacement)
      const pending = Boolean(initialized && await directory(next))
      const previous = initialized && await directory(predecessor) ? predecessor : undefined
      if (legacy.length > 1 || (legacy.length && (pending || previous || !/^[a-f0-9]{64}$/.test(legacy[0]))))
        throw Error("Ambiguous skill replacement recovery; the saved versions were kept.")
      if (legacy.length) {
        const path = join(recovery, legacy[0])
        if (await directory(path)) return { path, pending: false, legacyDigest: legacy[0] }
      }
      return { path: previous, pending }
    })
    const authorize = async (required: string[]) => {
      const remaining = required.filter((resource) => !admitted.has(resource))
      if (!remaining.length) return
      await options.authorizeInstalled?.(path, remaining)
      remaining.forEach((resource) => admitted.add(resource))
    }
    const authorizeCurrent = async () => {
      if (!(await directory(agents)) || !(await directory(control))) throw Error("The installation directory changed.")
      const existing = (await directory(skills)) && (await directory(path)) ? path : undefined
      const saved = await findBackup()
      if (!existing && !saved?.path) return
      await authorize([path])
      for (const root of [existing, saved?.path]) {
        if (!root) continue
        const entries = await readExisting(() => tree(root, signal))
        const paths = installedPaths(root, entries)
        await authorize(paths)
        if (!existing && saved?.pending && paths.some((resource) => !restorable.has(resource))) {
          await options.authorizeRecovery?.(path, paths)
          paths.forEach((resource) => restorable.add(resource))
        }
      }
    }
    const withCurrentAccess = async <T>(run: () => Promise<T>) => {
      const attempt = async () => {
        await authorizeCurrent()
        return locked(run)
      }
      try {
        return await attempt()
      } catch (error) {
        if (!(error instanceof InstalledPathsChanged)) throw error
      }
      return attempt()
    }
    const cleanRetired = async () => {
      try {
        if ((await directory(recovery)) && (await directory(replacement)) && (await directory(retired)))
          await rm(retired, { recursive: true })
      } catch {
        console.warn("Could not remove a retired skill replacement backup")
      }
    }
    const retire = async (backup: string) => {
      try {
        await directory(replacement, true)
        await move(backup, retired)
      } catch {
        console.warn("Could not retire a completed skill replacement backup")
        return
      }
      await cleanRetired()
    }
    const recover = async () => {
      if (!(await directory(agents)) || !(await directory(control))) throw Error("The installation directory changed.")
      const existing = await current()
      const saved = await findBackup()
      await cleanRetired()
      if (!saved) return existing
      if (!saved.path) {
        if (saved.pending) await rm(next, { recursive: true })
        return existing
      }
      if ((saved.pending && existing) || (saved.legacyDigest && existing?.digest !== saved.legacyDigest))
        throw Error("Ambiguous skill replacement recovery; the saved versions were kept.")
      const entries = await readInstalled(saved.path)
      if (saved.pending) {
        if (installedPaths(saved.path, entries).some((resource) => !restorable.has(resource)))
          throw new InstalledPathsChanged("The previous skill copy changed while checking write access. Retry the installation.")
        signal?.throwIfAborted()
        await directory(skills, true)
        await move(saved.path, path)
        await rm(next, { recursive: true })
        return current()
      }
      await retire(saved.path)
      return existing
    }
    const previous = await withCurrentAccess(recover)
    return {
      id: randomUUID(),
      source,
      path,
      paths: prepared.paths.map((entry) => join(path, relative(draft, entry))),
      name,
      description: validated.data.description,
      warnings: [
        ...validated.warnings.map((item) => item.message),
        ...(typeof validated.data.compatibility === "string"
          ? ["Declared environment requirements: " + validated.data.compatibility]
          : []),
        ...(typeof validated.data["allowed-tools"] === "string"
          ? ["Declared tools (permissions unchanged): " + validated.data["allowed-tools"]]
          : []),
      ],
      digest: prepared.digest,
      previous,
      dispose,
      publish(approved: typeof previous) {
        return withCurrentAccess(async () => {
          signal?.throwIfAborted()
          const existing = await recover()
          if (existing?.digest === prepared.digest) return "already-installed" as const
          // A check for an identical copy also comes here. Any changed destination needs fresh consent.
          if (existing?.digest !== approved?.digest) return { previous: existing }
          if ((await revision(draft, signal)).digest !== prepared.digest) throw Error("The prepared skill changed. Prepare it again.")
          signal?.throwIfAborted()
          await directory(skills, true)
          if (!existing) {
            await move(draft, path)
            return "installed" as const
          }
          if ((await findBackup())?.path) throw Error("The completed skill replacement backup could not be retired. Retry the installation.")
          await directory(recovery, true)
          await directory(replacement, true)
          await move(draft, next)
          await move(path, predecessor)
          try {
            const entries = await readInstalled(predecessor)
            const saved = await revision(predecessor, signal, entries)
            if (saved.digest !== approved?.digest) {
              await move(predecessor, path)
              await move(next, draft)
              if (saved.digest === prepared.digest) return "already-installed" as const
              return {
                previous: {
                  digest: saved.digest,
                  paths: saved.paths.map((entry) => join(path, relative(predecessor, entry))),
                },
              }
            }
            signal?.throwIfAborted()
            // Publishing consumes the pending tree in the same rename.
            await move(next, path)
          } catch (error) {
            if (!(await lookup(path))) {
              await move(predecessor, path)
              await move(next, draft)
            }
            throw error
          }
          await retire(predecessor)
          return "installed" as const
        })
      },
    }
  } catch (error) {
    await dispose()
    throw error
  }
}
