import { expect, test } from "bun:test"
import { createHash, randomUUID } from "node:crypto"
import { watch } from "node:fs"
import { access, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { EventEmitter, once } from "node:events"
import { SessionID } from "@opencode/schema/session-id"
import { createLoginomHost } from "../src/host"
import { connectionStore } from "../src/connection/connection-store"
import { credentials } from "../src/connection/credentials"
import type { WindowList } from "../src/windows"
import { stageKnowledgeFixture, waitForKnowledge } from "./fixtures/knowledge"
import { packageCopyJournal, replacementFingerprint } from "../../loginom-runtime/src/package-copy-source.mjs"

test("work state of an unconfigured chat is local and never creates a runtime", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-work-local-"))
  const root = join(directory, "profile")
  const host = await createLoginomHost({
    root,
    resources: join(directory, "absent"),
    codec: credentials("linux"),
    environment: {},
  })
  try {
    await host.settled()
    expect(await host.workState(0, "chat")).toEqual({ activeWork: false, unsettledWork: false, dispatching: false })
    expect(await host.updateWorkState()).toEqual({ activeWork: false, unsettledWork: false, dispatching: false })
    expect(await readdir(root)).not.toContain("runtime")
    expect(await readdir(root)).not.toContain("inputs")
    expect(host.journal.pending()).toEqual([])
  } finally {
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
})

const storedReviewBytes = Buffer.from("saved review fixture")

async function fixture(desktopWindow = false, coldReviewDelay = 0) {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-work-state-"))
  const resources = join(directory, "resources")
  const root = join(directory, "profile")
  const launches = join(directory, "launches.jsonl")
  const dirtyViewer = join(directory, "dirty-viewer")
  const viewerEvents = join(directory, "viewer-events")
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await mkdir(join(resources, "bin"))
  await symlink(node, join(resources, "bin/node"))
  await stageKnowledgeFixture(resources)
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  // Control the external browser/bridge boundary, keeping real Host supervision and private IPC.
  await Bun.write(
    join(resources, "runtime/src/managed-entry.mjs"),
    `
    import { appendFileSync, existsSync, readFileSync, watch } from 'node:fs';
    let work = { activeWork: false, unsettledWork: false, dispatching: false };
    let chat;
    let emptyWindow = false;
    let viewing;
    let quit = { allowed: true, acknowledge: true, locked: false };
    process.on('disconnect', () => process.exit(0));
    process.on('message', message => {
      const send = result => process.send({ id: message.id, result });
      if (message.operation === 'start' && message.input.validation)
        return send({ protocol: 1, generation: message.input.generation, checked: true });
      if (message.operation === 'start' && message.input.packagePath)
        return setTimeout(() => send({ protocol: 1, generation: message.input.generation, chat: message.input.chat,
          packageBytes: ${JSON.stringify(storedReviewBytes.toString("base64"))} }), ${coldReviewDelay});
      if (message.operation === 'start') {
        chat = message.input.chat;
        viewing = message.input.packageView;
        if (viewing === '/user/changing.lgp')
          return process.send({ id: message.id, error: 'LOGINOM_PACKAGE_VIEW_FILE_CHANGED' });
        if (viewing === '/user/missing.lgp')
          return process.send({ id: message.id, error: 'LOGINOM_PACKAGE_VIEW_FILE_NOT_FOUND' });
        appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ chat, bounds: message.input.windowBounds }) + '\\n');
        const windowOpenedAt = readFileSync(${JSON.stringify(launches)}, 'utf8').trim().split('\\n').length;
        const ready = () => send({ protocol: 1, generation: message.input.generation, chat: message.input.chat, ready: true, windowOpenedAt });
        if (message.input.windowBounds) setTimeout(ready, 600);
        else ready();
      }
      if (message.operation === 'showWindow') {
        appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ shown: chat }) + '\\n');
        send('focused');
      }
      if (message.operation === 'placeWindow') {
        appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ placed: chat, bounds: message.input }) + '\\n');
        send('placed');
      }
      if (message.operation === 'work') send(work);
      if (message.operation === 'packageState')
        send(quit.inventoryUnreadable ? null : { open: true, path: '/user/package.lgp', modified: true, modifiedDetectedAt: 101, lastSave: null });
      if (message.operation === 'preparePackageQuit') {
        quit.locked = true;
        send(quit.allowed);
      }
      if (message.operation === 'releasePackageQuit' && quit.acknowledge) {
        quit.locked = false;
        send(true);
      }
      if (message.operation === 'fixture.quit') {
        Object.assign(quit, message.input);
        send(quit.locked);
      }
      if (message.operation === 'packageAction')
        send({ status: message.input?.close && (
          message.input.decision === 'clean' && message.input.path === null && emptyWindow ||
          message.input.decision === 'discard' && message.input.path === '/user/package.lgp'
            && message.input.targetId === 'open-package'
        ) ? 'closed' : 'blocked' });
      if (message.operation === 'fixture.state') { work = message.input; send(true); }
      if (message.operation === 'fixture.exit') {
        process.send({ id: message.id, result: true }, () => process.disconnect());
      }
      if (message.operation === 'closePackageView') {
        if (!viewing)
          return process.send({ id: message.id, error: 'LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED' });
        if (existsSync(${JSON.stringify(dirtyViewer)}) && readFileSync(${JSON.stringify(dirtyViewer)}, 'utf8') === 'hold') {
          const watcher = watch(${JSON.stringify(dirtyViewer)}, () => {
            if (readFileSync(${JSON.stringify(dirtyViewer)}, 'utf8') !== 'cancel') return;
            watcher.close();
            send('viewer-open');
          });
          appendFileSync(${JSON.stringify(viewerEvents)}, 'prompt\\n');
          return;
        }
        if (existsSync(${JSON.stringify(dirtyViewer)})) return send('viewer-open');
        appendFileSync(${JSON.stringify(viewerEvents)}, 'logout\\n');
        return send('closed');
      }
      if (message.operation === 'readPackageViewReview')
        return send(viewing === '/user/Original.lgp' && message.input === '/user/Copy.lgp'
          ? ${JSON.stringify(storedReviewBytes.toString("base64"))} : null);
      if (message.operation === 'close') {
        if (viewing) appendFileSync(${JSON.stringify(viewerEvents)}, 'exit\\n');
        process.send({ id: message.id, result: { closed: true } }, () => process.disconnect());
      }
      if (message.operation === 'start' && message.input.observeWindow)
        process.send({ windowSnapshot: { openedAt: 123, state: 'open',
          package: { name: 'Sales', path: '/user/Sales.lgp' } } });
      if (message.operation === 'fixture.window') {
        emptyWindow = message.input?.package === null;
        process.send({ windowSnapshot: message.input });
        send(true);
      }
    });
  `,
  )
  const store = connectionStore(join(root, "connection"), credentials("linux"))
  await store.stage({
    generation: 1,
    revision: 1,
    url: "http://example.test",
    username: "user",
    apiKey: "fixture",
    password: "",
  })
  await store.activate(1)
  const host = await createLoginomHost({ root, resources, codec: credentials("linux"), environment: {}, desktopWindow })
  await host.settled()
  await waitForKnowledge(host)
  return {
    host,
    root,
    launches,
    dirtyViewer,
    viewerEvents,
    async close() {
      await host.close()
      await rm(directory, { recursive: true, force: true })
    },
  }
}

async function writeDraftReview(root: string, sessionID: SessionID) {
  const connection = { url: "http://example.test", username: "user" }
  const chat = createHash("sha256").update(sessionID).digest("hex")
  const file = packageCopyJournal(join(root, "runtime"), connection, chat)
  const copyPath = "/user/Copy.lgp"
  const originalPath = "/user/Original.lgp"
  const baseline = "a".repeat(64)
  const reviewID = "b".repeat(64)
  const copyHash = createHash("sha256").update(storedReviewBytes).digest("hex")
  const revision = replacementFingerprint({ originalPath, copyPath, originalHash: baseline, copyHash, reviewID })
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({
    versions: {}, backups: {}, copy: { path: copyPath, original: originalPath, baseline, reviewID, review: revision },
  }))
  return { originalPath, input: { sessionID, copyPath, revision, generation: 1 } }
}

