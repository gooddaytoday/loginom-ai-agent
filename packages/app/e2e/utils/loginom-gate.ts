import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import { PublicSessionMessage } from "@opencode/protocol/groups/message"
import { expect, type Page, type TestInfo } from "@playwright/test"
import { Schema } from "effect"
import type { GateScenario } from "../../../server/test/fixture/loginom-gate-scenarios"
import { seed, sessionHref } from "./app"
import { APP_READY_TIMEOUT, expectSessionTitle } from "./waits"

const server = fileURLToPath(new URL("../../../server/test/fixture/loginom-gate-server.ts", import.meta.url))

// The standalone runtime client and the Host pin the same YAML dependency.
const runtimeDependencies = fileURLToPath(new URL("../../../loginom-host/node_modules", import.meta.url))

const readReady = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      origin: Schema.String,
      session: Schema.String,
      directory: Schema.String,
      title: Schema.String,
      modelName: Schema.String,
    }),
  ),
)

const readStatus = Schema.decodeUnknownSync(
  Schema.Struct({
    waitingWrite: Schema.Boolean,
    continuationChecks: Schema.Number,
    continuations: Schema.Number,
    saveBrowserCalls: Schema.Array(Schema.String),
    outageModelRequests: Schema.Int,
    calls: Schema.Array(Schema.String),
    check: Schema.optionalKey(Schema.Struct({
      local: Schema.String, remote: Schema.String, clean: Schema.String,
      storageCalls: Schema.Array(Schema.String), modelRequests: Schema.Int, hostAcquisitions: Schema.Int,
      copyExists: Schema.Boolean,
      comparisonExport: Schema.Boolean,
      memoWritten: Schema.Boolean,
    })),
    improve: Schema.optional(Schema.Struct({
    calls: Schema.Array(Schema.String), original: Schema.String, copy: Schema.String,
  })),
  graph: Schema.optional(Schema.Struct({ links: Schema.Array(Schema.String), resultRows: Schema.Number, importLabel: Schema.String })),
  }),
)

const readMessages = Schema.decodeUnknownSync(Schema.Struct({ data: Schema.Array(PublicSessionMessage) }))

const promptAdmission = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }))

