import { expect, test } from "bun:test"
import { Schema } from "effect"
import { Loginom } from "../src/loginom"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { once } from "node:events"
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { watch } from "node:fs"
import { createLoginomHost } from "../src/host"
import { cliCredentials } from "../src/connection/cli-credentials"
import { credentials } from "../src/connection/credentials"
import { connectionService } from "../src/connection/connection-service"
import { connectionStore } from "../src/connection/connection-store"
import { writeHelp } from "../../loginom-runtime/client/test/support/help-fixture.mjs"
import { launchNodeHost } from "../src/node-client"
import { stageHeldKnowledge, waitForKnowledge } from "./fixtures/knowledge"
import { hasConnectionFixture, loginomConnectionFixture, serveLoginomConnection } from "./fixtures/loginom-connection"

async function buildNodeHost(output: string) {
  // Isolate Bun.build: repeated in-process builds in Bun's test runner can fail
  // reading otherwise unchanged dependencies (EISDIR / Unseekable reading).
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "../script/build-node-host.ts"), output], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const error = new Response(child.stderr).text()
  expect({ code: await child.exited, error: await error }).toEqual({ code: 0, error: "" })
  return join(output, "node-host.mjs")
}

const diagnosticKey = "synthetic-knowledge-key"

// "held" keeps the Help catalog pending in a stub entry; the other modes run the
// real entry over <resources>/help, absent or with a changed page.
async function fixture(
  error: string,
  help: "shipped" | "held" | "missing" | "tampered" = "shipped",
  holdStart = false,
  failClose = false,
) {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "connection-validation-"))
  const resources = join(directory, "resources")
  const root = join(directory, "profile")
  const marker = join(directory, "browser-validation")
  await mkdir(join(resources, "bin"), { recursive: true })
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await symlink(node, join(resources, "bin/node"))
  const catalog = await stageHeldKnowledge(join(directory, "held-knowledge.mjs"), join(directory, "catalog-gate"))
  await symlink(
    help === "held"
      ? join(directory, "held-knowledge.mjs")
      : fileURLToPath(new URL("../../loginom-runtime/src/knowledge-entry.mjs", import.meta.url)),
    join(resources, "runtime/src/knowledge-entry.mjs"),
  )
  if (help !== "missing")
    await writeHelp(join(resources, "help"), help === "tampered" ? { tamper: "data/README.md" } : {})
  // Only the browser boundary is controlled. Help uses the real entry over shipped Help files.
  await writeFile(
    join(resources, "runtime/src/managed-entry.mjs"),
    `import {writeFileSync,renameSync,existsSync,mkdirSync} from 'node:fs';
    import {join} from 'node:path';
    const marker = ${JSON.stringify(marker)};
    const stagingMarker = marker + '.' + process.pid + '.tmp';
    let starting;
    function ready() {
      process.send(${JSON.stringify(error)} ? {id:starting.id,error:${JSON.stringify(error)},startupDiagnostics:[{
        error:{message:'Fixture rejected ' + starting.input.connection.password + ' apiKey=' + ${JSON.stringify(diagnosticKey)}}
      }]}
        : {id:starting.id,result:{protocol:1,generation:starting.input.generation,checked:true,ready:true,chat:starting.input.chat}});
    }
    process.on('SIGUSR1', ready);
    process.on('disconnect', () => process.exit(0));
    process.on('message', message => {
      if (message.operation === 'start') {
        starting = message;
        const cache=join(message.input.stateDir,'http-cache');
        const cacheHit=message.input.validationHttpCache===true && existsSync(join(cache,'fixture-hit'));
        if(message.input.validationHttpCache===true){mkdirSync(cache,{recursive:true});writeFileSync(join(cache,'fixture-hit'),'owned fixture cache');}
        writeFileSync(stagingMarker, JSON.stringify({validation:message.input.validation,pid:process.pid,httpCache:message.input.validationHttpCache===true,cacheHit}));
        renameSync(stagingMarker, marker);
        if (!${holdStart}) ready();
      }
      if (message.operation === 'close') process.send({id:message.id,result:{closed:${!failClose}}},()=>process.exit(${failClose ? 1 : 0}));
    });`,
  )
  await writeFile(join(resources, "resource-manifest.json"), JSON.stringify({}))
  const host = await createLoginomHost({ root, resources, codec: credentials("linux"), environment: {} })
  return {
    host,
    catalog,
    root,
    resources,
    marker,
    candidate: {
      revision: 0,
      url: "http://unavailable.example/app/?custom=1",
      username: "user",
      password: { operation: "replace" as const, value: "PRIVATE-NONSECRET-PASSWORD" },
    },
    async close() {
      try {
        await catalog.release()
        await host.close()
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    },
  }
}

test("validation shares only HTTP cache for identical credentials and clears it at shutdown", async () => {
  const f = await fixture("")
  try {
    const run = async (candidate = f.candidate) => {
      await f.host.api.check(candidate)
      return JSON.parse(await readFile(f.marker, "utf8"))
    }
    expect(await run()).toMatchObject({ httpCache: true, cacheHit: false })
    expect(await run()).toMatchObject({ httpCache: true, cacheHit: true })
    const changed = { ...f.candidate, password: { operation: "replace" as const, value: "DIFFERENT-NONSECRET" } }
    expect(await run(changed)).toMatchObject({ httpCache: true, cacheHit: false })
    expect(await run(changed)).toMatchObject({ httpCache: true, cacheHit: true })
    expect(await run({ ...changed, username: "other-user" })).toMatchObject({ httpCache: true, cacheHit: false })
    await f.host.close()
    await expect(access(join(f.root, "validation/http-cache"))).rejects.toMatchObject({ code: "ENOENT" })
  } finally { await f.close() }
})