test("review readback accepts a cold package reader that becomes ready after 31 seconds", async () => {
  const f = await fixture(false, 31_000)
  try {
    const { input } = await writeDraftReview(f.root, SessionID.make("ses_cold_review"))
    expect(await f.host.packageCopyStatus(input)).toEqual({ kind: "draft" })
  } finally {
    await f.close()
  }
}, 65_000)

test("the open original keeps the draft review readable while Desktop waits for the close check", async () => {
  const f = await fixture()
  let quitting: ReturnType<typeof f.host.preparePackageQuit> | undefined
  try {
    const { originalPath, input } = await writeDraftReview(f.root, SessionID.make("ses_quit_review"))
    await Bun.write(f.dirtyViewer, "hold")
    await Bun.write(f.viewerEvents, "")
    expect(await f.host.packageCopyStatus(input)).toEqual({ kind: "draft" })
    expect(await f.host.openPackageView(1, originalPath)).toBe("opened")

    const watcher = watch(f.viewerEvents)
    try {
      const prompted = once(watcher, "change", { signal: AbortSignal.timeout(5_000) })
      quitting = f.host.preparePackageQuit("review-with-original-open")
      await prompted
    } finally {
      watcher.close()
    }
    expect(await readFile(f.viewerEvents, "utf8")).toBe("prompt\n")
    expect(await Promise.all([f.host.packageCopyStatus(input), f.host.packageCopyStatus(input)]))
      .toEqual([{ kind: "draft" }, { kind: "draft" }])
  } finally {
    if (quitting) {
      await Bun.write(f.dirtyViewer, "cancel")
      expect(await quitting).toBe("viewer-open")
    }
    await rm(f.dirtyViewer, { force: true })
    await f.close()
  }
}, 20_000)

