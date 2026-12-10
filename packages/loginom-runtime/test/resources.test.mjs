import { test } from "node:test"
import assert from "node:assert/strict"
import {
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises"
import { constants } from "node:fs"
import { createHash } from "node:crypto"
import { spawn } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { verifyResources } from "../src/resources.mjs"
const verifier = new URL("../src/resources.mjs", import.meta.url).href
const node = process.platform === "win32" ? "bin/node.exe" : "bin/node"

test("resource verification reuses current inventory hashes and reads missing or changed files", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-inventory-"))
  try {
    const files = []
    for (const [path, content] of [
      ["node", "Node fixture"],
      ["browser", "browser fixture"],
    ]) {
      await writeFile(join(root, path), content)
      files.push({ path, sha256: createHash("sha256").update(content).digest("hex") })
    }
    const [node, browser] = files
    const manifestPath = join(root, "resource-manifest.json")
    const manifestBytes = Buffer.from(
      JSON.stringify({
        protocol: 1,
        nodeVersion: process.versions.node,
        node: node.path,
        browser: browser.path,
        files,
      }),
    )
    await writeFile(manifestPath, manifestBytes)
    const manifestHash = createHash("sha256").update(manifestBytes).digest("hex")
    const inventory = new Map([
      [
        "resource-manifest.json",
        { sha256: manifestHash, stats: await stat(manifestPath, { bigint: true }), direct: true, manifestBytes },
      ],
      [
        browser.path,
        { sha256: browser.sha256, stats: await stat(join(root, browser.path), { bigint: true }), direct: true },
      ],
    ])
    const options = { nodePath: join(root, node.path), inventory, manifestHash }
    assert.deepEqual((await verifyResources(root, options)).verification, {
      mode: "partial",
      hashedFiles: 1,
      cachedFiles: 1,
    })
    await writeFile(manifestPath, `${manifestBytes} `)
    await assert.rejects(verifyResources(root, options), /LOGINOM_RESOURCE_HASH_MISMATCH/)
    await writeFile(manifestPath, manifestBytes)
    await writeFile(join(root, "replacement"), "changed fixture")
    await rename(join(root, "replacement"), join(root, browser.path))
    await assert.rejects(verifyResources(root, options), /LOGINOM_RESOURCE_HASH_MISMATCH/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("profile resource cache rechecks changed metadata and invalidates across versions and installations", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-cache-"))
  const root = join(directory, "resources"),
    cachePath = join(directory, "profile", "resources.json")
  try {
    await mkdir(root)
    await copyFile(process.execPath, join(root, "node"), constants.COPYFILE_FICLONE)
    await writeFile(join(root, "browser"), "original")
    const manifest = {
      protocol: 1,
      nodeVersion: process.versions.node,
      node: "node",
      browser: "browser",
      files: await Promise.all(
        ["node", "browser"].map(async (path) => ({
          path,
          sha256: createHash("sha256")
            .update(await readFile(join(root, path)))
            .digest("hex"),
        })),
      ),
    }
    await writeFile(join(root, "resource-manifest.json"), JSON.stringify(manifest))
    const options = { nodePath: join(root, "node"), cachePath, cacheVersion: "v1" }
    assert.deepEqual((await verifyResources(root, options)).verification, {
      mode: "full",
      hashedFiles: 2,
      cachedFiles: 0,
    })
    assert.deepEqual((await verifyResources(root, options)).verification, {
      mode: "metadata",
      hashedFiles: 0,
      cachedFiles: 2,
    })
    // Install/update must hash every byte even when a previous install left a valid cache.
    assert.deepEqual((await verifyResources(root, { ...options, forceHash: true, requireCache: true })).verification, {
      mode: "full",
      hashedFiles: 2,
      cachedFiles: 0,
    })
    assert.equal((await verifyResources(root, options)).verification.mode, "metadata")
    const blocked = join(directory, "blocked")
    await writeFile(blocked, "not a directory")
    await assert.rejects(
      verifyResources(root, { ...options, forceHash: true, requireCache: true, cachePath: join(blocked, "cache.json") }),
      /LOGINOM_RESOURCE_CACHE_WRITE_FAILED/,
    )
    // Startup retains its best-effort cache semantics.
    assert.equal((await verifyResources(root, { ...options, cachePath: join(blocked, "cache.json") })).verification.mode, "full")
    const cache = JSON.parse(await readFile(cachePath, "utf8"))
    assert.ok(cache.files.browser.ino && cache.files.browser.size && cache.files.browser.mtime)
    await writeFile(join(root, "browser"), "original")
    assert.deepEqual((await verifyResources(root, options)).verification, {
      mode: "partial",
      hashedFiles: 1,
      cachedFiles: 1,
    })
    assert.equal((await verifyResources(root, { ...options, cacheVersion: "v2" })).verification.hashedFiles, 2)
    assert.equal((await verifyResources(root, { ...options, cacheVersion: "v2" })).verification.hashedFiles, 0)
    // Reinstall with identical manifest bytes still invalidates the installation binding.
    await writeFile(join(root, "new-manifest"), JSON.stringify(manifest))
    await rename(join(root, "new-manifest"), join(root, "resource-manifest.json"))
    assert.equal((await verifyResources(root, { ...options, cacheVersion: "v2" })).verification.hashedFiles, 2)
    // Replacing a same-sized file and restoring its mtime must not reuse its old file ID.
    const previous = await stat(join(root, "browser"))
    await writeFile(join(root, "replacement"), "tampered")
    await utimes(join(root, "replacement"), previous.atime, previous.mtime)
    await rename(join(root, "replacement"), join(root, "browser"))
    await assert.rejects(verifyResources(root, { ...options, cacheVersion: "v2" }), /LOGINOM_RESOURCE_HASH_MISMATCH/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("a full pass checks empty, small and streamed files before publishing a profile cache", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-cache-full-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const root = join(directory, "resources")
  const cachePath = join(directory, "profile", "resources.json")
  await mkdir(root)
  const payloads = new Map([
    ["node", Buffer.from("Node fixture")],
    ["browser", Buffer.from("browser fixture")],
    ["empty", Buffer.alloc(0)],
    ["small", Buffer.alloc(64 * 1024, 1)],
    ["large", Buffer.alloc(256 * 1024 + 1, 2)],
  ])
  const files = []
  for (const [path, content] of payloads) {
    await writeFile(join(root, path), content)
    files.push({ path, sha256: createHash("sha256").update(content).digest("hex") })
  }
  await writeFile(
    join(root, "resource-manifest.json"),
    JSON.stringify({ protocol: 1, nodeVersion: process.versions.node, node: "node", browser: "browser", files }),
  )
  const options = { nodePath: join(root, "node"), cachePath, requireCache: true }
  for (const path of ["small", "large"]) {
    const original = payloads.get(path)
    await writeFile(join(root, path), Buffer.alloc(original.length, 3))
    await assert.rejects(verifyResources(root, options), { message: "LOGINOM_RESOURCE_HASH_MISMATCH" })
    await assert.rejects(stat(cachePath), { code: "ENOENT" })
    await writeFile(join(root, path), original)
  }
  assert.deepEqual((await verifyResources(root, options)).verification, {
    mode: "full",
    hashedFiles: files.length,
    cachedFiles: 0,
  })
  assert.deepEqual((await verifyResources(root, options)).verification, {
    mode: "metadata",
    hashedFiles: 0,
    cachedFiles: files.length,
  })
})

test("a cached file whose only changed metadata is its file ID is hashed again", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-cache-ino-"))
  const root = join(directory, "resources"),
    cachePath = join(directory, "profile", "resources.json")
  try {
    await mkdir(root)
    await copyFile(process.execPath, join(root, "node"), constants.COPYFILE_FICLONE)
    await writeFile(join(root, "browser"), "original")
    const files = await Promise.all(
      ["node", "browser"].map(async (path) => ({
        path,
        sha256: createHash("sha256")
          .update(await readFile(join(root, path)))
          .digest("hex"),
      })),
    )
    await writeFile(
      join(root, "resource-manifest.json"),
      JSON.stringify({ protocol: 1, nodeVersion: process.versions.node, node: "node", browser: "browser", files }),
    )
    const options = { nodePath: join(root, "node"), cachePath, cacheVersion: "v1" }
    await verifyResources(root, options)
    const cache = JSON.parse(await readFile(cachePath, "utf8"))
    // Every other field still matches the file on disk; only the file ID differs.
    cache.files.browser.ino = String(BigInt(cache.files.browser.ino) + 1n)
    await writeFile(cachePath, JSON.stringify(cache))
    assert.deepEqual((await verifyResources(root, options)).verification, {
      mode: "partial",
      hashedFiles: 1,
      cachedFiles: 1,
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("a later runtime start rechecks prewarmed resources and rejects a file changed in place", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-cache-session-"))
  const root = join(directory, "resources"),
    cachePath = join(directory, "profile", "resources.json")
  try {
    await mkdir(root)
    await copyFile(process.execPath, join(root, "node"), constants.COPYFILE_FICLONE)
    await writeFile(join(root, "browser"), "original")
    const files = await Promise.all(
      ["node", "browser"].map(async (path) => ({
        path,
        sha256: createHash("sha256")
          .update(await readFile(join(root, path)))
          .digest("hex"),
      })),
    )
    await writeFile(
      join(root, "resource-manifest.json"),
      JSON.stringify({ protocol: 1, nodeVersion: process.versions.node, node: "node", browser: "browser", files }),
    )
    const options = { nodePath: join(root, "node"), cachePath, cacheVersion: "v1" }
    // Host prewarm, then a runtime start with the Host's manifest proof.
    const { manifestHash } = await verifyResources(root, options)
    assert.deepEqual((await verifyResources(root, { ...options, manifestHash })).verification, {
      mode: "metadata",
      hashedFiles: 0,
      cachedFiles: 2,
    })
    await writeFile(join(root, "browser"), "tampered")
    await assert.rejects(verifyResources(root, { ...options, manifestHash }), /LOGINOM_RESOURCE_HASH_MISMATCH/)
    await assert.rejects(
      verifyResources(root, { nodePath: join(root, "node"), manifestHash }),
      /LOGINOM_RESOURCE_HASH_MISMATCH/,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

for (const variant of [
  "valid",
  "tampered",
  "traversal",
  "symlink",
  "duplicate",
  "missing-browser",
  "wrong-node-version",
]) {
  test(`bundled resource validation: ${variant}`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "Loginom ресурсы "))
    const running = { child: undefined, closed: Promise.resolve() }
    try {
      await mkdir(join(root, "bin"))
      await copyFile(process.execPath, join(root, node), constants.COPYFILE_FICLONE)
      await writeFile(join(root, "browser"), "test browser payload")
      const files = await Promise.all(
        [node, "browser"].map(async (path) => ({
          path,
          sha256: createHash("sha256")
            .update(await readFile(join(root, path)))
            .digest("hex"),
        })),
      )
      const manifest = { protocol: 1, nodeVersion: process.versions.node, node, browser: "browser", files }
      if (variant === "tampered") await writeFile(join(root, "browser"), "corrupted")
      if (variant === "traversal") files.push({ path: "../escape", sha256: "0".repeat(64) })
      if (variant === "symlink") {
        await rm(join(root, "browser"))
        await symlink(process.execPath, join(root, "browser"))
      }
      if (variant === "duplicate") files.push(files[1])
      if (variant === "missing-browser") files.pop()
      if (variant === "wrong-node-version") manifest.nodeVersion = "0.0.0"
      await writeFile(join(root, "resource-manifest.json"), JSON.stringify(manifest))
      const program = `import {verifyResources} from ${JSON.stringify(verifier)}; await verifyResources(process.argv[1]); console.log('VERIFIED');`
      const child = spawn(join(root, node), ["--input-type=module", "-e", program, root], {
        stdio: ["ignore", "pipe", "pipe"],
        signal: t.signal,
        env: { PATH: "", ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}) },
      })
      running.child = child
      const stdout = [],
        stderr = []
      child.stdout.setEncoding("utf8").on("data", (chunk) => stdout.push(chunk))
      child.stderr.setEncoding("utf8").on("data", (chunk) => stderr.push(chunk))
      const exited = new Promise((resolve) => {
        child.once("error", (error) => resolve({ error }))
        child.once("exit", (code, signal) => resolve({ code, signal }))
      })
      running.closed = new Promise((resolve) => child.once("close", resolve))
      const status = await exited
      await running.closed
      assert.ifError(status.error)
      assert.equal(status.signal, null)
      assert.equal(status.code, variant === "valid" ? 0 : 1)
      const outcome = (variant === "valid" ? stdout : stderr).join("").trim()
      if (variant === "valid") assert.equal(outcome, "VERIFIED")
      if (variant !== "valid") assert.match(outcome, /LOGINOM_RESOURCE(S_INVALID|_HASH_MISMATCH)/)
      if (variant === "traversal") assert.match(outcome, /LOGINOM_RESOURCES_INVALID/)
    } finally {
      // Never unlink an executable while its child or stdio is still alive,
      // including cancellation/error paths. Do not let cleanup hide a live child.
      if (running.child && running.child.exitCode === null && running.child.signalCode === null) running.child.kill()
      await running.closed
      // Only after close: bounded fallback for the observed Windows EBUSY.
      await rm(root, {
        recursive: true,
        force: true,
        ...(process.platform === "win32" ? { maxRetries: 5, retryDelay: 100 } : {}),
      })
    }
  })
}

test("host verification uses its pinned Node identity and binds the session proof to the manifest", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-resource-session-"))
  try {
    await copyFile(process.execPath, join(root, "node"), constants.COPYFILE_FICLONE)
    await writeFile(join(root, "browser"), "original")
    const files = await Promise.all(
      ["node", "browser"].map(async (path) => ({
        path,
        sha256: createHash("sha256")
          .update(await readFile(join(root, path)))
          .digest("hex"),
      })),
    )
    const manifest = { protocol: 1, nodeVersion: process.versions.node, node: "node", browser: "browser", files }
    await writeFile(join(root, "resource-manifest.json"), JSON.stringify(manifest))
    const identity = { nodePath: join(root, "node"), nodeVersion: process.versions.node }
    const verified = await verifyResources(root, identity)
    assert.match(verified.manifestHash, /^[a-f0-9]{64}$/)
    assert.equal(
      (await verifyResources(root, { ...identity, manifestHash: verified.manifestHash })).browserPath,
      join(await realpath(root), "browser"),
    )
    await assert.rejects(verifyResources(root, { ...identity, nodeVersion: "0.0.0" }), /LOGINOM_RESOURCES_INVALID/)
    await writeFile(join(root, "browser"), "tampered")
    await assert.rejects(verifyResources(root, identity), /LOGINOM_RESOURCE_HASH_MISMATCH/)
    await writeFile(join(root, "resource-manifest.json"), JSON.stringify({ ...manifest, browser: "node" }))
    await assert.rejects(
      verifyResources(root, { ...identity, manifestHash: verified.manifestHash }),
      /LOGINOM_RESOURCE_HASH_MISMATCH/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