test("overlapping validation uses a fresh cache without blocking the first check", async () => {
  const f = await fixture("", "held")
  const first = f.host.api.check(f.candidate)
  void first.catch(() => {})
  try {
    await f.catalog.entered()
    await f.host.api.check(f.candidate)
    expect(JSON.parse(await readFile(f.marker, "utf8"))).toMatchObject({ httpCache: false, cacheHit: false })
    await f.catalog.release()
    await first
    expect(JSON.parse(await readFile(f.marker, "utf8"))).toMatchObject({ httpCache: true, cacheHit: false })
    await f.host.api.check(f.candidate)
    expect(JSON.parse(await readFile(f.marker, "utf8"))).toMatchObject({ httpCache: true, cacheHit: true })
  } finally { await f.close() }
})

test.each(["host", "node"])(
  "Host shutdown cancels browser validation while its handshake is pending: %s",
  async (mode) => {
    const f = await fixture("", "shipped", true)
    const owner =
      mode === "host"
        ? f.host
        : await launchNodeHost({
            node: process.env.LOGINOM_AI_AGENT_TEST_NODE!,
            entry: await buildNodeHost(join(f.resources, "host")),
            root: f.root,
            resources: f.resources,
            headless: true,
            environment: {},
          })
    const started = Promise.withResolvers<void>()
    const watcher = watch(join(f.marker, ".."), (_, name) => {
      if (name === "browser-validation") started.resolve()
    })
    const checking = "api" in owner ? owner.api.check(f.candidate) : owner.request("connection.check", { ...f.candidate, networkMode: "online" })
    void checking.catch(() => {})
    let closing: Promise<void> | undefined
    const deadline = { timer: undefined as ReturnType<typeof setTimeout> | undefined }
    try {
      await started.promise
      closing = owner.close()
      await Promise.race([
        closing,
        new Promise((_, reject) => {
          deadline.timer = setTimeout(() => reject(Error("BROWSER_VALIDATION_DID_NOT_CANCEL")), 1500)
        }),
      ])
      await expect(checking).rejects.toThrow("LOGINOM_HOST_CLOSED")
      const browser = JSON.parse(await readFile(f.marker, "utf8"))
      expect(() => process.kill(browser.pid, 0)).toThrow()
      await expect(f.host.api.save({ revision: 0, validationId: "never-issued" })).rejects.toThrow()
    } finally {
      clearTimeout(deadline.timer)
      watcher.close()
      const browser = JSON.parse(await readFile(f.marker, "utf8"))
      try {
        process.kill(browser.pid, "SIGUSR1")
      } catch {}
      await closing
      await checking.catch(() => {})
      await f.close()
    }
  },
  15_000,
)

test.each(["host", "node"])(
  "cancelled browser validation cannot hide failed cleanup: %s",
  async (mode) => {
    const f = await fixture("", "shipped", true, true)
    const owner =
      mode === "host"
        ? f.host
        : await launchNodeHost({
            node: process.env.LOGINOM_AI_AGENT_TEST_NODE!,
            entry: await buildNodeHost(join(f.resources, "host")),
            root: f.root,
            resources: f.resources,
            headless: true,
            environment: {},
          })
    const started = Promise.withResolvers<void>()
    const watcher = watch(join(f.marker, ".."), (_, name) => {
      if (name === "browser-validation") started.resolve()
    })
    const checking = "api" in owner ? owner.api.check(f.candidate) : owner.request("connection.check", { ...f.candidate, networkMode: "online" })
    void checking.catch(() => {})
    try {
      await started.promise
      await expect(owner.close()).rejects.toThrow(
        mode === "host" ? "LOGINOM_RUNTIME_CLEANUP_FAILED" : "LOGINOM_HOST_CLEANUP_FAILED",
      )
      await expect(checking).rejects.toThrow("LOGINOM_HOST_CLOSED")
      const browser = JSON.parse(await readFile(f.marker, "utf8"))
      expect(() => process.kill(browser.pid, 0)).toThrow()
    } finally {
      watcher.close()
      await checking.catch(() => {})
      await owner.close().catch(() => {})
      await f.close().catch(() => {})
    }
  },
  15_000,
)