test("a viewer without review bytes falls back to the saved file during ordinary work", async () => {
  const f = await fixture()
  try {
    const { input } = await writeDraftReview(f.root, SessionID.make("ses_viewer_review_fallback"))
    expect(await f.host.openPackageView(1, input.copyPath)).toBe("opened")
    expect(await f.host.packageCopyStatus(input)).toEqual({ kind: "draft" })
  } finally {
    await f.close()
  }
}, 20_000)

test("reopening the same saved package focuses the existing viewer", async () => {
  const f = await fixture()
  try {
    expect(await f.host.openPackageView(1, "/user/package.lgp")).toBe("opened")
    const launch = JSON.parse((await readFile(f.launches, "utf8")).trim())

    expect(await f.host.openPackageView(1, "/user/package.lgp")).toBe("opened")
    expect((await readFile(f.launches, "utf8")).trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      launch, { shown: launch.chat },
    ])
  } finally {
    await f.close()
  }
}, 20_000)

test.each([
  ["/user/changing.lgp", "file-changed"],
  ["/user/missing.lgp", "file-not-found"],
] as const)("the viewer reports why %s could not open and cleans up the refused start", async (path, status) => {
  const f = await fixture()
  try {
    expect(await f.host.openPackageView(1, path)).toBe(status)
    expect(await readFile(f.viewerEvents, "utf8")).toBe("exit\n")
    expect(await f.host.openPackageView(1, "/user/package.lgp")).toBe("opened")
  } finally {
    await f.close()
  }
}, 20_000)

