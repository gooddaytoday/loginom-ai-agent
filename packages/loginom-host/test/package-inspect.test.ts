import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LoginomHost } from "../src/adapter"
import { connectionStore } from "../src/connection/connection-store"
import { credentials } from "../src/connection/credentials"
import { createLoginomHost } from "../src/host"
import { loginomHostPort } from "../src/host-port"
import { decodePackageInspection, type PackageInspection } from "../src/package-inspect"
import { SessionV1 } from "../src/session-v1"
import { stageKnowledgeFixture, waitForKnowledge } from "./fixtures/knowledge"

const path = "/user/example.lgp"
const empty = { nodes: [], serviceNodes: [], links: [], serviceLinks: [] }
const inspection = {
  version: "7.4.2",
  name: "Example",
  path,
  isModified: false,
  truncated: false,
  modules: [{
    id: "module",
    name: "Module",
    label: "Module",
    workflow: {
      ...empty,
      nodes: [{
        guid: "group",
        name: "Group",
        label: "Group",
        description: "",
        engineKind: "IBGModelGenericComponentEngine",
        engineInterfaces: ["IBGModelGenericComponentEngine"],
        isExport: false,
        inputPorts: [],
        outputPorts: [],
        serviceInputPorts: [],
        serviceOutputPorts: [],
        settings: { columns: [{ name: "Name", usageType: 1 }] },
        submodel: empty,
      }],
    },
  }],
  exportsPresent: [],
  stats: {
    moduleCount: 1, nodeCount: 1, submodelCount: 1, linkCount: 0,
    disconnectedNodeGuids: ["group"], genericNamedNodeGuids: [],
  },
} satisfies PackageInspection

test("inspection reply decoding validates nested data and excludes extra fields", () => {
  expect(decodePackageInspection(inspection)).toEqual(inspection)
  expect(() => decodePackageInspection({ ...inspection, isModified: "false" })).toThrow("LOGINOM_REPLY_INVALID")
  expect(() => decodePackageInspection({ ...inspection, modules: [{ ...inspection.modules[0], workflow: {} }] }))
    .toThrow("LOGINOM_REPLY_INVALID")
  expect(() => decodePackageInspection({ ...inspection, packageBytes: "unused" })).toThrow("LOGINOM_REPLY_INVALID")
})