test.each([
  "LOGINOM_LOGIN_UNAVAILABLE",
  "LOGINOM_LOGIN_REJECTED",
  "LOGINOM_ACCOUNT_MISMATCH",
  "LOGINOM_BROWSER_START_FAILED",
])(
  "valid Help permits saving despite browser failure %s",
  async (failure) => {
    const f = await fixture(failure)
    try {
      const validation = await f.host.api.check(f.candidate)
      expect(structuredClone(validation)).toMatchObject({
        validationId: expect.any(String),
        browser: { state: "failed", failure },
      })
      const browser = JSON.parse(await readFile(f.marker, "utf8"))
      expect(browser.validation).toBe(true)
      await expect(access(`/proc/${browser.pid}`)).rejects.toMatchObject({ code: "ENOENT" })
      await f.host.api.save({ validationId: validation.validationId, revision: 0 })
      await f.host.settled()
      await f.host.catalog(1)
      expect(await f.host.api.status()).toMatchObject({
        generation: 1,
        state: "ready",
        browser: { state: "failed", failure },
      })
      expect((await f.host.api.status()).failure).toBeUndefined()
      expect(await connectionStore(join(f.root, "connection"), credentials("linux")).read()).toMatchObject({
        url: f.candidate.url,
        // Shipped Help needs no key, so none is stored with the connection.
        apiKey: "",
        password: f.candidate.password.value,
      })
      expect(
        await f.host.knowledge(1).request("call", {
          run: "docs",
          id: "help",
          name: "read",
          arguments: { uris: "data/processors/integration/rest-request.md" },
        }),
      ).toMatchObject({ content: [{ type: "text", text: expect.stringContaining("# REST-запрос") }] })
      expect(f.host.hasRuntime(1, "docs")).toBe(false)
      expect(f.host.journal.pending()).toEqual([])
    } finally {
      await f.close()
    }
  },
  15_000,
)

test.each(["", "LOGINOM_LOGIN_REJECTED"])(
  "chat runtime updates browser status after restore (%s)",
  async (failure) => {
    const f = await fixture(failure)
    const validation = await f.host.api.check(f.candidate)
    await f.host.api.save({ revision: 0, validationId: validation.validationId })
    await f.host.settled()
    await f.host.close()
    const restored = await createLoginomHost({
      root: f.root,
      resources: f.resources,
      codec: credentials("linux"),
      environment: {},
    })
    try {
      await restored.settled()
      await restored.catalog(1)
      expect((await restored.api.status()).browser).toEqual({ state: "unknown" })
      if (failure) await expect(restored.runtime(1, "scenario")).rejects.toThrow(failure)
      if (!failure) expect((await restored.runtime(1, "scenario")).ready).toMatchObject({ ready: true })
      expect((await restored.api.status()).browser).toEqual(
        failure ? { state: "failed", failure } : { state: "verified" },
      )
      expect(await restored.api.status()).toMatchObject({ state: "ready", generation: 1 })
    } finally {
      await restored.close()
      await f.close()
    }
  },
  15_000,
)

test("browser validation starts only after the Help catalog is complete", async () => {
  const f = await fixture("", "held")
  const checking = f.host.api.check(f.candidate)
  void checking.catch(() => {})
  try {
    await f.catalog.entered()
    await expect(access(f.marker)).rejects.toMatchObject({ code: "ENOENT" })
    await f.catalog.release()
    expect((await checking).browser).toEqual({ state: "verified" })
    expect(await f.host.api.status()).toMatchObject({ state: "unconfigured", browser: { state: "unknown" } })
  } finally {
    await f.catalog.release()
    await checking.catch(() => {})
    await f.close()
  }
}, 15_000)

test.each(["missing", "tampered"] as const)(
  "unavailable shipped Help cannot start browser validation or produce a save token: %s",
  async (help) => {
    const f = await fixture("LOGINOM_LOGIN_UNAVAILABLE", help)
    try {
      await expect(f.host.api.check(f.candidate)).rejects.toThrow("LOGINOM_KNOWLEDGE_UNAVAILABLE")
      await expect(access(f.marker)).rejects.toMatchObject({ code: "ENOENT" })
      expect(await f.host.api.status()).toMatchObject({ state: "unconfigured", generation: 0 })
      await expect(f.host.api.save({ revision: 0, validationId: "never-issued" })).rejects.toThrow(
        "LOGINOM_VALIDATION_EXPIRED",
      )
      expect(await connectionStore(join(f.root, "connection"), credentials("linux")).read()).toBeUndefined()
    } finally {
      await f.close()
    }
  },
  15_000,
)

test("unexpected runtime failures do not become a successful browser warning or leak secrets", async () => {
  const f = await fixture("REMOTE-PRIVATE-TEXT")
  try {
    await expect(f.host.api.check(f.candidate)).rejects.toThrow("LOGINOM_CONNECTION_CHECK_FAILED")
    expect(await f.host.api.status()).toMatchObject({ state: "unconfigured", browser: { state: "unknown" } })
    await expect(f.host.api.save({ revision: 0, validationId: "never-issued" })).rejects.toThrow(
      "LOGINOM_VALIDATION_EXPIRED",
    )
  } finally {
    await f.close()
  }
}, 15_000)

test("Host shutdown cancels the pending Help validation before any browser check", async () => {
  const f = await fixture("", "held")
  const checking = f.host.api.check(f.candidate)
  void checking.catch(() => {})
  const deadline: { timer?: ReturnType<typeof setTimeout> } = {}
  try {
    await f.catalog.entered()
    await f.host.close()
    await expect(
      Promise.race([
        checking,
        new Promise((_, reject) => {
          deadline.timer = setTimeout(() => reject(Error("VALIDATION_DID_NOT_CANCEL")), 2_000)
        }),
      ]),
    ).rejects.toThrow("LOGINOM_HOST_CLOSED")
    await expect(access(f.marker)).rejects.toMatchObject({ code: "ENOENT" })
  } finally {
    clearTimeout(deadline.timer)
    await f.catalog.release()
    await checking.catch(() => {})
    await f.close()
  }
}, 15_000)