test("a writable viewer asks for manual close before replacement or Desktop quit", async () => {
  const f = await fixture()
  const path = "/user/package.lgp"
  const switchConnection = async () => {
    const { revision } = await f.host.api.status()
    const checked = await f.host.api.check({
      revision,
      url: "http://127.0.0.1:1/app/",
      username: "another-user",
      password: { operation: "empty" },
    })
    await f.host.api.save({ revision, validationId: checked.validationId })
    await f.host.settled()
  }
  try {
    await Bun.write(f.dirtyViewer, "unsaved")
    expect(await f.host.openPackageView(1, path)).toBe("opened")
    expect(await f.host.preparePackageQuit("dirty-preview")).toBe("viewer-open")
    await expect(f.host.close()).rejects.toThrow("LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED")
    await switchConnection()
    expect(await f.host.api.status()).toMatchObject({ generation: 1, username: "user" })
    await expect(access(f.viewerEvents)).rejects.toMatchObject({ code: "ENOENT" })
    expect(await f.host.openPackageView(1, path)).toBe("opened")

    await rm(f.dirtyViewer)
    await switchConnection()
    const connection = await f.host.api.status()
    expect(connection.username).toBe("another-user")
    expect(connection.generation).toBeGreaterThan(1)
    expect(await readFile(f.viewerEvents, "utf8")).toBe("logout\nexit\n")

    await Bun.write(f.dirtyViewer, "discard")
    expect(await f.host.openPackageView(connection.generation, path)).toBe("opened")
    expect(await f.host.closeOwnedPackageView(connection.generation, path, true)).toBe("viewer-open")
    await rm(f.dirtyViewer)
    expect(await f.host.closeOwnedPackageView(connection.generation, path, true)).toBe("closed")
    expect(await f.host.openPackageView(connection.generation, path)).toBe("opened")
    expect(await f.host.preparePackageQuit("confirmed-preview")).toBe(true)
    expect(await readFile(f.viewerEvents, "utf8")).toBe("logout\nexit\n".repeat(3))
  } finally {
    await rm(f.dirtyViewer, { force: true })
    await f.close()
  }
}, 20_000)

test("package inventory reads only existing conversation runtimes, and explicit close releases that owner", async () => {
  const f = await fixture()
  const sessionID = "ses_package"
  const chat = createHash("sha256").update(sessionID).digest("hex")
  const path = "/user/package.lgp"
  try {
    expect(await f.host.packageInventory([sessionID])).toEqual([])
    await expect(access(f.launches)).rejects.toMatchObject({ code: "ENOENT" })
    await f.host.runtime(1, chat)
    expect(await f.host.packageInventory([sessionID, "ses_other"])).toEqual([
      { sessionID, state: { open: true, path, modified: true, modifiedDetectedAt: 101, lastSave: null } },
    ])
    expect(await f.host.packageAction({ sessionID, path, decision: "discard", close: true }))
      .toEqual({ status: "blocked" })
    expect(await f.host.packageAction({ sessionID, path: "/user/other.lgp", decision: "discard", close: true, targetId: "open-package" }))
      .toEqual({ status: "blocked" })
    expect(await f.host.packageAction({ sessionID, path, decision: "discard", close: true, targetId: "open-package" }))
      .toEqual({ status: "closed" })
    expect(await f.host.packageInventory([sessionID])).toEqual([])
    expect(await f.host.updateWorkState()).toEqual({ activeWork: false, unsettledWork: false, dispatching: false })
    const reopened = await f.host.runtime(1, chat)
    expect((await f.host.packageInventory([sessionID]))[0]?.state).toMatchObject({ open: true, path })
    expect((await readFile(f.launches, "utf8")).trim().split("\n")).toHaveLength(2)
    await reopened.request("fixture.exit")
    await reopened.exited
    expect(await f.host.packageInventory([sessionID])).toEqual([{ sessionID, state: null }])
  } finally {
    await f.close()
  }
})