export async function withLoginomGate(
  input: { page: Page; baseURL: string; scenario: GateScenario; info: TestInfo; denyOwnSkills?: boolean; denyCopy?: boolean; denyExports?: boolean; dashboard?: boolean },
  run: (gate: Awaited<ReturnType<typeof openGate>>) => Promise<void>,
) {
  const { page, baseURL, scenario, info } = input
  const root = await mkdtemp(path.join(tmpdir(), "loginom-gate-"))

  try {
    const directories = {
      HOME: path.join(root, "home"),
      USERPROFILE: path.join(root, "home"),
      XDG_CONFIG_HOME: path.join(root, "config"),
      XDG_DATA_HOME: path.join(root, "data"),
      XDG_CACHE_HOME: path.join(root, "cache"),
      XDG_STATE_HOME: path.join(root, "state"),
      XDG_RUNTIME_DIR: path.join(root, "run"),
      TMPDIR: path.join(root, "tmp"),
      APPDATA: path.join(root, "appdata"),
      LOCALAPPDATA: path.join(root, "localappdata"),
    }

    await Promise.all(Object.values(directories).map((dir) => mkdir(dir, { recursive: true })))

    const appOrigin = new URL(baseURL).origin

    const args = [server, scenario, root, appOrigin, "test/gate"]

    if (input.denyOwnSkills) args.push("deny-own-skills")

    if (input.denyCopy) args.push("deny-copy")

    if (input.denyExports) args.push("deny-exports")

    if (input.dashboard) args.push("dashboard")

    const child = spawn("bun", args, {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        NODE_PATH: runtimeDependencies,
        TEMP: directories.TMPDIR,
        TMP: directories.TMPDIR,
        ...directories,
      },
    })

    const closed = once(child, "close")
    // Handle spawn errors even if they arrive before the startup reader is ready.
    void closed.catch(() => {})

    const logs: string[] = []
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => logs.push(chunk))
    const lines = createInterface({ input: child.stdout })
    const ready = Promise.withResolvers<ReturnType<typeof readReady>>()
    lines.on("line", (line) => {
      if (!line.startsWith("GATE_READY ")) {
        logs.push(line + "\n")

        return
      }

      try {
        ready.resolve(readReady(line.slice("GATE_READY ".length)))
      } catch (error) {
        ready.reject(error)
      }
    })

    let timer: ReturnType<typeof setTimeout> | undefined

    try {
      const service = await Promise.race([
        ready.promise,
        closed.then(([code]) => {
          throw new Error(`Gate service exited during startup (${code})`)
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Gate service did not start within 30 seconds")), 30_000)
        }),
      ])

      clearTimeout(timer)
      await run(await openGate(page, service, appOrigin, scenario))
    } catch (error) {
      await info.attach("gate-service.log", { body: logs.join(""), contentType: "text/plain" })

      throw error
    } finally {
      clearTimeout(timer)
      lines.close()
      child.stdout.resume()
      child.kill()
      await closed.catch(() => {})
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function openGate(page: Page, ready: ReturnType<typeof readReady>, appOrigin: string, scenario: GateScenario) {
  const local = [appOrigin, ready.origin].map((origin) => RegExp.escape(origin)).join("|")
  await page.route(new RegExp(`^(?!(?:${local})/)https?://`), (route) => route.abort("blockedbyclient"))
  await seed(page, {
    locale: scenario === "7" || scenario === "7b" || scenario === "e9" || scenario === "8" || scenario === "check" ? "ru" : "en",
    servers: [ready.origin],
    storage: scenario === "check" ? { "opencode.e2e.loginom-composer": "1" } : undefined,
    tabs: [{ session: ready.session, server: ready.origin }],
    settings: {
      general: { followUpBehavior: "queue" },
      notifications: { turnFinished: scenario === "8", errors: scenario === "8" },
    },
  })
  const href = sessionHref(ready.session, ready.origin)

  await page.goto(scenario === "check" ? new URL(href, ready.origin).href : href)
  await expectSessionTitle(page, ready.title)
  const composer = page.locator('[data-component="composer"]')
  const editor = composer.locator('[data-component="composer-editor"]')
  await expect(editor).toBeEditable({ timeout: APP_READY_TIMEOUT })
  const model = composer.locator('[data-action="composer-model"]')
  const submit = page.locator('[data-action="composer-submit"]:visible')
  await expect(model).toContainText(ready.modelName)

  return {
    directory: ready.directory,
    editor,
    model,
    submit,
    async sessions(query = "") {
      const response = await page.request.get(`${ready.origin}/api/session${query}`)
      await expect(response).toBeOK()

      return Schema.decodeUnknownSync(Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) }))(
        await response.json(),
      ).data
    },
    async messages() {
      const response = await page.request.get(`${ready.origin}/api/session/${ready.session}/message?limit=200`)
      await expect(response).toBeOK()

      return readMessages(await response.json()).data
    },
    async status() {
      const response = await page.request.get(ready.origin + "/__gate")
      await expect(response).toBeOK()

      return readStatus(await response.json())
    },
    async controlCheck(action: "hold" | "change-package" | "change-connection" | "reuse-copy" | "compare-exports") {
      await expect(await page.request.post(ready.origin + "/__gate/check/" + action)).toBeOK()
    },
    async waitForConversation(sessionID: string) {
      await expect(await page.request.post(ready.origin + "/api/experimental/session/" + sessionID + "/wait")).toBeOK()
    },
    async checkConversation(sessionID: string, path: string) {
      const session = await page.request.get(new URL("/api/session/" + sessionID, ready.origin).href)
      await expect(session).toBeOK()

      const { directory } = Schema.decodeUnknownSync(Schema.Struct({
        data: Schema.Struct({ location: Schema.Struct({ directory: Schema.String }) }),
      }))(await session.json()).data.location

      const url = new URL("/api/rpc/loginom.runner/startCheck", ready.origin)
      url.searchParams.set("location[directory]", directory)

      const response = await page.request.post(url.href, {
        data: { input: { sessionID, source: { kind: "loginom", path, generation: 1 }, goal: "structure", locale: "ru" } },
      })

      await expect(response).toBeOK()

      return Schema.decodeUnknownSync(Schema.Struct({ output: Schema.Struct({ granted: Schema.Boolean }) }))(
        await response.json(),
      ).output.granted
    },
    async waitForHostStep() {
      await expect(await page.request.get(ready.origin + "/__gate/step", { timeout: 0 })).toBeOK()
    },
    async releaseHostStep() {
      await expect(await page.request.post(ready.origin + "/__gate/release")).toBeOK()
    },
    async restart() {
      await expect(await page.request.post(ready.origin + "/__gate/restart")).toBeOK()
      await page.reload()
      await expectSessionTitle(page, ready.title)
    },
    async submitTurn() {
      const [admitted] = await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url())

          return url.origin === ready.origin && /^\/api\/session\/[^/]+\/prompt$/.test(url.pathname)
        }),
        submit.click(),
      ])

      expect(admitted.status()).toBe(200)
      const wait = new URL(admitted.url())
      wait.pathname = wait.pathname.replace("/api/session/", "/api/experimental/session/").replace(/\/prompt$/, "/wait")
      await expect(await page.request.post(wait.href, { timeout: 0 })).toBeOK()

      return promptAdmission(admitted.request().postDataJSON()).id
    },
    async rpc(method: string, input: { operationId: string } | { promptID: string }) {
      const url = new URL("/api/rpc/" + method, ready.origin)
      url.searchParams.set("location[directory]", ready.directory)
      const response = await page.request.post(url.href, { data: { input: { sessionID: ready.session, ...input } } })
      await expect(response).toBeOK()
      const result: unknown = await response.json()

      return result
    },
  }
}

export async function gateScreenshot(page: Page, info: TestInfo, name: string) {
  const filename = `${name}-${page.viewportSize()?.width}.png`
  const target = info.outputPath(filename)
  await page.screenshot({ path: target, animations: "disabled" })
  await info.attach(filename, { path: target, contentType: "image/png" })
}