test("rechecking the unchanged active connection updates its browser status without saving", async () => {
  const f = await fixture("LOGINOM_LOGIN_REJECTED")
  const store = connectionStore(join(f.root, "connection"), credentials("linux"))
  try {
    const validation = await f.host.api.check(f.candidate)
    await f.host.api.save({ revision: 0, validationId: validation.validationId })
    await f.host.settled()
    await f.host.catalog(1)
    const original = await store.read()
    await f.host.close()
    const restored = await createLoginomHost({
      root: f.root,
      resources: f.resources,
      codec: credentials("linux"),
      environment: {},
    })
    try {
      await restored.settled()
      await restored.catalog(1)
      expect((await restored.api.status()).browser).toEqual({ state: "unknown" })
      const changed = await restored.api.check({ ...f.candidate, revision: 1, username: "different-user" })
      expect(changed.browser).toEqual({ state: "failed", failure: "LOGINOM_LOGIN_REJECTED" })
      expect((await restored.api.status()).browser).toEqual({ state: "unknown" })
      const checked = await restored.api.check({
        ...f.candidate,
        revision: 1,
        apiKey: { operation: "preserve" },
        password: { operation: "preserve" },
      })
      expect(checked.browser).toEqual({ state: "failed", failure: "LOGINOM_LOGIN_REJECTED" })
      expect(await restored.api.status()).toMatchObject({
        generation: 1,
        state: "ready",
        browser: { state: "failed", failure: "LOGINOM_LOGIN_REJECTED" },
      })
      expect(await store.read()).toEqual(original)
    } finally {
      await restored.close()
    }
  } finally {
    await f.close()
  }
}, 15_000)

test("browser reports from an old generation cannot replace the saved connection's status", async () => {
  const f = await fixture("")
  try {
    const first = await f.host.api.check(f.candidate)
    await f.host.api.save({ revision: 0, validationId: first.validationId })
    await f.host.settled()
    await f.host.catalog(1)
    const second = await f.host.api.check({ ...f.candidate, revision: 1, url: "http://next.example/app/" })
    await f.host.api.save({ revision: 1, validationId: second.validationId })
    await f.host.settled()
    await f.host.catalog(2)
    f.host.browserStatus(1, { state: "failed", failure: "LOGINOM_ACCOUNT_MISMATCH" })
    expect(await f.host.api.status()).toMatchObject({
      generation: 2,
      state: "ready",
      browser: { state: "verified" },
    })
    const view = await f.host.api.status()
    if (view.browser) Object.assign(view.browser, { state: "unknown" })
    expect((await f.host.api.status()).browser).toEqual({ state: "verified" })
  } finally {
    await f.close()
  }
}, 15_000)

test.skipIf(process.platform !== "linux")("the Node Host enforces the saved connection's allowed origins", async () => {
  const f = await fixture("")
  let hits = 0
  using server = Bun.serve({
    hostname: "0.0.0.0",
    port: 0,
    fetch() {
      hits++
      return new Response("Loginom fixture")
    },
  })
  try {
    const root = join(f.root, "service")
    const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources: f.resources }))
    await store.stage({
      url: server.url.href,
      username: "analyst",
      password: "fixture-stored-password",
      apiKey: "",
      generation: 1,
      revision: 1,
    })
    await store.activate(1)
    const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
    if (!node) throw Error("Set the pinned Node binary")
    const host = await launchNodeHost({ node, entry: await buildNodeHost(f.root), root, resources: f.resources, headless: true })
    try {
      await host.request("connection.ready", {})
      expect(await host.request("connection.probe", { allowedOrigins: [] })).toEqual({ reachable: false })
      expect(hits).toBe(0)
      expect(await host.request("connection.probe", { allowedOrigins: [server.url.origin] })).toEqual({ reachable: true })
      expect(hits).toBe(1)
      expect(await host.request("connection.probe", {})).toEqual({ reachable: true })
      expect(hits).toBe(2)
      const candidate = {
        revision: 1, url: server.url.href, username: "analyst", password: { operation: "preserve" },
      }
      await expect(host.request("connection.settings.check", { ...candidate, networkMode: "device", allowedOrigins: [] }))
        .rejects.toThrow("LOGINOM_LOGIN_UNAVAILABLE")
      for (const networkMode of [undefined, "device", "intranet"])
        await expect(host.request("connection.check", { ...candidate, networkMode }))
          .rejects.toThrow("LOGINOM_LOGIN_UNAVAILABLE")
      expect(await Bun.file(f.marker).exists()).toBe(false)
      expect(await host.request("connection.settings.check", { ...candidate, networkMode: "intranet", allowedOrigins: [server.url.origin] }))
        .toHaveProperty("validationId")
      expect(await Bun.file(f.marker).exists()).toBe(true)
    } finally {
      await host.close()
    }
  } finally {
    await f.close()
  }
}, 15_000)

test("settings reject a bad password through Node IPC without creating an active connection", async () => {
  const f = await fixture("LOGINOM_LOGIN_REJECTED")
  try {
    const host = await launchNodeHost({
      node: process.env.LOGINOM_AI_AGENT_TEST_NODE!,
      entry: await buildNodeHost(f.root),
      root: join(f.root, "service"),
      resources: f.resources,
      headless: true,
    })
    try {
      await expect(host.request("connection.settings.check", f.candidate)).rejects.toThrow("LOGINOM_URL_INVALID")
      const candidate = { ...f.candidate, url: "http://loginom.example/", networkMode: "online" }
      await expect(host.request("connection.settings.check", candidate)).rejects.toThrow("LOGINOM_LOGIN_REJECTED")
      expect(await host.request("connection.status", {})).toMatchObject({ revision: 0, generation: 0 })
    } finally {
      await host.close()
    }
  } finally {
    await f.close()
  }
})