test("closing an empty Loginom window preserves a replacement in the same conversation", async () => {
  const f = await fixture(true)
  const sessionID = SessionID.make("ses_empty_window")
  const chat = createHash("sha256").update(sessionID).digest("hex")
  const closeInput = { sessionID, path: null, decision: "clean" as const, close: true }
  const first = { generation: 1, openedAt: 1 }
  const replacement = { generation: 1, openedAt: 2 }
  const window = (openedAt: number) => ({ openedAt, state: "open" as const, package: null })
  try {
    const original = await f.host.runtime(1, chat, sessionID)
    await original.request("fixture.window", window(first.openedAt))
    expect(await f.host.listWindows()).toEqual([{ sessionID, ...first, ...window(first.openedAt) }])
    expect(await f.host.packageAction(closeInput)).toEqual({ status: "closed" })

    const current = await f.host.runtime(1, chat, sessionID)
    await current.request("fixture.window", window(replacement.openedAt))
    const request = { ...closeInput, identity: first }
    expect(await f.host.packageAction(request)).toEqual({ status: "blocked" })
    expect(await f.host.packageAction({ ...request, identity: { ...replacement, generation: 2 } }))
      .toEqual({ status: "blocked" })
    expect(await f.host.listWindows()).toEqual([{ sessionID, ...replacement, ...window(replacement.openedAt) }])
    expect(await f.host.packageAction({ ...request, identity: replacement })).toEqual({ status: "closed" })
    expect(await f.host.listWindows()).toEqual([])
  } finally {
    await f.close()
  }
})

test("quit admission prevents new runtime work until the attempt is released", async () => {
  const f = await fixture()
  try {
    await f.host.runtime(1, "existing")
    const lease = f.host.acquire("active")
    expect(lease).toBeDefined()
    expect(await f.host.preparePackageQuit("busy")).toBe(false)
    lease?.release()
    expect(await f.host.preparePackageQuit("quit")).toBe(true)
    expect(f.host.acquire("late")).toBeUndefined()
    await expect(f.host.runtime(1, "late")).rejects.toThrow("LOGINOM_RUNTIME_UNAVAILABLE")
    expect(await f.host.releasePackageQuit("other")).toBe(false)
    expect(await f.host.releasePackageQuit("quit")).toBe(true)
    await f.host.runtime(1, "late")
    expect((await readFile(f.launches, "utf8")).trim().split("\n")).toHaveLength(2)
  } finally {
    await f.close()
  }
})

test("a missed Runtime release acknowledgment leaves Host admission closed", async () => {
  const f = await fixture()
  try {
    const runtime = await f.host.runtime(1, "existing")
    await runtime.request("fixture.quit", { allowed: false, acknowledge: false })
    expect(await f.host.preparePackageQuit("dirty")).toBe(false)
    expect(await runtime.request("fixture.quit")).toBe(true)
    expect(f.host.acquire("late")).toBeUndefined()
    await expect(f.host.runtime(1, "late")).rejects.toThrow("LOGINOM_RUNTIME_UNAVAILABLE")
    await runtime.request("fixture.quit", { acknowledge: true })
    expect(await f.host.releasePackageQuit("dirty")).toBe(true)
    expect(await runtime.request("fixture.quit")).toBe(false)
    const lease = f.host.acquire("late")
    expect(lease).toBeDefined()
    lease?.release()
  } finally {
    await f.close()
  }
}, 10_000)

test("partial quit still locks and validates runtimes outside the approved unreadable session", async () => {
  const f = await fixture()
  const uncheckedSession = "ses_unreadable"
  const knownSession = "ses_known"
  try {
    const knownChat = createHash("sha256").update(knownSession).digest("hex")
    const uncheckedChat = createHash("sha256").update(uncheckedSession).digest("hex")
    const known = await f.host.runtime(1, knownChat)
    const unreadable = await f.host.runtime(1, uncheckedChat)
    await unreadable.request("fixture.quit", { allowed: false, inventoryUnreadable: true })
    expect(await f.host.packageInventory([uncheckedSession])).toEqual([{ sessionID: uncheckedSession, state: null }])

    const uncheckedTurn = f.host.acquire("unchecked-turn", uncheckedChat)
    const knownTurn = f.host.acquire("known-turn", knownChat)
    expect(uncheckedTurn).toBeDefined()
    expect(knownTurn).toBeDefined()
    expect(await f.host.preparePackageQuit("other-active", [uncheckedSession])).toBe(false)
    knownTurn?.release()

    await known.request("fixture.quit", { allowed: false })
    expect(await f.host.preparePackageQuit("dirty", [uncheckedSession])).toBe(false)
    expect(await known.request("fixture.quit")).toBe(false)

    await known.request("fixture.quit", { allowed: true })
    expect(await f.host.preparePackageQuit("clean", [uncheckedSession])).toBe(true)
    expect(await known.request("fixture.quit")).toBe(true)
    expect(await unreadable.request("fixture.quit")).toBe(false)
    expect(f.host.acquire("late")).toBeUndefined()
    expect(await f.host.releasePackageQuit("clean")).toBe(true)
    expect(await known.request("fixture.quit")).toBe(false)
    uncheckedTurn?.release()

    await unreadable.request("fixture.exit")
    await unreadable.exited
    expect(await f.host.preparePackageQuit("full")).toBe(false)
    expect(await f.host.preparePackageQuit("lost-excluded", [uncheckedSession])).toBe(true)
    expect(await f.host.releasePackageQuit("lost-excluded")).toBe(true)
  } finally {
    await f.close()
  }
})