test("inspection uses the headless storage handshake with only the permitted run scopes", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-inspect-"))
  const resources = join(directory, "resources")
  const root = join(directory, "profile")
  const codec = credentials("linux")
  const host = await (async () => {
    await stageKnowledgeFixture(resources)
    await mkdir(join(resources, "bin"))
    await symlink(node, join(resources, "bin/node"))
    await Bun.write(join(resources, "resource-manifest.json"), "{}")
    await Bun.write(join(resources, "runtime/src/managed-entry.mjs"), `
      process.on('message', message => {
        const { id, operation, input } = message;
        if (operation === 'start') {
          if (input.headless !== true || input.packageInspect !== true || input.desktopWindow || input.packageDownload ||
              input.packageFolder !== '/user') return process.send({ id, error: 'LOGINOM_START_INVALID' });
          if (input.packagePath === '/user/missing.lgp') return process.send({ id, error: 'LOGINOM_PACKAGE_NOT_FOUND' });
          const packageInspection = ${JSON.stringify(inspection)};
          process.send({ id, result: { protocol: 1, generation: input.generation, packageInspection } });
        }
        if (operation === 'close') process.send({ id, result: { closed: true } }, () => process.disconnect());
      });
    `)
    const store = connectionStore(join(root, "connection"), codec)
    await store.stage({
      generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "fixture", password: "",
    })
    await store.activate(1)
    return createLoginomHost({ root, resources, codec, environment: {}, headless: false })
  })().catch(async (error: unknown) => {
    await rm(directory, { recursive: true, force: true })
    throw error
  })
  const requests = new EventEmitter()
  const replies = new EventEmitter()
  const port = loginomHostPort({
    postMessage: (value) => replies.emit("message", { data: value }),
    on: requests.on.bind(requests),
    start() {},
  }, host)
  LoginomHost.connect({
    postMessage: (value) => requests.emit("message", { data: value }),
    on: replies.on.bind(replies),
    start() {},
  })
  try {
    // The person may ask for a review right after the application starts.
    const early = await LoginomHost.acquire("early")
    if (!early) throw Error("Host must be connected")
    await early.scope("bind", { taskMessageID: SessionV1.MessageID.make("msg_early"), profile: "package-review" })
    expect(await early.packageInspect(path)).toEqual(inspection)
    await early.release()
    await waitForKnowledge(host)
    const active = { complete: false }
    const request = { generation: 1, path }
    const first = host.inspectStoredPackage(request).finally(() => { active.complete = true })
    const waiting = new AbortController()
    const queued = host.inspectStoredPackage(request, waiting.signal)
    waiting.abort(Error("LOGINOM_PACKAGE_FOLDER_CANCELLED"))
    try {
      await expect(queued).rejects.toThrow("LOGINOM_PACKAGE_FOLDER_CANCELLED")
      expect(active.complete).toBe(false)
    } finally {
      await first
    }
    for (const profile of ["default", "loginom-dashboard", "package-review", "loginom-automation", "workflow-refactor"] as const) {
      const run = await LoginomHost.acquire(profile)
      if (!run) throw Error("Host must be connected")
      try {
        await run.scope("bind", { taskMessageID: SessionV1.MessageID.make("msg_inspection"), profile })
        if (profile === "default" || profile === "loginom-dashboard") {
          await expect(run.packageInspect(path)).rejects.toThrow("LOGINOM_SCOPE_DENIED")
          await expect(run.packageUploadTarget("call", "Отчёт.lgp")).rejects.toThrow("LOGINOM_SCOPE_DENIED")
          continue
        }
        expect(await run.packageInspect(path)).toEqual(inspection)
        expect(await run.packageUploadTarget("call", "Отчёт.lgp")).toMatchObject({
          generation: 1, folder: "/user", destination: expect.stringMatching(/^\/user\/[0-9a-f]{64}-0-Отчёт\.lgp$/),
        })
        expect(run.generation).toBe(1)
        if (profile === "package-review") {
          await expect(run.packageInspect("/../example.lgp")).rejects.toThrow("LOGINOM_PACKAGE_FOLDER_INVALID")
          // Hunt p1a (27.12.2026): a path on the person's computer reached the runtime, which refused to start, and the
          // agent told the person to check the connection or to reinstall the application.
          await expect(run.packageInspect("/files/Отчёт.lgp")).rejects.toThrow("LOGINOM_PACKAGE_PATH_OUTSIDE")
          await expect(run.packageInspect("/user/missing.lgp")).rejects.toThrow("LOGINOM_PACKAGE_NOT_FOUND")
          await expect(run.packageInspect("/user/substituted.lgp")).rejects.toThrow("LOGINOM_REPLY_INVALID")
          await expect(run.packageInspect(path, AbortSignal.abort())).rejects.toThrow("LOGINOM_PACKAGE_FOLDER_CANCELLED")
          const controller = new AbortController()
          requests.once("message", () => controller.abort())
          await expect(run.packageInspect(path, controller.signal)).rejects.toThrow("LOGINOM_PACKAGE_FOLDER_CANCELLED")
          expect(await run.tools()).not.toMatchObject({ tools: expect.arrayContaining([expect.objectContaining({ name: "dock_prepare" })]) })
        }
        if (profile === "workflow-refactor") {
          expect(await run.tools()).toMatchObject({ tools: expect.arrayContaining([expect.objectContaining({ name: "dock_prepare" })]) })
        }
      } finally {
        await run.release()
      }
    }
  } finally {
    LoginomHost.disconnect()
    await port.close()
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
})