test.each(["LOGINOM_KNOWLEDGE_AUTH_FAILED", "LOGINOM_LOGIN_UNAVAILABLE", "LOGINOM_LOGIN_REJECTED"])(
  "settings preserve the active connection and redact diagnostics when validation fails with %s",
  async (error) => {
    const scenario = await fixture(error)
    try {
      const root = join(scenario.root, "service")
      const store = connectionStore(
        join(root, "connection"),
        cliCredentials(process.platform, { root, resources: scenario.resources }),
      )
      const original = {
        generation: 1,
        revision: 1,
        url: "https://active.example/app/",
        username: "analyst",
        apiKey: "",
        password: "fixture-stored-password",
      }
      await store.stage(original)
      await store.activate(original.generation)
      const host = await launchNodeHost({
        node: process.env.LOGINOM_AI_AGENT_TEST_NODE!,
        entry: await buildNodeHost(scenario.root),
        root,
        resources: scenario.resources,
        headless: true,
      })
      try {
        const candidate = { ...scenario.candidate, url: "http://loginom.example/", revision: 1, networkMode: "online" }
        await expect(host.request("connection.settings.check", candidate)).rejects.toThrow(error)
        expect(await host.request("connection.status", {})).toMatchObject({
          revision: 1,
          generation: 1,
          url: original.url,
          username: original.username,
          hasPassword: true,
        })
        expect(await store.read()).toEqual(original)
        expect(await store.pending()).toBeUndefined()
        const log = await readFile(join(root, "validation", "startup-failures.jsonl"), "utf8")
        expect(log).toContain(error)
        expect(log).toContain("Fixture rejected [redacted]")
        expect(log).not.toContain(scenario.candidate.password.value)
        expect(log).not.toContain(diagnosticKey)
      } finally {
        await host.close()
      }
    } finally {
      await scenario.close()
    }
  },
  15_000,
)

test.each([
  ["keep", { operation: "preserve" }, "fixture-stored-password"],
  ["replace", { operation: "replace", value: "fixture-new-password" }, "fixture-new-password"],
  ["passwordless", { operation: "empty" }, ""],
] satisfies [string, typeof Loginom.PasswordEdit.Type, string][])(
  "settings use and persist the selected password operation after restart: %s",
  async (_operation, password, expectedPassword) => {
    const directory = await mkdtemp(join(tmpdir(), "connection-password-"))
    const codec = credentials("linux")
    const store = connectionStore(directory, codec)
    const original = {
      generation: 1,
      revision: 1,
      url: "https://loginom.example/app/",
      username: "analyst",
      apiKey: "",
      password: "fixture-stored-password",
    }
    try {
      await store.stage(original)
      await store.activate(original.generation)
      const service = await connectionService(store, {
        async check(candidate) {
          if (candidate.password !== expectedPassword) throw new Error("LOGINOM_LOGIN_REJECTED")
          return { state: "verified" }
        },
        async prepare() {
          return { async close() {} }
        },
      })
      try {
        await service.settled()
        const { revision, url, username } = original
        const { validationId } = await service.api.check({ revision, url, username, password }, true)
        expect(await store.read()).toEqual(original)
        await service.api.save({ revision, validationId }, true)
        await service.settled()
        expect(await service.api.status()).toMatchObject({ generation: 2, hasPassword: expectedPassword !== "" })
      } finally {
        await service.close()
      }
      const reopened = connectionStore(directory, codec)
      expect(await reopened.read()).toEqual({
        ...original,
        generation: 2,
        revision: 2,
        urlSource: "explicit",
        password: expectedPassword,
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  },
)

test("settings save waits for the current turn, including first setup, and survives a Host restart", async () => {
  const f = await fixture("")
  const root = join(f.root, "service")
  const completed = Promise.withResolvers<Parameters<Loginom.ConnectionApplicationListener>>()
  const options = {
    node: process.env.LOGINOM_AI_AGENT_TEST_NODE!,
    entry: await buildNodeHost(f.root),
    root,
    resources: f.resources,
    headless: true,
    onConnectionApplication: (...event: Parameters<Loginom.ConnectionApplicationListener>) => completed.resolve(event),
  }
  const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources: f.resources }))
  const readCheck = (reply: unknown) => Schema.decodeUnknownSync(Loginom.Validation)(reply)
  const readStatus = (reply: unknown) => Schema.decodeUnknownSync(Loginom.View)(reply)
  try {
    const host = await launchNodeHost(options)
    try {
      const candidate = { ...f.candidate, url: "http://loginom.example/", networkMode: "online" }
      const legacy = readCheck(await host.request("connection.check", candidate))
      await expect(host.request("connection.settings.save", { revision: 0, validationId: legacy.validationId }))
        .rejects.toThrow("LOGINOM_VALIDATION_EXPIRED")

      await host.request("connection.settings.turn", { id: "existing-turn", session: "first", active: true })
      const checked = readCheck(await host.request("connection.settings.check", candidate))
      expect(await host.request("connection.status", {})).toMatchObject({ revision: 0, generation: 0 })
      expect(await host.request("connection.settings.save", { revision: 0, validationId: checked.validationId }))
        .toMatchObject({ revision: 1, generation: 0, state: "pending", application: { state: "pending", tasks: 1 } })
      expect(await store.read()).toBeUndefined()

      await host.request("connection.settings.turn", { id: "new-turn", session: "next", active: true })
      await host.request("connection.settings.turn", { id: "existing-turn", session: "first", active: false })
      expect(await completed.promise).toEqual(["applied", { revision: 1, generation: 1 }])
      expect(readStatus(await host.request("connection.ready", {}))).toMatchObject({
        generation: 1,
        state: "ready",
        application: { state: "applied" },
      })
      expect(await store.read())
        .toMatchObject({ username: "user", url: candidate.url, generation: 1 })
      const wrongServer = { revision: 1, url: "http://other.example", networkMode: "online", username: "user", password: { operation: "preserve" } }
      await expect(host.request("connection.settings.check", wrongServer)).rejects.toThrow("LOGINOM_PASSWORD_REQUIRED")
    } finally {
      await host.close()
    }
    const restored = await launchNodeHost(options)
    try {
      const status = readStatus(await restored.request("connection.status", {}))
      expect(status).toMatchObject({ generation: 1, username: "user", hasPassword: true })
      expect(status).not.toHaveProperty("password")
      expect(status).not.toHaveProperty("apiKey")
    } finally {
      await restored.close()
    }
  } finally {
    await f.close()
  }
}, 30_000)