test("headed conversation windows are listed and invalidated when the window closes or its generation retires", async () => {
  const f = await fixture()
  const changes = new EventEmitter()
  const unsubscribe = f.host.onWindowsChanged(() => changes.emit("changed"))
  const nextChange = () => once(changes, "changed", { signal: AbortSignal.timeout(5000) })
  const chat = (sessionID: string) => createHash("sha256").update(sessionID).digest("hex")
  const firstSession = SessionID.make("ses_one")
  const secondSession = SessionID.make("ses_two")
  try {
    expect(await f.host.listWindows()).toEqual([])
    const firstOpened = nextChange()
    const first = await f.host.runtime(1, chat(firstSession), firstSession)
    await firstOpened
    const firstRow = {
      sessionID: firstSession, generation: 1, openedAt: 123, state: "open",
      package: { name: "Sales", path: "/user/Sales.lgp" },
    } satisfies typeof WindowList.Type[number]
    expect(await f.host.listWindows()).toEqual([firstRow])

    const secondOpened = nextChange()
    await f.host.runtime(1, chat(secondSession), secondSession)
    await secondOpened
    const secondRow = { ...firstRow, sessionID: secondSession }
    expect(await f.host.listWindows()).toEqual([firstRow, secondRow])

    const closed = nextChange()
    await first.request("fixture.window", null)
    await closed
    expect(await f.host.listWindows()).toEqual([secondRow])

    const checked = await f.host.api.check({
      revision: 1,
      url: "http://127.0.0.1:1/app/",
      username: "user",
      password: { operation: "empty" },
    })
    const retired = nextChange()
    await f.host.api.save({ revision: 1, validationId: checked.validationId })
    await retired
    expect(await f.host.api.status()).toMatchObject({ generation: 2 })
    expect(await f.host.listWindows()).toEqual([])
    await f.host.settled()
  } finally {
    unsubscribe()
    await f.close()
  }
}, 15_000)

test("work state rereads the existing child after asynchronous changes and never creates another chat", async () => {
  const f = await fixture()
  try {
    expect(await f.host.workState(1, "chat")).toEqual({ activeWork: false, unsettledWork: false, dispatching: false })
    await expect(access(f.launches)).rejects.toMatchObject({ code: "ENOENT" })
    const runtime = await f.host.runtime(1, "chat")
    for (const work of [
      { activeWork: true, unsettledWork: true, dispatching: false },
      { activeWork: false, unsettledWork: true, dispatching: false },
      { activeWork: false, unsettledWork: false, dispatching: true },
      { activeWork: false, unsettledWork: false, dispatching: false },
    ]) {
      await runtime.request("fixture.state", work)
      expect(await f.host.workState(1, "chat")).toEqual(work)
      expect(await f.host.updateWorkState()).toEqual(work)
    }
    expect(await f.host.workState(1, "other-chat")).toEqual({
      activeWork: false,
      unsettledWork: false,
      dispatching: false,
    })
    expect((await readFile(f.launches, "utf8")).trim().split("\n")).toHaveLength(1)
    expect(f.host.journal.pending()).toEqual([])
    expect(await readdir(join(f.root, "recovery"))).toEqual([])
    expect(await readdir(f.root)).not.toContain("inputs")
  } finally {
    await f.close()
  }
})