test("settings Save acknowledges persistence before the Node Host reports a catalog failure", async () => {
  const f = await fixture("")
  const root = join(f.root, "service")
  const gate = join(f.root, "allow-activation")
  const completed = Promise.withResolvers<Parameters<Loginom.ConnectionApplicationListener>>()
  try {
    const host = await launchNodeHost({
      node: process.env.LOGINOM_AI_AGENT_TEST_NODE!,
      entry: await buildNodeHost(f.root),
      root,
      resources: f.resources,
      headless: true,
      onConnectionApplication: (...event) => completed.resolve(event),
    })
    try {
      const candidate = { ...f.candidate, url: "http://loginom.example/", networkMode: "online" }
      const { validationId } = Schema.decodeUnknownSync(Loginom.Validation)(
        await host.request("connection.settings.check", candidate),
      )
      // Hold the knowledge startup for the new generation after validation completed.
      const entry = join(f.resources, "runtime/src/knowledge-entry.mjs")
      await rm(entry)
      await writeFile(entry, `
        import { existsSync } from 'node:fs';
        process.on('message', message => {
          if (message.operation === 'start') {
            const timer = setInterval(() => {
              if (!existsSync(${JSON.stringify(gate)})) return;
              clearInterval(timer);
              process.send({id:message.id,result:{protocol:1,generation:message.input.generation,started:true}});
            }, 10);
          }
          if (message.operation === 'list') process.send({id:message.id,error:'LOGINOM_KNOWLEDGE_UNAVAILABLE'});
          if (message.operation === 'interrupt') process.send({id:message.id,result:{interrupted:true}});
          if (message.operation === 'close') process.send({id:message.id,result:{closed:true}},()=>process.disconnect());
        });
      `)
      expect(await host.request("connection.settings.save", { revision: 0, validationId }, 2000))
        .toMatchObject({ revision: 1, generation: 0, state: "starting" })
      const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources: f.resources }))
      expect(await store.pending()).toMatchObject({ revision: 1, url: candidate.url, username: candidate.username })
      await writeFile(gate, "")
      expect(await completed.promise).toEqual(["failed", { revision: 1, generation: 1 }])
      const status = Schema.decodeUnknownSync(Loginom.View)(await host.request("connection.status", {}))
      expect(status).toMatchObject({ generation: 1, state: "recoverable-error", failure: "LOGINOM_RUNTIME_START_FAILED" })
      expect(status.application).toBeUndefined()
    } finally {
      await writeFile(gate, "")
      await host.close()
    }
  } finally {
    await f.close()
  }
}, 30_000)

test("aborting a settings check stops its browser without closing the node Host", async () => {
  const f = await fixture("", "shipped", true)
  try {
    const host = await launchNodeHost({
      node: process.env.LOGINOM_AI_AGENT_TEST_NODE!,
      entry: await buildNodeHost(f.root),
      root: join(f.root, "service"),
      resources: f.resources,
      headless: true,
    })
    const started = Promise.withResolvers<void>()
    const watcher = watch(join(f.marker, ".."), (_, name) => {
      if (name === "browser-validation") started.resolve()
    })
    const controller = new AbortController()
    const candidate = { ...f.candidate, url: "http://loginom.example/", networkMode: "online" }
    const checking = host.request("connection.settings.check", candidate, 30_000, controller.signal)
    try {
      await Promise.race([
        started.promise,
        checking.then(() => { throw Error("Expected a pending browser check") }),
      ])
      const { pid } = JSON.parse(await readFile(f.marker, "utf8"))
      controller.abort()
      await expect(checking).rejects.toMatchObject({ name: "AbortError" })
      const deadline = Date.now() + 5000
      while (runtimeAlive(pid) && Date.now() < deadline) await Bun.sleep(25)
      expect(runtimeAlive(pid)).toBe(false)
      expect(await host.request("connection.status", {})).toMatchObject({ revision: 0, generation: 0 })
    } finally {
      controller.abort()
      watcher.close()
      await host.close()
      await checking.catch(() => undefined)
    }
  } finally {
    await f.close()
  }
}, 15_000)

test.skipIf(!hasConnectionFixture)("settings cancellation drains a 23-second login, logs out and permits a clean Host close", async () => {
  const submitted = Promise.withResolvers<void>()
  const f = await loginomConnectionFixture({
    async beforeLoginReply(username) {
      if (username !== "first-user") return
      submitted.resolve()
      await Bun.sleep(23_000)
    },
  })
  try {
    const host = await launchNodeHost({
      node: f.node, entry: await buildNodeHost(f.directory), root: f.root, resources: f.resources, headless: true,
    })
    const candidate = {
      revision: 0, url: f.url, username: "first-user",
      password: { operation: "replace", value: "fixture-password" },
    }
    const controller = new AbortController()
    const checking = host.request("connection.settings.check", candidate, 60_000, controller.signal)
    try {
      await Promise.race([submitted.promise, checking.then(() => { throw Error("Expected the pending login request") })])
      controller.abort()
      await expect(checking).rejects.toMatchObject({ name: "AbortError" })
      expect(f.logins.some((login) => login.username === "first-user")).toBe(false)
      await expect(host.request("connection.settings.check", { ...candidate, username: "second-user" }))
        .resolves.toMatchObject({ browser: { state: "verified" } })
    } finally {
      controller.abort()
      await host.close()
      await checking.catch(() => undefined)
    }
    const first = f.logins.find((login) => login.username === "first-user")
    if (!first) throw Error("The cancelled login never authenticated")
    expect(f.requests).toContainEqual({ method: "POST", path: "/logout", cookie: first.cookie })
    expect(await host.exited).toEqual({ code: 0, signal: null })
  } finally {
    await f.close()
  }
}, 75_000)

const hasRestrictedConnectionFixture = hasConnectionFixture && process.env.LOGINOM_AI_AGENT_TEST_DESTINATION_TMPFS === "1"

test.skipIf(!hasRestrictedConnectionFixture)("the Host's admitted origins reach Chromium and block a redirect", async () => {
  const f = await loginomConnectionFixture()
  const destination = await serveLoginomConnection({ hostname: "192.0.2.2" })
  let redirects = 0
  using initial = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      redirects++
      return Response.redirect(destination.url)
    },
  })
  try {
    const host = await launchNodeHost({
      node: f.node, entry: await buildNodeHost(f.directory), root: f.root, resources: f.resources, headless: true,
    })
    try {
      const candidate = {
        revision: 0, url: new URL("/app/", initial.url).href, username: "first-user",
        password: { operation: "replace", value: "fixture-password" },
      }
      await expect(host.request("connection.settings.check", {
        ...candidate, networkMode: "device", allowedOrigins: [],
      })).rejects.toThrow("LOGINOM_LOGIN_UNAVAILABLE")
      expect(redirects).toBeGreaterThan(0)
      expect(destination.requests).toEqual([])

      await expect(host.request("connection.settings.check", {
        ...candidate, networkMode: "online",
      })).rejects.toThrow("LOGINOM_LOGIN_UNAVAILABLE")
      expect(destination.requests).toContainEqual(expect.objectContaining({ method: "GET", path: "/app/" }))
    } finally {
      await host.close()
    }
  } finally {
    await destination.close()
    await f.close()
  }
}, 60_000)

test.skipIf(!hasRestrictedConnectionFixture)("revoking an admitted origin stops validation without logging out over it", async () => {
  const submitted = Promise.withResolvers<void>()
  const releaseLogin = Promise.withResolvers<void>()
  const disconnected = Promise.withResolvers<void>()
  const f = await loginomConnectionFixture({
    hostname: "192.0.2.2",
    async beforeLoginReply(username, response) {
      if (username !== "second-user") return
      response.once("close", disconnected.resolve)
      submitted.resolve()
      await releaseLogin.promise
    },
  })
  const policyFile = join(f.directory, "policy.json")
  const origin = new URL(f.url).origin
  let fields = JSON.stringify({ network: "intranet", allowedDestinations: [origin] })
  const network = NetworkMode.live(f.directory, async () => MachinePolicy.parse(fields, policyFile))
  try {
    const host = await launchNodeHost({
      node: f.node, entry: await buildNodeHost(f.directory), root: f.root, resources: f.resources, headless: true,
    })
    try {
      const snapshot = await network.snapshot()
      const check = (username: string) => host.request("connection.settings.check", {
        revision: 0, url: f.url, username, networkMode: snapshot.mode, allowedOrigins: [origin],
        password: { operation: "replace", value: "fixture-password" },
      }, 30_000, snapshot.outbound)
      await expect(check("first-user")).resolves.toMatchObject({ browser: { state: "verified" } })
      expect(f.requests.some(({ method, path }) => method === "POST" && path === "/logout")).toBe(true)

      const before = f.requests.length
      const checking = check("second-user")
      void checking.catch(() => undefined)
      await Promise.race([submitted.promise, checking.then(() => { throw Error("Expected an in-flight sign-in") })])
      fields = JSON.stringify({ network: "device" })
      await network.snapshot()
      await expect(checking).rejects.toThrow("LOGINOM_NETWORK_REVOKED")
      await Promise.race([disconnected.promise, Bun.sleep(2000)])
      releaseLogin.resolve()
      await host.close()
      expect(f.requests.slice(before).filter(({ method }) => method === "POST").map(({ path }) => path)).toEqual(["/login"])
    } finally {
      releaseLogin.resolve()
      await host.close()
    }
  } finally {
    await f.close()
  }
}, 60_000)

function runtimeAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test.skipIf(!hasConnectionFixture)(
  "CON-02: settings Check signs in and out without contacting the unavailable file service",
  async () => {
    const f = await loginomConnectionFixture()
    try {
      const host = await launchNodeHost({
        node: f.node,
        entry: await buildNodeHost(f.directory),
        root: f.root,
        resources: f.resources,
        headless: true,
      })
      try {
        const before = await host.request("connection.status", {})
        const denied = await fetch(new URL("/files/first-user", f.url))
        expect(denied.status).toBe(503)
        const start = f.requests.length
        const checked = await host.request("connection.settings.check", {
          revision: 0,
          url: f.url,
          username: "first-user",
          password: { operation: "replace", value: "fixture-password" },
        })
        expect(checked).toMatchObject({ validationId: expect.any(String), browser: { state: "verified" } })
        expect(await host.request("connection.status", {})).toEqual(before)
        expect(f.logins.map((login) => login.username)).toEqual(["first-user"])
        expect(f.requests.slice(start).map(({ method, path }) => [method, path])).toEqual([
          ["GET", "/app/"],
          ["POST", "/login"],
          ["GET", "/live"],
          ["POST", "/logout"],
        ])
        const journal = await readFile(join(f.root, "validation/startup-phases.jsonl"), "utf8")
        const phases = journal.trimEnd().split("\n").map(line => JSON.parse(line))
        expect(phases.filter(row => row.phase === "login.navigation" || row.phase === "login.logout"))
          .toEqual([expect.objectContaining({ phase: "login.logout", status: "ready" })])
      } finally {
        await host.close()
      }
    } finally {
      await f.close()
    }
  },
  60_000,
)

test.skipIf(!hasConnectionFixture)(
  "CON-05: saving a different user closes the old browser and isolates cookie, storage and file root",
  async () => {
    const f = await loginomConnectionFixture()
    try {
      const host = await createLoginomHost({
        root: f.root,
        resources: f.resources,
        codec: credentials("linux"),
        headless: true,
      })
      try {
        const chat = "same-chat"
        const check = (revision: number, username: string) =>
          host.api.check(
            {
              revision,
              url: f.url,
              username,
              password: { operation: "replace", value: "fixture-password" },
            },
            true,
          )
        const first = await check(0, "first-user")
        await host.api.save({ revision: 0, validationId: first.validationId }, true)
        await waitForKnowledge(host)
        expect(await host.api.status()).toMatchObject({ generation: 1, username: "first-user", folder: "/first-user" })
        const oldRuntime = await host.runtime(1, chat)
        const oldSession = f.logins.at(-1)
        if (!oldSession) throw Error("The first browser did not authenticate")
        const oldStream = f.sessions.get(oldSession.cookie)
        expect(oldSession.username).toBe("first-user")
        if (!oldStream) throw Error("The first authenticated browser session did not start")

        const second = await check(1, "second-user")
        expect(oldStream.destroyed).toBe(false)
        const closed = once(oldStream, "close", { signal: AbortSignal.timeout(15_000) })
        const activation = (async () => {
          await host.api.save({ revision: 1, validationId: second.validationId }, true)
          await waitForKnowledge(host)
        })()
        const [exit] = await Promise.all([oldRuntime.exited, closed, activation])
        expect(exit).toEqual({ code: 0, signal: null })
        expect(await host.api.status()).toMatchObject({
          generation: 2,
          username: "second-user",
          folder: "/second-user",
        })
        const afterSave = f.requests.length
        const newRuntime = await host.runtime(2, chat)
        expect(f.logins.map((login) => login.username)).toEqual([
          "first-user",
          "first-user",
          "second-user",
          "second-user",
        ])
        const newSession = f.logins.at(-1)
        if (!newSession) throw Error("The second browser did not authenticate")
        expect(newSession.cookie).not.toBe(oldSession.cookie)
        expect(newSession).toMatchObject({ previousLocalOwner: "", previousSessionOwner: "" })
        expect(f.requests.slice(afterSave)).toEqual([
          { method: "GET", path: "/app/", cookie: "" },
          { method: "POST", path: "/login", cookie: "" },
          { method: "GET", path: "/live", cookie: newSession.cookie },
        ])

        const files = await host.inputs(2, chat, "fixture-message", [
          { name: "sample.csv", data: Buffer.from("id\n1\n").toString("base64") },
        ])
        expect(await newRuntime.request("admit", { userMessage: "fixture-message", files })).toEqual([
          expect.objectContaining({
            upload: expect.objectContaining({
              directory: "/second-user",
              destination: expect.stringMatching(/^\/second-user\/[^/]+-sample\.csv$/),
            }),
          }),
        ])
      } finally {
        await host.close()
      }
    } finally {
      await f.close()
    }
  },
  60_000,
)