test("malformed work status is rejected instead of authorizing an idle transition", async () => {
  const f = await fixture()
  try {
    const runtime = await f.host.runtime(1, "chat")
    for (const invalid of [
      null,
      {},
      { activeWork: false, unsettledWork: false },
      { activeWork: "false", unsettledWork: false, dispatching: false },
    ]) {
      await runtime.request("fixture.state", invalid)
      await expect(f.host.workState(1, "chat")).rejects.toThrow("LOGINOM_REPLY_INVALID")
      await expect(f.host.updateWorkState()).rejects.toThrow("LOGINOM_REPLY_INVALID")
    }
    expect(f.host.journal.pending()).toEqual([])
  } finally {
    await f.close()
  }
})

test("window placement and show reject a replaced window in the same generation", async () => {
  const f = await fixture(true)
  const sessionID = "ses_desktop"
  const desktop = createHash("sha256").update(sessionID).digest("hex")
  const cli = createHash("sha256").update("ses_cli").digest("hex")
  const bounds = { x: 1000, y: -100, width: 620, height: 880 }
  const token = randomUUID()
  const endpoint = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      if (new URL(request.url).pathname !== `/${desktop}` || request.headers.get("authorization") !== `Bearer ${token}`)
        return new Response(null, { status: 404 })
      return Response.json(bounds)
    },
  })
  try {
    await Bun.write(join(f.root, "window-layout.json"), JSON.stringify({ port: endpoint.port, token }))
    expect(await f.host.placeWindow({ sessionID, bounds })).toBe("no-window")
    expect(await f.host.showWindow(sessionID)).toBe("no-window")
    await expect(access(f.launches)).rejects.toMatchObject({ code: "ENOENT" })
    await f.host.runtime(1, cli)
    const starting = f.host.runtime(1, desktop)
    expect(await f.host.showWindow(sessionID)).toBe("starting")
    const runtime = await starting
    const identity = { generation: 1, openedAt: 2 }
    expect(await f.host.placeWindow({ sessionID, bounds, identity: { ...identity, generation: 2 } })).toBe("no-window")
    expect(await f.host.showWindow(sessionID, { ...identity, generation: 2 })).toBe("no-window")
    expect(await f.host.placeWindow({ sessionID, bounds, identity })).toBe("placed")
    await runtime.request("fixture.exit")
    await runtime.exited
    expect(await f.host.showWindow(sessionID)).toBe("no-window")
    await f.host.runtime(1, desktop)
    expect(await f.host.placeWindow({ sessionID, bounds, identity })).toBe("no-window")
    expect(await f.host.showWindow(sessionID, identity)).toBe("no-window")
    const replacement = { generation: 1, openedAt: 4 }
    expect(await f.host.placeWindow({ sessionID, bounds, identity: replacement })).toBe("placed")
    expect(await f.host.showWindow(sessionID, replacement)).toBe("focused")
    const log = await readFile(f.launches, "utf8")
    expect(log.trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      { chat: cli }, { chat: desktop, bounds }, { placed: desktop, bounds },
      { chat: desktop, bounds }, { placed: desktop, bounds }, { shown: desktop },
    ])
  } finally {
    await endpoint.stop(true)
    await f.close()
  }
})

test.each(["lost", "stale"])("%s runtime cannot report idle or be restarted by a work query", async (kind) => {
  const f = await fixture()
  try {
    const runtime = await f.host.runtime(1, "chat")
    if (kind === "lost") {
      await runtime.request("fixture.exit")
      await runtime.exited
    }
    if (kind === "stale") f.host.markRuntimeStale("chat")
    await expect(f.host.workState(1, "chat")).rejects.toThrow("LOGINOM_RUNTIME_UNAVAILABLE")
    await expect(f.host.updateWorkState()).rejects.toThrow("LOGINOM_RUNTIME_UNAVAILABLE")
    expect((await readFile(f.launches, "utf8")).trim().split("\n")).toHaveLength(1)
  } finally {
    await f.close()
  }
})
